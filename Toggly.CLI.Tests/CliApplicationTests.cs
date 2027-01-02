using System.CommandLine;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Toggly.CLI;
using Toggly.CLI.Services;
using Xunit;

namespace Toggly.CLI.Tests;

public class CliApplicationTests
{
    [Fact]
    public async Task CreateRootCommand_UsesProvidedClientFactoryForFeatureCreation()
    {
        // Arrange
        using var handler = new RecordingHandler(_ => JsonResponse("""
            {"name":"Payments","featureKey":"payments-enabled"}
            """));
        using var httpClient = new HttpClient(handler);
        var apiClient = new TogglyApiClient(
            httpClient,
            new AuthService(httpClient),
            "https://api.example.test");
        var command = CliApplication.CreateRootCommand(_ => apiClient);

        // Act
        var exitCode = await command.InvokeAsync([
            "create-feature",
            "--application-id", "app-1",
            "--name", "Payments",
            "--feature-key", "payments-enabled"
        ]);

        // Assert
        Assert.Equal(0, exitCode);
        var request = Assert.Single(handler.Requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal("/applications/app-1/features", request.RequestUri!.AbsolutePath);
    }

    [Fact]
    public async Task CreateRootCommand_UsesGlobalCredentialsWithTheDefaultClientFactory()
    {
        await using var server = await CliTestServer.StartAsync();
        var command = CliApplication.CreateRootCommand();

        var exitCode = await command.InvokeAsync([
            "--client-id", "cli-client",
            "--client-secret", "cli-secret",
            "--authority", server.BaseUrl,
            "--base-url", server.BaseUrl,
            "create-feature",
            "--application-id", "app-1",
            "--name", "Payments",
            "--feature-key", "payments-enabled"
        ]);

        Assert.Equal(0, exitCode);
        var requests = await server.Requests;
        Assert.Equal(3, requests.Count);
        Assert.Equal(("GET", "/.well-known/openid-configuration"), (requests[0].Method, requests[0].Path));
        Assert.Equal(("POST", "/connect/token"), (requests[1].Method, requests[1].Path));
        Assert.Contains("client_id=cli-client", requests[1].Body);
        Assert.Contains("client_secret=cli-secret", requests[1].Body);
        Assert.Equal(("POST", "/applications/app-1/features"), (requests[2].Method, requests[2].Path));
        Assert.Equal("Bearer cli-token", requests[2].Authorization);
        using var requestBody = JsonDocument.Parse(requests[2].Body);
        Assert.Equal("Payments", requestBody.RootElement.GetProperty("name").GetString());
        Assert.Equal("payments-enabled", requestBody.RootElement.GetProperty("featureKey").GetString());
    }

    [Fact]
    public async Task CreateRootCommand_MissingCredentials_ReturnsExitCode2()
    {
        var previousClientId = Environment.GetEnvironmentVariable("TOGGLY_CLIENT_ID");
        var previousClientSecret = Environment.GetEnvironmentVariable("TOGGLY_CLIENT_SECRET");
        try
        {
            Environment.SetEnvironmentVariable("TOGGLY_CLIENT_ID", null);
            Environment.SetEnvironmentVariable("TOGGLY_CLIENT_SECRET", null);

            var command = CliApplication.CreateRootCommand(
                secureTokenStoreFactory: () => new InMemorySecureTokenStore());

            var exitCode = await command.InvokeAsync([
                "create-feature",
                "--application-id", "app-1",
                "--name", "Payments",
                "--feature-key", "payments-enabled"
            ]);

            Assert.Equal(2, exitCode);
        }
        finally
        {
            Environment.SetEnvironmentVariable("TOGGLY_CLIENT_ID", previousClientId);
            Environment.SetEnvironmentVariable("TOGGLY_CLIENT_SECRET", previousClientSecret);
        }
    }

    [Theory]
    [InlineData(303, "", false)]
    [InlineData(303, "[]", false)]
    [InlineData(307, "[]", false)]
    [InlineData(308, "", false)]
    [InlineData(303, """{"name":"Checkout","featureKey":"checkout"}""", true)]
    public async Task ManagementWritesNeverFollowRedirects(int status, string confirmation, bool create)
    {
        await using var server = await CliTestServer.StartAsync(status, confirmation);
        var output = new StringWriter();
        var error = new StringWriter();
        var command = CliApplication.CreateRootCommand(
            secureTokenStoreFactory: () => new InMemorySecureTokenStore(),
            outputWriter: output, errorWriter: error);
        string[] write = create
            ? ["feature", "create", "--name", "Checkout"]
            : ["feature", "update-environment", "--env", "Production", "--enable"];

        var exit = await command.InvokeAsync([
            "--client-id", "cli-client", "--client-secret", "cli-secret",
            "--authority", server.BaseUrl, "--base-url", server.BaseUrl + "api/v2", "--json",
            .. write, "--app", "shop", "--feature-key", "checkout"
        ]).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal(1, exit);
        Assert.Empty(output.ToString());
        Assert.NotEmpty(error.ToString());
        Assert.DoesNotContain("confirmation", error.ToString());
        Assert.Equal(create ? "POST" : "PUT", server.RedirectedRequest?.Method);
        Assert.Equal(create ? "/api/v2/applications/shop/features" :
            "/api/v2/applications/shop/environments/Production/features/checkout", server.RedirectedRequest?.Path);
        Assert.False(server.ConfirmationRequested);
    }

    private static HttpResponseMessage JsonResponse(string json) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json")
    };
}

internal sealed class CliTestServer : IAsyncDisposable
{
    private readonly HttpListener listener;
    private readonly Task<List<CliRequest>> requests;

    private CliTestServer(HttpListener listener, int? redirectStatus, string confirmation)
    {
        this.listener = listener;
        requests = HandleRequestsAsync(redirectStatus, confirmation);
    }

    public string BaseUrl => listener.Prefixes.Single();

    public Task<List<CliRequest>> Requests => requests;

    public CliRequest? RedirectedRequest { get; private set; }

    public bool ConfirmationRequested { get; private set; }

    public static Task<CliTestServer> StartAsync(int? redirectStatus = null, string confirmation = "")
    {
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{GetAvailablePort()}/");
        listener.Start();
        return Task.FromResult(new CliTestServer(listener, redirectStatus, confirmation));
    }

    public async ValueTask DisposeAsync()
    {
        listener.Close();
        await requests;
    }

    private async Task<List<CliRequest>> HandleRequestsAsync(int? redirectStatus, string confirmation)
    {
        var capturedRequests = new List<CliRequest>();
        try
        {
            for (var index = 0; index < (redirectStatus.HasValue ? 4 : 3); index++)
            {
                var context = await listener.GetContextAsync();
                using var reader = new StreamReader(context.Request.InputStream, context.Request.ContentEncoding);
                var body = await reader.ReadToEndAsync();
                capturedRequests.Add(new(
                    context.Request.HttpMethod,
                    context.Request.Url!.AbsolutePath,
                    context.Request.Headers["Authorization"],
                    body));

                if (index == 2 && redirectStatus.HasValue)
                {
                    RedirectedRequest = capturedRequests[^1];
                    context.Response.StatusCode = redirectStatus.Value;
                    context.Response.RedirectLocation = "/confirmation";
                    context.Response.Close();
                    continue;
                }
                if (index == 3)
                    ConfirmationRequested = true;

                var response = context.Request.Url.AbsolutePath switch
                {
                    "/.well-known/openid-configuration" =>
                        $$"""{"token_endpoint":"{{BaseUrl}}connect/token"}""",
                    "/connect/token" => """{"access_token":"cli-token","expires_in":3600,"token_type":"Bearer"}""",
                    "/applications/app-1/features" => """{"name":"Payments","featureKey":"payments-enabled"}""",
                    "/confirmation" => confirmation,
                    _ => "{}"
                };
                var responseBytes = Encoding.UTF8.GetBytes(response);
                context.Response.ContentType = "application/json";
                context.Response.ContentLength64 = responseBytes.Length;
                await context.Response.OutputStream.WriteAsync(responseBytes);
                context.Response.Close();
            }
        }
        catch (ObjectDisposedException) when (!listener.IsListening)
        {
        }
        catch (HttpListenerException) when (!listener.IsListening)
        {
        }

        return capturedRequests;
    }

    private static int GetAvailablePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }
}

internal sealed record CliRequest(string Method, string Path, string? Authorization, string Body);
