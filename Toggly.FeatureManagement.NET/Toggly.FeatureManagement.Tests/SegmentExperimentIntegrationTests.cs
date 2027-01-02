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
    private ServiceProvider CreateEvaluationServices(ITargetingContextAccessor accessor)
    {
        SetupHttpClientWithResponse(HttpStatusCode.NotModified, "");
        _provider = new TogglyFeatureProvider(CreateSettings(), _hostEnvironmentMock.Object, _loggerFactoryMock.Object,
            _httpClientFactoryMock.Object, _serviceProviderMock.Object);
        typeof(TogglyFeatureProvider).GetField("_loaded", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(_provider, true);
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton(accessor);
        services.AddSingleton<IFeatureDefinitionModelProvider>(_provider);
        services.AddSingleton<IFeatureDefinitionProvider>(_provider);
        services.AddSingleton(Mock.Of<IMetricsRegistryService>());
        services.AddFeatureManagement().AddFeatureFilter<TogglyTargetingFilter>();
        return services.BuildServiceProvider();
    }

    private static FeatureDefinitionModel Audience(string feature, bool experiment, string? ignoreCase = null)
    {
        var parameters = new Dictionary<string, string>
        {
            ["Audience.Users:0"] = "Alice",
            ["Audience.DefaultRolloutPercentage"] = "0"
        };
        if (ignoreCase != null) parameters["IgnoreCase"] = ignoreCase;
        if (experiment)
        {
            parameters["Experiment.Id"] = Guid.NewGuid().ToString();
            parameters["Experiment.Metrics"] = "[\"sales\"]";
            parameters["Experiment.Eligible:0"] = "Alice";
        }
        return new() { FeatureKey = feature, Filters = [new Data.FeatureFilter { Name = "Targeting", Parameters = parameters }] };
    }

    private void ApplyAudience(params FeatureDefinitionModel[] models) =>
        typeof(TogglyFeatureProvider).GetMethod("ApplyNewDefinitions", BindingFlags.NonPublic | BindingFlags.Instance)!
            .Invoke(_provider, [models.ToList()]);

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task SegmentExperiment_RefreshKeepsOnlyOrdinaryChecksAndUsage(bool before, bool after)
    {
        var delayed = new TaskCompletionSource<TargetingContext>(TaskCreationOptions.RunContinuationsAsynchronously);
        var accessor = new Mock<ITargetingContextAccessor>();
        accessor.Setup(a => a.GetContextAsync()).Returns(new ValueTask<TargetingContext>(delayed.Task));
        using var sp = CreateEvaluationServices(accessor.Object);
        var exposures = new Mock<IFeatureUsageStatsProvider>();
        var manager = new TogglyFeatureManager(sp.GetRequiredService<IFeatureManager>(), exposures.Object, _provider!, sp);
        ApplyAudience(Audience("Checkout", before), Audience("Other", false));
        var user = new TargetingContext { UserId = "Alice" };
        var check = manager.IsEnabledAsync("Checkout");
        var usage = manager.IsEnabledAsync("Checkout", "request");
        Assert.False(check.IsCompleted);
        Assert.False(usage.IsCompleted);
        ApplyAudience(Audience("Checkout", after), Audience("Other", true));
        delayed.SetResult(user);
        Assert.True(await check);
        Assert.True(await usage);
        var expected = !before && !after ? Times.Once() : Times.Never();
        exposures.Verify(e => e.RecordCheckAsync("Checkout", true), expected);
        exposures.Verify(e => e.RecordUsageAsync("Checkout", "request", true), expected);
    }

    [Fact]
    public async Task SegmentExperiment_EachFlagUsesItsOwnCasePolicyForSharedMetricsAndContext()
    {
        var user = new TargetingContext { UserId = "Alice" };
        var otherCase = new TargetingContext { UserId = "ALICE" };
        var accessor = new Mock<ITargetingContextAccessor>();
        accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(user);
        using var sp = CreateEvaluationServices(accessor.Object);
        var exposures = new Mock<IFeatureUsageStatsProvider>();
        var manager = new TogglyFeatureManager(sp.GetRequiredService<IFeatureManager>(), exposures.Object, _provider!, sp);
        using var metrics = new TogglyMetricsService(CreateSettings(), _loggerFactoryMock.Object, _httpClientFactoryMock.Object,
            Mock.Of<IHostApplicationLifetime>(), sp, _provider!, manager, Mock.Of<Metrics.MetricsClient>());
        ApplyAudience(Audience("Strict", true, "false"), Audience("Fold", true, "true"), Audience("Default", true));
        Assert.False(_provider!.SegmentExperiments["Strict"].Includes("ALICE"));
        Assert.False(_provider.SegmentExperiments["Strict"].Treatment("ALICE"));
        foreach (var key in new[] { "Strict", "Fold", "Default" })
        {
            Assert.True(_provider.TryGetFeatureModel(key, out var model));
            var id = model!.Filters[0].Parameters!["Experiment.Id"];
            using var exposure = new SegmentExperiment.Exposure(_provider.SegmentExperiments[key]);
            SegmentExperiment.Exposure.Capture(key, id, "Alice");
            Assert.Equal(key != "Strict", await exposure.MatchesAsync(true, accessor.Object, otherCase));
            accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(otherCase);
            Assert.Equal(key != "Strict", await exposure.MatchesAsync(true, accessor.Object, null));
            accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(user);
        }

        await metrics.MeasureAsync("sales", otherCase, 1);
        await metrics.MeasureAsync("sales", user, 2);
        accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(otherCase);
        Assert.False(await manager.IsEnabledAsync("Strict"));
        exposures.Verify(e => e.RecordCheckAsync("Strict", It.IsAny<bool>()), Times.Never);
        await metrics.MeasureAsync("sales", 4);
        var counts = Assert.IsType<ConcurrentDictionary<(string, string?, string), double>>(
            typeof(TogglyMetricsService).GetField("_stats", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(metrics));
        Assert.Equal(2, counts[("sales", "Strict", "enabled")]);
        Assert.Equal(7, counts[("sales", "Fold", "enabled")]);
        Assert.Equal(7, counts[("sales", "Default", "enabled")]);
        Assert.Equal(7, counts[("sales", null, "enabled")]);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SegmentExperiment_TargetingAndAllMeasurementsRespectLiveParticipation(bool baseline)
    {
        var context = new TargetingContext();
        var accessor = new Mock<ITargetingContextAccessor>();
        accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(context);
        using var sp = CreateEvaluationServices(accessor.Object);
        var experiment = Guid.NewGuid().ToString();
        void Publish(bool remove, bool legacy = false)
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
                new() { FeatureKey = "Checkout", Filters = [new Data.FeatureFilter { Name = "Targeting", Parameters = parameters }] },
                new() { FeatureKey = "Ordinary", Filters = [new Data.FeatureFilter { Name = "AlwaysOn" }] }
            };
            if (legacy)
            {
                models[0].Metrics = ["sales"];
                models[0].Filters = [new Data.FeatureFilter { Name = "AlwaysOn", Parameters = new() }];
            }
            ApplyAudience(models.ToArray());
        }
        Publish(false);
        var exposures = new Mock<IFeatureUsageStatsProvider>();
        var manager = new TogglyFeatureManager(sp.GetRequiredService<IFeatureManager>(), exposures.Object, _provider!, sp);
        using var metrics = new TogglyMetricsService(CreateSettings(), _loggerFactoryMock.Object, _httpClientFactoryMock.Object,
            Mock.Of<IHostApplicationLifetime>(), sp, _provider!, manager, Mock.Of<Metrics.MetricsClient>());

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
        // Suspend targeting after the definition is selected. An earlier audience must never
        // gain eligibility from a new publication while a check is still running.
        var delayed = new TaskCompletionSource<TargetingContext>(TaskCreationOptions.RunContinuationsAsynchronously);
        accessor.Setup(a => a.GetContextAsync()).Returns(new ValueTask<TargetingContext>(delayed.Task));
        var pending = manager.IsEnabledAsync("Checkout");
        Assert.False(pending.IsCompleted);
        Publish(false);
        delayed.SetResult(new TargetingContext { UserId = "Bob" });
        await pending;
        exposures.Verify(e => e.RecordCheckAsync("Checkout", It.IsAny<bool>()), Times.Exactly(2));

        // The second context read cannot turn an outsider into an eligible exposure.
        accessor.SetupSequence(a => a.GetContextAsync())
            .ReturnsAsync(new TargetingContext { UserId = "outsider" })
            .ReturnsAsync(new TargetingContext { UserId = "Alice" });
        Assert.Equal(baseline, await manager.IsEnabledAsync("Checkout"));
        exposures.Verify(e => e.RecordCheckAsync("Checkout", It.IsAny<bool>()), Times.Exactly(2));

        var measurement = new TaskCompletionSource<TargetingContext>(TaskCreationOptions.RunContinuationsAsynchronously);
        accessor.Setup(a => a.GetContextAsync()).Returns(new ValueTask<TargetingContext>(measurement.Task));
        var inFlight = Task.WhenAll(metrics.MeasureAsync("sales", 1),
            metrics.IncrementCounterAsync("sales", 1), metrics.ObserveAsync("sales", 1));
        Assert.False(inFlight.IsCompleted);
        Publish(true);
        measurement.SetResult(new TargetingContext { UserId = "Bob" });
        await inFlight;

        // Switching the same feature to ordinary experiment tracking cannot cause double accounting.
        var transition = new TaskCompletionSource<TargetingContext>(TaskCreationOptions.RunContinuationsAsynchronously);
        accessor.Setup(a => a.GetContextAsync()).Returns(new ValueTask<TargetingContext>(transition.Task));
        var queued = metrics.MeasureAsync("sales", 1);
        Assert.False(queued.IsCompleted);
        Publish(true, legacy: true);
        transition.SetResult(new TargetingContext { UserId = "Alice" });
        await queued;
        Publish(true);
        accessor.Invocations.Clear();
        accessor.Setup(a => a.GetContextAsync()).Throws(new InvalidOperationException("No HTTP context"));
        await metrics.MeasureAsync("background", 1);
        await metrics.IncrementCounterAsync("background", 1);
        await metrics.ObserveAsync("background", 1);
        accessor.Verify(a => a.GetContextAsync(), Times.Never);
        await metrics.MeasureAsync("sales", 1);
        await metrics.IncrementCounterAsync("sales", 1);
        await metrics.ObserveAsync("sales", 1);
        foreach (var name in new[] { "_stats", "_counters" })
        {
            var raw = typeof(TogglyMetricsService).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(metrics);
            var counts = Assert.IsType<ConcurrentDictionary<(string, string?, string), double>>(raw);
            Assert.Equal(1, counts[("sales", "Checkout", "enabled")]);
            Assert.Equal(1, counts[("sales", "Checkout", "disabled")]);
            Assert.Equal(name == "_stats" ? 7 : 6, counts[("sales", null, "enabled")]);
            Assert.Equal(1, counts[("background", null, "enabled")]);
        }
        var observations = Assert.IsType<ConcurrentBag<(DateTime, string, string?, string, double)>>(
            typeof(TogglyMetricsService).GetField("_observations", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(metrics));
        Assert.Single(observations, o => o.Item3 == "Checkout" && o.Item4 == "enabled");
        Assert.Single(observations, o => o.Item3 == "Checkout" && o.Item4 == "disabled");
        Assert.Equal(6, observations.Count(o => o.Item2 == "sales" && o.Item3 == null));
        Assert.Single(observations, o => o.Item2 == "background" && o.Item3 == null);

        Publish(false);
        var previous = _provider!.SegmentExperiments;
        var invalid = new List<FeatureDefinitionModel>
        {
            new() { FeatureKey = "Checkout", Filters = [new Data.FeatureFilter { Name = "AlwaysOn" }] },
            new() { FeatureKey = "Ordinary", Filters = [] },
            new() { FeatureKey = "Malformed", Filters = null! }
        };
        Assert.Throws<TargetInvocationException>(() => typeof(TogglyFeatureProvider)
            .GetMethod("ApplyNewDefinitions", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(_provider, [invalid]));
        Assert.Same(previous, _provider.SegmentExperiments);
        accessor.Setup(a => a.GetContextAsync()).ReturnsAsync(new TargetingContext { UserId = "Bob" });
        exposures.Invocations.Clear();
        Assert.True(await manager.IsEnabledAsync("Ordinary"));
        Assert.False(await manager.IsEnabledAsync("Checkout"));
        exposures.Verify(e => e.RecordCheckAsync("Ordinary", true), Times.Once);
        exposures.Verify(e => e.RecordCheckAsync("Checkout", false), Times.Once);
        await metrics.ObserveAsync("sales", 1);
        Assert.Equal(2, observations.Count(o => o.Item3 == "Checkout" && o.Item4 == "disabled"));
    }
}
