using System.Buffers.Binary;
using System.CommandLine;
using System.CommandLine.Invocation;
using System.Security.Cryptography;
using System.Text.Json;
using Toggly.CLI.Filters;
using Toggly.CLI.Models;
using Toggly.CLI.Output;
using Toggly.CLI.Services;
using Toggly.CLI.UnleashMigration;

namespace Toggly.CLI.Commands;

/// <summary>
/// Migration commands (Unleash → Toggly importer).
/// </summary>
public static class MigrateCommands
{
    private sealed record UnleashCommandOptions(
        FileInfo File,
        bool Apply,
        bool DryRun,
        Option<string?> AppOption,
        Option<string?> EnvOption,
        Option<string?> IdempotencyKey);

    public sealed record MappingWarning(int Row, string Mapping, string Message);

    public sealed record MappingSummary(int MappedCount, int PartialCount, int SkippedCount, MappingWarning[] Warnings);

    public sealed record PendingImportReport(int PendingRow, MappingSummary Compatibility);

    public sealed record UnleashApplySummary(int Created, int Updated, MappingSummary Compatibility)
    {
        public string Status { get; } = "applied";
    }

    private sealed record UnleashApplyContext(
        string ApplicationId,
        string Environment,
        UnleashImportPlan Plan,
        string ReportText,
        string[] SkippedImportWarnings);

    /// <summary>
    /// Create the <c>migrate</c> noun group.
    /// </summary>
    public static Command Create(
        Func<InvocationContext, TogglyApiClient?> apiClientFactory,
        CliCommandContext cli)
    {
        var migrate = new Command("migrate", "Import feature flags from other platforms into Toggly");
        migrate.AddCommand(CreateUnleashCommand(apiClientFactory, cli));
        return migrate;
    }

    private static Command CreateUnleashCommand(
        Func<InvocationContext, TogglyApiClient?> apiClientFactory,
        CliCommandContext cli)
    {
        var command = new Command("unleash", "Import an Unleash export / Admin API feature list into a Toggly app");

        var fileOption = new Option<FileInfo>("--file", "Path to Unleash export JSON (or Admin API features payload)")
        {
            IsRequired = true
        };
        var appOption = CommandOptions.CreateAppOption();
        var envOption = CommandOptions.CreateEnvOption(
            "Toggly environment to import into (also used to select Unleash environment slices when present)");
        var dryRunOption = new Option<bool>("--dry-run", "Parse and print a compatibility report without API mutations (default)");
        var applyOption = new Option<bool>(
            "--apply",
            "Create missing features and set environment filters via the Toggly API (does not require a prior dry-run)");

        command.AddOption(fileOption);
        command.AddOption(appOption);
        command.AddOption(envOption);
        command.AddOption(dryRunOption);
        command.AddOption(applyOption);
        var keyOption = EnvironmentWriteCommand.AddKeyOption(command);

        command.SetHandler(async (InvocationContext context) =>
        {
            await HandleUnleashAsync(
                context,
                cli,
                apiClientFactory,
                new UnleashCommandOptions(
                    context.ParseResult.GetValueForOption(fileOption)!,
                    context.ParseResult.GetValueForOption(applyOption),
                    context.ParseResult.GetValueForOption(dryRunOption),
                    appOption,
                    envOption,
                    keyOption));
        });

        return command;
    }

    private static async Task HandleUnleashAsync(
        InvocationContext context,
        CliCommandContext cli,
        Func<InvocationContext, TogglyApiClient?> apiClientFactory,
        UnleashCommandOptions options)
    {
        if (options.Apply && options.DryRun)
        {
            await cli.Output.WriteErrorAsync("Specify either --apply or --dry-run, not both.");
            context.ExitCode = 2;
            return;
        }

        if (!CommandOptions.TryResolveApp(context, cli, options.AppOption, out var applicationId))
            return;

        if (!CommandOptions.TryResolveEnv(context, cli, options.EnvOption, out var environment))
            return;

        if (!options.File.Exists)
        {
            await cli.Output.WriteErrorAsync($"File not found: {options.File.FullName}");
            context.ExitCode = 2;
            return;
        }

        if (!TryParseUnleashExport(options.File.FullName, environment, out var parsed, out var parseError))
        {
            await cli.Output.WriteErrorAsync($"Failed to parse Unleash export: {parseError}");
            context.ExitCode = 1;
            return;
        }

        var plan = BuildImportPlan(parsed.Features);
        var reportText = plan.Report.ToText();
        var skippedImportWarnings = plan.Items
            .Where(item => item.Status == UnleashMappingStatus.Skipped)
            .Select(item => $"WARN: Skipped strategies for '{item.FeatureKey}': {item.Note}")
            .ToArray();

        if (!options.Apply)
        {
            await cli.Output.WriteLinesAsync([
                $"Dry-run import into app '{applicationId}' environment '{environment}'",
                $"Accepted shape: {parsed.AcceptedShape}",
                $"Features: {parsed.Features.Count}",
                reportText,
                .. skippedImportWarnings
            ]);
            context.ExitCode = 0;
            return;
        }

        var apiClient = apiClientFactory(context);
        if (apiClient is null)
            return;

        await EnvironmentWriteCommand.RunAsync(context, cli, options.IdempotencyKey, key =>
            ApplyUnleashImportAsync(
                context,
                cli,
                apiClient,
                key,
                new UnleashApplyContext(
                    applicationId,
                    environment,
                    plan,
                    reportText,
                    skippedImportWarnings)));
    }

    private static bool TryParseUnleashExport(
        string filePath,
        string environment,
        out UnleashParseResult parsed,
        out string errorMessage)
    {
        try
        {
            parsed = UnleashExportParser.ParseFile(filePath, environment);
            errorMessage = string.Empty;
            return true;
        }
        catch (Exception ex) when (
            ex is InvalidOperationException
                or JsonException
                or IOException
                or ArgumentException)
        {
            parsed = null!;
            errorMessage = ex.Message;
            return false;
        }
    }

    private static async Task ApplyUnleashImportAsync(
        InvocationContext context,
        CliCommandContext cli,
        TogglyApiClient apiClient,
        Guid importKey,
        UnleashApplyContext apply)
    {
        var existing = await apiClient.ListFeaturesAsync(apply.ApplicationId, context.GetCancellationToken());
        var existingKeys = existing
            .Select(f => f.FeatureKey)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var created = 0;
        var updated = 0;

        for (var index = 0; index < apply.Plan.Items.Count; index++)
        {
            var item = apply.Plan.Items[index];
            if (existingKeys.Contains(item.FeatureKey))
            {
                var result = await apiClient.UpdateFeatureEnvironmentAsync(
                    apply.ApplicationId,
                    apply.Environment,
                    item.FeatureKey,
                    item.Filters,
                    ImportRowKey(importKey, index),
                    context.GetCancellationToken());
                if (result.ChangeId != null)
                {
                    await EnvironmentWriteCommand.ReportAsync(context, cli, result);
                    if (cli.Output.IsJson(context))
                    {
                        // Preserve the two-field pending response on stdout. These
                        // plan warnings also cover rows that have not run yet.
                        var report = new PendingImportReport(index + 1, DescribeMappings(apply.Plan));
                        await cli.Output.WriteErrorAsync(JsonSerializer.Serialize(
                            report, TogglyJsonSerializerContext.Default.PendingImportReport));
                    }
                    return;
                }
                updated++;
                continue;
            }

            var model = new FeatureDefinitionCreateModel
            {
                Name = string.IsNullOrWhiteSpace(item.DisplayName) ? item.FeatureKey : item.DisplayName,
                FeatureKey = item.FeatureKey,
                Description = item.Description,
                EnvironmentFilters = new Dictionary<string, List<FeatureFilter>>
                {
                    [apply.Environment] = item.Filters
                }
            };

            await apiClient.CreateFeatureAsync(apply.ApplicationId, model, context.GetCancellationToken());
            existingKeys.Add(item.FeatureKey);
            created++;
        }

        await cli.Output.WriteAsync(
            context,
            new UnleashApplySummary(created, updated, DescribeMappings(apply.Plan)),
            TogglyJsonSerializerContext.Default.UnleashApplySummary,
            summary => [
                $"Applied Unleash import into app '{apply.ApplicationId}' environment '{apply.Environment}'",
                $"Created: {summary.Created}  Updated: {summary.Updated}",
                apply.ReportText,
                .. apply.SkippedImportWarnings
            ]);
    }

    private static MappingSummary DescribeMappings(UnleashImportPlan plan)
    {
        // Human notes can contain imported values and strategy names. Build
        // script warnings from mapping outcomes and known filter types only.
        var warnings = new List<MappingWarning>();
        for (var i = 0; i < plan.Items.Count; i++)
        {
            var item = plan.Items[i];
            if (item.Status == UnleashMappingStatus.Skipped)
                warnings.Add(new(i + 1, "skipped", "Maps to off. Review the environment and configure missing strategies manually."));
            else if (item.Status == UnleashMappingStatus.Partial)
            {
                var prefix = item.HasConstraints ? "Targeting constraints were omitted. " : string.Empty;
                warnings.Add(new(i + 1, "partial", prefix + DescribePartialMapping(item)));
            }
        }
        return new MappingSummary(plan.Report.MappedCount, plan.Report.PartialCount,
            plan.Report.SkippedCount, warnings.ToArray());
    }

    private static string DescribePartialMapping(UnleashImportPlanItem item)
    {
        if (item.Filters.Count == 0)
            return "Maps to off. Review omitted targeting and variants before enabling.";
        if (item.Filters.Any(filter => filter.Name == StandardFilterCatalog.AlwaysOn))
            return "Includes AlwaysOn. Review the audience and restore any missing constraints or variants.";
        if (item.Filters.Any(filter => filter.Name == StandardFilterCatalog.Percentage))
            return "Rollout buckets can differ. Freeze the rollout and verify targeting, constraints and variants.";
        return "Targeting may differ. Review missing strategies, constraints and variants before continuing.";
    }

    // Use the absolute row, including creates, so retries do not shift later keys
    // when a previously created feature now exists. The payload is intentionally
    // excluded so changes at the same position conflict with an outstanding request.
    private static Guid ImportRowKey(Guid importKey, int index)
    {
        Span<byte> seed = stackalloc byte[20];
        importKey.TryWriteBytes(seed, bigEndian: true, out _);
        BinaryPrimitives.WriteInt32BigEndian(seed[16..], index);
        var hash = SHA256.HashData(seed);
        hash[6] = (byte)((hash[6] & 0x0f) | 0x80); // UUIDv8
        hash[8] = (byte)((hash[8] & 0x3f) | 0x80);
        return new Guid(hash.AsSpan(0, 16), bigEndian: true);
    }

    internal static UnleashImportPlan BuildImportPlan(IReadOnlyList<UnleashFeatureDto> features)
    {
        var report = new UnleashCompatibilityReport();
        var items = new List<UnleashImportPlanItem>();

        foreach (var feature in features)
        {
            if (string.IsNullOrWhiteSpace(feature.Name))
                continue;

            var item = MapFeatureToPlanItem(feature);
            report.Add(feature.Name, item.Status, item.Note);
            items.Add(item);
        }

        return new UnleashImportPlan(report, items);
    }

    private static UnleashImportPlanItem MapFeatureToPlanItem(UnleashFeatureDto feature)
    {
        if (feature.UnmatchedRequestedEnvironment is { } requestedEnv)
            return CreateUnmatchedEnvironmentItem(feature, requestedEnv);

        var mapped = UnleashStrategyMapper.Map(feature.Strategies, feature.Name);
        var status = mapped.Status;
        var note = mapped.Note;
        var filters = mapped.Filters;
        var enabled = feature.Enabled;

        if (feature.Variants is { Count: > 0 })
        {
            if (status != UnleashMappingStatus.Skipped)
                status = UnleashMappingStatus.Partial;
            note = AppendNote(note, "variants not imported");
        }

        if (!enabled)
        {
            filters = [];
            note = AppendNote(note, "disabled in Unleash; import as off");
        }
        else if (status == UnleashMappingStatus.Skipped)
        {
            filters = [];
            note = AppendNote(note, "will import as disabled/off");
        }

        return new UnleashImportPlanItem(
            feature.Name,
            feature.Name,
            feature.Description,
            enabled && filters.Count > 0,
            filters,
            status,
            note,
            HasConstraints: feature.Strategies?.Any(s => !s.Disabled && s.Constraints is { Count: > 0 }) == true);
    }

    private static UnleashImportPlanItem CreateUnmatchedEnvironmentItem(
        UnleashFeatureDto feature,
        string requestedEnv)
    {
        var present = feature.PresentUnleashEnvironmentNames is { Count: > 0 }
            ? string.Join(", ", feature.PresentUnleashEnvironmentNames)
            : "(none)";
        var note =
            $"requested environment '{requestedEnv}' did not match Unleash environments: {present}; will import as disabled/off";

        return new UnleashImportPlanItem(
            feature.Name,
            feature.Name,
            feature.Description,
            false,
            [],
            UnleashMappingStatus.Skipped,
            note);
    }

    private static string AppendNote(string note, string addition)
    {
        if (string.IsNullOrWhiteSpace(note))
            return addition;

        return $"{note}; {addition}";
    }

    internal sealed record UnleashImportPlan(
        UnleashCompatibilityReport Report,
        IReadOnlyList<UnleashImportPlanItem> Items);

    internal sealed record UnleashImportPlanItem(
        string FeatureKey,
        string DisplayName,
        string? Description,
        bool Enabled,
        List<FeatureFilter> Filters,
        UnleashMappingStatus Status,
        string Note,
        bool HasConstraints = false);
}
