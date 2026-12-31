using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Toggly.CLI.Models;

namespace Toggly.CLI.Services;

/// <summary>A single environment write can be staged even on HTTP 200 (member sessions).</summary>
public sealed class EnvironmentWriteResult
{
    private EnvironmentWriteResult(string? changeId = null, List<FeatureFilter>? filters = null)
    {
        ChangeId = changeId;
        Filters = filters;
    }

    public string Status => ChangeId is null ? "applied" : "pending";

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ChangeId { get; }

    [JsonIgnore]
    public List<FeatureFilter>? Filters { get; }

    internal static async Task<EnvironmentWriteResult> ReadAsync(HttpResponseMessage response, CancellationToken token)
    {
        var status = response.StatusCode;
        if (status == HttpStatusCode.Conflict)
            throw new EnvironmentWriteException("HTTP 409. Reconcile the previous request before starting a new change.");
        if (status is not (HttpStatusCode.OK or HttpStatusCode.Accepted))
            throw new EnvironmentWriteException($"Environment write failed (HTTP {(int)status}).");

        var body = await response.Content.ReadAsByteArrayAsync(token);
        if (status == HttpStatusCode.OK && body.Length == 0)
            return new EnvironmentWriteResult();

        try
        {
            using var document = JsonDocument.Parse(body, new JsonDocumentOptions { AllowDuplicateProperties = false });
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.Object)
                return ReadPending(root);

            if (status == HttpStatusCode.OK && root.ValueKind == JsonValueKind.Array)
            {
                var filters = root.Deserialize(TogglyJsonSerializerContext.Default.ListFeatureFilter);
                if (filters != null && filters.All(filter => !string.IsNullOrWhiteSpace(filter?.Name)))
                    return new EnvironmentWriteResult(filters: filters);
            }
        }
        catch (JsonException)
        {
            // Never surface error details from untrusted response bodies in CI.
        }
        throw InvalidResponse();
    }

    private static EnvironmentWriteResult ReadPending(JsonElement root)
    {
        if (!root.TryGetProperty("status", out var status) || status.ValueKind != JsonValueKind.String ||
            status.GetString() != "pending" || !root.TryGetProperty("changeId", out var id) ||
            id.ValueKind != JsonValueKind.String)
            throw InvalidResponse();

        var value = id.GetString();
        if (string.IsNullOrWhiteSpace(value) || value.Any(char.IsControl) ||
            value.Contains("##", StringComparison.Ordinal))
            throw InvalidResponse();

        return new EnvironmentWriteResult(changeId: value);
    }

    private static EnvironmentWriteException InvalidResponse() =>
        new("Invalid environment write response. Check the change queue before proceeding.");
}

internal sealed class EnvironmentWriteException(string message) : Exception(message);
