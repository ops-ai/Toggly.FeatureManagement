using System.CommandLine;
using System.CommandLine.Invocation;
using Toggly.CLI.Output;
using Toggly.CLI.Services;

namespace Toggly.CLI.Commands;

internal static class EnvironmentWriteCommand
{
    public static Option<string?> AddKeyOption(Command command)
    {
        var option = new Option<string?>("--idempotency-key",
            "Nonempty UUID for this write or import. Reuse only for identical retries. Defaults to a fresh UUID.");
        command.AddOption(option);
        return option;
    }

    public static async Task RunAsync(
        InvocationContext context,
        CliCommandContext cli,
        Option<string?> keyOption,
        Func<Guid, Task> action)
    {
        var input = context.ParseResult.GetValueForOption(keyOption);
        var key = Guid.NewGuid();
        if (input != null && (input.Length != 36 || !Guid.TryParseExact(input, "D", out key) || key == Guid.Empty))
        {
            await cli.Output.WriteErrorAsync("--idempotency-key requires a nonempty hyphenated UUID.");
            context.ExitCode = 2;
            return;
        }

        try
        {
            await action(key);
        }
        catch (Exception ex)
        {
            // Transport, auth, import and deserialization exceptions may include sensitive data.
            var message = ex switch
            {
                EnvironmentWriteException failure => failure.Message,
                HttpRequestException or OperationCanceledException =>
                    "Write interrupted. Check the change queue. Retry only identical requests with the original key.",
                AuthSessionExpiredException => AuthMessages.SessionExpired,
                _ => "Write failed. Check credentials, permissions and the change queue before proceeding."
            };
            await cli.Output.WriteErrorAsync(message);
            context.ExitCode = 1;
        }
    }

    public static async Task ReportAsync(
        InvocationContext context, CliCommandContext cli, EnvironmentWriteResult result)
    {
        if (result.ChangeId != null)
            context.ExitCode = 3;

        await cli.Output.WriteAsync(context, result, TogglyJsonSerializerContext.Default.EnvironmentWriteResult,
            value => value.ChangeId == null
                ? ["Feature configuration applied."]
                : [$"Change {value.ChangeId} pending approval. Deployment stopped."]);
    }
}
