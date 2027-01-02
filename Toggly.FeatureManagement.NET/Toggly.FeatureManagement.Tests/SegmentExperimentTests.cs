using Toggly.FeatureManagement.Data;
using Xunit;

namespace Toggly.FeatureManagement.Tests;

public sealed class SegmentExperimentTests
{
    [Theory]
    [InlineData("ALICE", true)]
    [InlineData("bob", true)]
    [InlineData("outsider", false)]
    [InlineData(null, false)]
    public void OnlyParticipantsCountForMeasurementsAndExposures(string? user, bool eligible)
    {
        var definition = Model();
        var experiment = SegmentExperiment.Read(definition);
        Assert.NotNull(experiment);
        Assert.Equal(eligible, experiment.Includes(user));
        Assert.Equal(eligible, experiment.Includes(user, "sales"));
        Assert.False(experiment.Includes(user, "unrelated"));
    }

    [Fact]
    public async Task ExposureIsNotAttributedIfCurrentIdentityBecomesUnavailable()
    {
        var model = Model();
        using var exposure = new SegmentExperiment.Exposure(SegmentExperiment.Read(model)!);
        SegmentExperiment.Exposure.Capture(model.FeatureKey, model.Filters[0].Parameters!["Experiment.Id"], "Alice");
        Assert.False(await exposure.MatchesAsync(true, accessor: null, context: null));
    }

    [Fact]
    public void RemovingMembersChangesAttributionWithoutMutatingOldDefinitions()
    {
        var original = SegmentExperiment.Read(Model());
        var next = Model();
        next.Filters[0].Parameters!.Remove("Experiment.Eligible:0");
        Assert.False(SegmentExperiment.Read(next)!.Includes("alice"));
        Assert.True(original!.Includes("alice"));
    }

    [Fact]
    public void MalformedMetadataDoesNotFallBackToUnrestrictedAttribution()
    {
        var broken = Model();
        broken.Filters[0].Parameters!["Experiment.Metrics"] = "bad";
        Assert.False(SegmentExperiment.Read(broken)!.Includes("alice", "sales"));
        Assert.Null(SegmentExperiment.Read(new FeatureDefinitionModel()));
    }

    private static FeatureDefinitionModel Model() => new()
    {
        FeatureKey = "Checkout",
        Filters = [new FeatureFilter
        {
            Name = "Targeting",
            Parameters = new()
            {
                ["Experiment.Id"] = Guid.NewGuid().ToString(),
                ["Experiment.Metrics"] = "[\"sales\"]",
                ["Experiment.Eligible:0"] = "Alice",
                ["Experiment.Eligible:1"] = "Bob",
                ["Audience.Users:0"] = "Alice",
                ["Audience.Exclusion.Users:0"] = "Bob"
            }
        }]
    };
}
