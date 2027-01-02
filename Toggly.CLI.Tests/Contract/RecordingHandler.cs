using System.Net;
using System.Text;

namespace Toggly.CLI.Tests;

/// <summary>
/// Shared HTTP request recorder for CLI contract and coverage tests.
/// </summary>
internal sealed class RecordingHandler(Func<HttpRequestMessage, HttpResponseMessage> responseFactory) : HttpMessageHandler
{
    public List<HttpRequestMessage> Requests { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        // Capture the wire request while its content is still available. Production
        // code can dispose its HttpRequestMessage immediately after receiving a reply.
        var snapshot = new HttpRequestMessage(request.Method, request.RequestUri);
        foreach (var header in request.Headers)
            snapshot.Headers.TryAddWithoutValidation(header.Key, header.Value);
        if (request.Content != null)
        {
            snapshot.Content = new ByteArrayContent(await request.Content.ReadAsByteArrayAsync(cancellationToken));
            foreach (var header in request.Content.Headers)
                snapshot.Content.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        Requests.Add(snapshot);
        var response = responseFactory(request);
        response.RequestMessage ??= request;
        return response;
    }
}

internal static class ContractHttp
{
    public static HttpResponseMessage Json(string json, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };
}
