using System.CommandLine;
using System.Net;
using System.Text.Json;
using Toggly.CLI.Services;
using Xunit;

namespace Toggly.CLI.Tests.Contract;

public class EnvironmentWriteTests
{
    // P11 OPS-2533, Toggly/src/Toggly.Web.Tests/Fixtures/Permissions/PendingChange.json.
    // Keep the wire examples byte-identical with the shared server contract.
    private static readonly JsonElement Fixture = JsonSerializer.Deserialize<JsonElement>(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Contract", "Fixtures", "PendingChange.json")));
    private static readonly string Key = Fixture.GetProperty("request").GetProperty("headers")
        .GetProperty("Idempotency-Key").GetString()!;
    private static readonly string ChangeId = Fixture.GetProperty("pending").GetProperty("body")
        .GetProperty("changeId").GetString()!;
    private static readonly string[] WriteArgs =
        ["--app", "shop", "--env", "Production", "--feature-key", "checkout", "--enable"];

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public async Task PendingStopsScriptsAndReportsOnlyChangeId(bool alias, bool json)
    {
        string[] command = alias ? ["update-feature-environment"] : ["feature", "update-environment"];
        using var handler = new RecordingHandler(_ => Response("pending"));
        string[] options = json ? ["--json"] : [];
        var result = await Invoke(handler, [.. command, .. WriteArgs, .. options]);

        Assert.Equal(3, result.Exit);
        Assert.Empty(result.Error);
        Assert.Contains(ChangeId, result.Output);
        Assert.Contains("pending", result.Output, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("updated", result.Output, StringComparison.OrdinalIgnoreCase);
        if (json)
            AssertPendingJson(result.Output);
    }

    [Fact]
    public async Task DeviceSessionPendingEnvelopeWithHttp200AlsoStopsScripts()
    {
        using var handler = new RecordingHandler(_ =>
            ContractHttp.Json("""{"status":"pending","changeId":"opaque/42","payload":"hidden"}"""));
        var result = await InvokeWrite(handler, "--json");

        Assert.Equal(3, result.Exit);
        Assert.Contains("opaque/42", result.Output);
        Assert.DoesNotContain("hidden", result.Output + result.Error);
    }

    [Fact]
    public async Task AppliedPreservesFilterOutputAndUsesNewKeyForEachInvocation()
    {
        using var handler = new RecordingHandler(_ => Response("applied"));
        for (var i = 0; i < 2; i++)
        {
            var result = await InvokeWrite(handler, "--json");
            Assert.Equal(0, result.Exit);
            using var filters = JsonDocument.Parse(result.Output);
            Assert.Equal("AlwaysOn", Assert.Single(filters.RootElement.EnumerateArray()).GetProperty("name").GetString());
        }
        Assert.Equal(2, handler.Requests.Select(RequestKey).Distinct().Count());
    }

    [Fact]
    public async Task EmptyAppliedResponseDoesNotInventReturnedFilters()
    {
        using var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.OK));
        var result = await InvokeWrite(handler, "--json");
        Assert.Equal(0, result.Exit);
        Assert.Equal("""{"status":"applied"}""", result.Output.Trim());
    }

    [Fact]
    public async Task TransportFailureAndPipelineRetriesKeepTheSameIdentityAndProposal()
    {
        var attempt = 0;
        using var handler = new RecordingHandler(_ => ++attempt switch
        {
            1 => throw new HttpRequestException("hidden transport detail"),
            2 => Response("pending"),
            _ => Response("retried")
        });
        var failed = await InvokeWrite(handler, "--idempotency-key", Key);
        Assert.Equal(1, failed.Exit);
        Assert.DoesNotContain("hidden", failed.Output + failed.Error);
        Assert.Contains("retry", failed.Error, StringComparison.OrdinalIgnoreCase);
        Assert.Single(handler.Requests);

        for (var i = 0; i < 2; i++)
        {
            var result = await InvokeWrite(handler, "--idempotency-key", Key, "--json");
            Assert.Equal(3, result.Exit);
            AssertPendingJson(result.Output);
        }
        Assert.Equal(3, handler.Requests.Count);
        var expected = Fixture.GetProperty("request");
        foreach (var request in handler.Requests)
        {
            Assert.Equal(Key, RequestKey(request));
            Assert.Equal(expected.GetProperty("method").GetString(), request.Method.Method);
            Assert.Equal(expected.GetProperty("path").GetString(), request.RequestUri!.AbsolutePath);
            using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
            Assert.Equal("AlwaysOn", Assert.Single(body.RootElement.EnumerateArray()).GetProperty("name").GetString());
        }
        Assert.Equal(await handler.Requests[0].Content!.ReadAsStringAsync(), await handler.Requests[2].Content!.ReadAsStringAsync());
    }

    [Theory]
    [InlineData("invalid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    [InlineData("39ae880eeb2b4b5ca612de4d98a95add")]
    public async Task InvalidExplicitKeyFailsBeforeSending(string key)
    {
        using var handler = new RecordingHandler(_ => Response("applied"));
        var result = await InvokeWrite(handler, "--idempotency-key", key);
        Assert.Equal(2, result.Exit);
        Assert.Empty(handler.Requests);
        Assert.DoesNotContain(key, result.Error);
    }

    [Theory]
    [InlineData("denied", "403")]
    [InlineData("conflict", "409")]
    [InlineData("malformed", "invalid")]
    public async Task FixtureFailuresAreDistinctAndStopTheCommand(string scenario, string expected)
    {
        using var handler = new RecordingHandler(_ => Response(scenario));
        var result = await InvokeWrite(handler);
        Assert.Equal(1, result.Exit);
        Assert.Empty(result.Output);
        Assert.Contains(expected, result.Error, StringComparison.OrdinalIgnoreCase);
        if (scenario == "conflict")
            Assert.Contains("reconcile", result.Error, StringComparison.OrdinalIgnoreCase);
        Assert.Single(handler.Requests);
    }

    [Theory]
    [InlineData(400, "hidden")]
    [InlineData(401, "hidden")]
    [InlineData(403, "hidden")]
    [InlineData(404, "hidden")]
    [InlineData(500, "hidden")]
    [InlineData(201, "[]")]
    [InlineData(204, "")]
    [InlineData(206, "[]")]
    [InlineData(202, "[]")]
    [InlineData(202, "")]
    [InlineData(202, "null")]
    [InlineData(202, "{")]
    [InlineData(202, """{"changeId":"hidden","status":"applied"}""")]
    [InlineData(202, """{"changeId":"   ","status":"pending"}""")]
    [InlineData(202, """{"changeId":"hidden\n##vso[task.complete]","status":"pending"}""")]
    [InlineData(202, """{"changeId":"hidden","status":"bad","status":"pending"}""")]
    [InlineData(202, """{"changeId":7,"status":"pending"}""")]
    [InlineData(200, """{"status":"pending"}""")]
    [InlineData(200, """{"status":"applied"}""")]
    [InlineData(200, "[null]")]
    [InlineData(200, """[{"name":" "}]""")]
    [InlineData(200, """[{"name":"hidden"},null]""")]
    public async Task UnexpectedResponsesNeverSucceedOrEchoDetails(int status, string body)
    {
        using var handler = new RecordingHandler(_ => ContractHttp.Json(body, (HttpStatusCode)status));
        var result = await InvokeWrite(handler);
        Assert.Equal(1, result.Exit);
        Assert.Empty(result.Output);
        Assert.NotEmpty(result.Error);
        Assert.DoesNotContain("hidden", result.Error);
    }

    [Fact]
    public async Task MigrationStopsAtFirstPendingWriteAndKeepsDistinctKeysAcrossRetries()
    {
        var path = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(path, """[{"name":"first"},{"name":"checkout"},{"name":"later"}]""");
            using var handler = new RecordingHandler(request =>
                request.Method == HttpMethod.Get
                    ? ContractHttp.Json("""[{"featureKey":"first","name":"First"},{"featureKey":"checkout","name":"Checkout"}]""")
                    : request.RequestUri!.AbsolutePath.EndsWith("/first", StringComparison.Ordinal)
                        ? Response("applied") : Response("pending"));

            for (var i = 0; i < 2; i++)
            {
                var result = await Invoke(handler, ["migrate", "unleash", "--file", path, "--apply",
                    "--app", "shop", "--env", "Production", "--idempotency-key", Key, "--json"]);
                Assert.Equal(3, result.Exit);
                AssertPendingJson(result.Output);
                using var report = JsonDocument.Parse(result.Error);
                Assert.Equal(2, report.RootElement.GetProperty("pendingRow").GetInt32());
                Assert.Equal(3, report.RootElement.GetProperty("compatibility").GetProperty("skippedCount").GetInt32());
            }
            Assert.Equal(6, handler.Requests.Count);
            Assert.DoesNotContain(handler.Requests, r => r.Method == HttpMethod.Post);
            Assert.All(handler.Requests.Where(r => r.Method == HttpMethod.Get),
                r => Assert.False(r.Headers.Contains("Idempotency-Key")));
            var keys = handler.Requests.Where(r => r.Method == HttpMethod.Put).Select(RequestKey).ToArray();
            Assert.Equal(4, keys.Length);
            Assert.NotEqual(keys[0], keys[1]);
            Assert.Equal(keys[..2], keys[2..]);
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Theory]
    [InlineData(null, "/api/v2")]
    [InlineData("https://api.example.test/api/", "/api")]
    [InlineData("https://api.example.test/api/v2/", "/api/v2")]
    [InlineData("https://api.example.test/gateway/api/v1", "/gateway/api/v1")]
    public async Task UsesVersionedManagementDefaultAndRespectsOverrides(string? baseUrl, string prefix)
    {
        using var handler = new RecordingHandler(_ => Response("pending"));
        using var http = new HttpClient(handler);
        var api = new TogglyApiClient(http, new AuthService(http), baseUrl ?? new Models.TogglyConfig().BaseUrl);
        var command = CliApplication.CreateRootCommand(_ => api, outputWriter: TextWriter.Null);
        Assert.Equal(3, await command.InvokeAsync(["feature", "update-environment", .. WriteArgs]));
        var request = Assert.Single(handler.Requests);
        Assert.Equal(prefix + "/applications/shop/environments/Production/features/checkout",
            request.RequestUri!.AbsolutePath);
    }

    [Theory]
    [InlineData(200, 0)]
    [InlineData(201, 0)]
    [InlineData(202, 1)]
    [InlineData(206, 1)]
    [InlineData(403, 1)]
    public async Task MigrationScriptReportsAppliedOnlyForCompletedCreation(int status, int expectedExit)
    {
        var path = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(path, """[{"name":"checkout"}]""");
            using var handler = new RecordingHandler(request => request.Method == HttpMethod.Get
                ? ContractHttp.Json("[]")
                : ContractHttp.Json("""{"name":"hidden","featureKey":"checkout"}""", (HttpStatusCode)status));
            var result = await Invoke(handler, ["migrate", "unleash", "--file", path,
                "--app", "shop", "--env", "Production", "--apply", "--json"]);
            Assert.Equal(expectedExit, result.Exit);
            Assert.DoesNotContain("hidden", result.Output + result.Error);
            Assert.All(handler.Requests, request => Assert.False(request.Headers.Contains("Idempotency-Key")));
            if (expectedExit != 0)
            {
                Assert.Empty(result.Output);
                return;
            }

            Assert.StartsWith("{", result.Output);
            using var summary = JsonDocument.Parse(result.Output);
            Assert.Equal("applied", summary.RootElement.GetProperty("status").GetString());
            Assert.Equal(1, summary.RootElement.GetProperty("created").GetInt32());
            Assert.Equal(0, summary.RootElement.GetProperty("updated").GetInt32());
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public async Task DeviceLoginExpirationAndTimeoutDoNotPrintUntrustedMessages()
    {
        using var expired = new RecordingHandler(_ => throw new AuthSessionExpiredException("hidden"));
        var result = await InvokeWrite(expired);
        Assert.Equal(1, result.Exit);
        Assert.DoesNotContain("hidden", result.Error);
        Assert.Contains("auth login", result.Error);

        using var timeout = new RecordingHandler(_ => throw new TaskCanceledException("hidden"));
        result = await InvokeWrite(timeout);
        Assert.Equal(1, result.Exit);
        Assert.DoesNotContain("hidden", result.Error);
        Assert.Contains("retry", result.Error, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData("GET", null)]
    [InlineData("put", null)]
    [InlineData("PUT", "/other")]
    [InlineData("PUT", "/api/v2/applications/shop/environments/production/features/checkout")]
    [InlineData("PUT", "https://other.example.test/api/v2/applications/shop/environments/Production/features/checkout")]
    public async Task RejectsAResponseForAnotherRequest(string method, string? target)
    {
        using var handler = new RecordingHandler(request =>
        {
            var response = Response("applied");
            var uri = request.RequestUri!;
            response.RequestMessage = new HttpRequestMessage(
                new HttpMethod(method), target == null ? uri : new Uri(uri, target));
            return response;
        });

        var result = await InvokeWrite(handler, "--json");
        Assert.Equal(1, result.Exit);
        Assert.Empty(result.Output);
        Assert.DoesNotContain("other", result.Error);
    }

    [Fact]
    public async Task RejectsAMutatedOriginalRequestEvenWhenResponseIsPending()
    {
        using var handler = new RecordingHandler(request =>
        {
            request.RequestUri = new Uri(request.RequestUri!, "/other");
            var response = Response("pending");
            response.RequestMessage = request;
            return response;
        });
        var result = await InvokeWrite(handler, "--json");
        Assert.Equal(1, result.Exit);
        Assert.Empty(result.Output);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MigrationJsonReportsSafePlanWarningsEvenWhenItStopsEarly(bool pending)
    {
        var path = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(path, """
                [
                  {"name":"checkout","enabled":true,"strategies":[{"name":"hidden-custom"}]},
                  {"name":"coupon","enabled":true,"strategies":[{"name":"default","constraints":[
                    {"contextName":"hidden-field","operator":"IN","values":["hidden-value"]}]}]},
                  {"name":"hidden-later","enabled":true,"strategies":[{"name":"default"}]}
                ]
                """);
            using var handler = new RecordingHandler(request =>
            {
                if (request.Method == HttpMethod.Get)
                    return ContractHttp.Json("""
                        [{"name":"Checkout","featureKey":"checkout"},{"name":"Coupon","featureKey":"coupon"},
                         {"name":"Later","featureKey":"hidden-later"}]
                        """);
                return pending && request.RequestUri!.AbsolutePath.EndsWith("/coupon", StringComparison.Ordinal)
                    ? Response("pending") : Response("applied");
            });

            var result = await Invoke(handler, ["migrate", "unleash", "--file", path,
                "--app", "shop", "--env", "Production", "--apply", "--json"]);
            Assert.Equal(pending ? 3 : 0, result.Exit);
            Assert.Equal(pending ? 3 : 4, handler.Requests.Count);
            Assert.DoesNotContain("hidden", result.Output + result.Error);
            using var output = JsonDocument.Parse(result.Output);
            if (pending)
            {
                AssertPendingJson(result.Output);
                Assert.StartsWith("{", result.Error);
            }
            else
            {
                Assert.Empty(result.Error);
                Assert.Equal("applied", output.RootElement.GetProperty("status").GetString());
                Assert.Equal(3, output.RootElement.GetProperty("updated").GetInt32());
                Assert.True(output.RootElement.TryGetProperty("compatibility", out _));
            }
            using var details = pending ? JsonDocument.Parse(result.Error) : null;
            var report = (details ?? output).RootElement.GetProperty("compatibility");
            Assert.Equal(1, report.GetProperty("mappedCount").GetInt32());
            Assert.Equal(1, report.GetProperty("partialCount").GetInt32());
            Assert.Equal(1, report.GetProperty("skippedCount").GetInt32());
            var warnings = report.GetProperty("warnings");
            Assert.Equal(2, warnings.GetArrayLength());
            Assert.Equal(1, warnings[0].GetProperty("row").GetInt32());
            Assert.Equal("skipped", warnings[0].GetProperty("mapping").GetString());
            Assert.Contains("off", warnings[0].GetProperty("message").GetString());
            Assert.Equal(2, warnings[1].GetProperty("row").GetInt32());
            Assert.Equal("partial", warnings[1].GetProperty("mapping").GetString());
            Assert.Contains("AlwaysOn", warnings[1].GetProperty("message").GetString());
            Assert.Contains("constraints were omitted", warnings[1].GetProperty("message").GetString(), StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            File.Delete(path);
        }
    }

    private static string RequestKey(HttpRequestMessage request)
    {
        var value = Assert.Single(request.Headers.GetValues("Idempotency-Key"));
        Assert.True(Guid.TryParseExact(value, "D", out var id));
        Assert.NotEqual(Guid.Empty, id);
        return value;
    }

    private static void AssertPendingJson(string text)
    {
        using var json = JsonDocument.Parse(text);
        Assert.Equal(2, json.RootElement.EnumerateObject().Count());
        Assert.Equal("pending", json.RootElement.GetProperty("status").GetString());
        Assert.Equal(ChangeId, json.RootElement.GetProperty("changeId").GetString());
    }

    private static HttpResponseMessage Response(string scenario)
    {
        var response = Fixture.GetProperty(scenario);
        var status = (HttpStatusCode)response.GetProperty("status").GetInt32();
        var body = response.GetProperty("body");
        return body.ValueKind == JsonValueKind.Null
            ? new HttpResponseMessage(status)
            : ContractHttp.Json(body.GetRawText(), status);
    }

    private static Task<(int Exit, string Output, string Error)> InvokeWrite(RecordingHandler handler, params string[] options)
        => Invoke(handler, ["feature", "update-environment", .. WriteArgs, .. options]);

    private static async Task<(int Exit, string Output, string Error)> Invoke(RecordingHandler handler, string[] args)
    {
        using var http = new HttpClient(handler, disposeHandler: false);
        var api = new TogglyApiClient(http, new AuthService(http), "https://api.example.test/api/v2");
        var stdout = new StringWriter();
        var stderr = new StringWriter();
        var command = CliApplication.CreateRootCommand(_ => api, outputWriter: stdout, errorWriter: stderr);
        return (await command.InvokeAsync(args), stdout.ToString(), stderr.ToString());
    }
}
