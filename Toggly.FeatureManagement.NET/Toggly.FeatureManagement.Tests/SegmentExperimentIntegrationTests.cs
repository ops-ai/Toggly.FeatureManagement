using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.FeatureManagement;
using Microsoft.FeatureManagement.FeatureFilters;
using Moq;
using System.Collections.Concurrent;
using System.Net;
using System.Reflection;
using Toggly.FeatureManagement.Data;
using Toggly.FeatureManagement.Filters;
using Toggly.Web;
using Xunit;

namespace Toggly.FeatureManagement.Tests;

public partial class TogglyFeatureProviderTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SegmentExperiment_TargetingAndAllMeasurementsRespectLiveParticipation(bool baseline)
    {
        SetupHttpClientWithResponse(HttpStatusCode.NotModified, "");
        var settings = CreateSettings();
        _provider = new TogglyFeatureProvider(settings, _hostEnvironmentMock.Object, _loggerFactoryMock.Object,
            _httpClientFactoryMock.Object, _serviceProviderMock.Object);
        var experiment = Guid.NewGuid().ToString();
        void Publish(bool remove)
        {
            var parameters = new Dictionary<string, string>
            {
                ["Experiment.Id"] = experiment,
                ["Experiment.Metrics"] = "[\"sales\"]",
                ["Experiment.Eligible:0"] = "Alice",
                ["Audience.Users:0"] = "Alice",
                ["Audience.DefaultRolloutPercentage"] = baseline ? "100" : "0",
                ["IgnoreCase"] = "true"
            };
            if (!remove)
            {
                parameters.Add("Experiment.Eligible:1", "Bob");
                parameters.Add("Audience.Exclusion.Users:0", "Bob");
            }
            var models = new List<FeatureDefinitionModel>
            {
                new() { FeatureKey = "Checkout", Filters = [new Data.FeatureFilter { Name = "Targeting", Parameters = parameters }] }
            };
            typeof(TogglyFeatureProvider).GetMethod("ApplyNewDefinitions", BindingFlags.NonPublic | BindingFlags.Instance)!
                .Invoke(_provider, [models]);
        }
        Publish(false);
        var context = new TargetingContext();
        var accessor = new Mock<ITargetingContextAccessor>();
        accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(context);
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton(accessor.Object);
        services.AddSingleton<IFeatureDefinitionModelProvider>(_provider);
        services.AddSingleton<IFeatureDefinitionProvider>(_provider);
        services.AddSingleton(Mock.Of<IMetricsRegistryService>());
        services.AddFeatureManagement().AddFeatureFilter<TogglyTargetingFilter>();
        using var sp = services.BuildServiceProvider();
        var exposures = new Mock<IFeatureUsageStatsProvider>();
        var manager = new TogglyFeatureManager(sp.GetRequiredService<IFeatureManager>(), exposures.Object, _provider, sp);
        using var metrics = new TogglyMetricsService(settings, _loggerFactoryMock.Object, _httpClientFactoryMock.Object,
            Mock.Of<IHostApplicationLifetime>(), sp, _provider, manager, Mock.Of<Metrics.MetricsClient>());

        async Task Visit(string user, bool enabled)
        {
            context.UserId = user;
            Assert.Equal(enabled, await manager.IsEnabledAsync("Checkout"));
            await metrics.MeasureAsync("sales", 1);
            await metrics.IncrementCounterAsync("sales", context, 1);
            await metrics.ObserveAsync("sales", 1);
        }

        await Visit("ALICE", true);
        await Visit("bob", false);
        await Visit("outsider", baseline);
        Publish(true);
        await Visit("bob", baseline);
        exposures.Verify(e => e.RecordCheckAsync("Checkout", true), Times.Once);
        exposures.Verify(e => e.RecordCheckAsync("Checkout", false), Times.Once);
        foreach (var name in new[] { "_stats", "_counters" })
        {
            var raw = typeof(TogglyMetricsService).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(metrics);
            var counts = Assert.IsType<ConcurrentDictionary<(string, string?, string), double>>(raw);
            Assert.Equal(1, counts[("sales", "Checkout", "enabled")]);
            Assert.Equal(1, counts[("sales", "Checkout", "disabled")]);
            Assert.Equal(4, counts.Where(c => c.Key.Item2 == null).Sum(c => c.Value));
        }
        var observations = Assert.IsType<ConcurrentBag<(DateTime, string, string?, string, double)>>(
            typeof(TogglyMetricsService).GetField("_observations", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(metrics));
        Assert.Single(observations.Where(o => o.Item3 == "Checkout" && o.Item4 == "enabled"));
        Assert.Single(observations.Where(o => o.Item3 == "Checkout" && o.Item4 == "disabled"));
        Assert.Equal(4, observations.Count(o => o.Item3 == null));
    }
}
