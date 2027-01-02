using Microsoft.FeatureManagement.FeatureFilters;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Toggly.FeatureManagement.Data;

namespace Toggly.FeatureManagement
{
    /// <summary>Immutable, definition-scoped eligibility. Never send the user's identity with a measurement.</summary>
    internal sealed class SegmentExperiment
    {
        private static readonly ConditionalWeakTable<FeatureDefinitionModel, SegmentExperiment> Cache =
            new ConditionalWeakTable<FeatureDefinitionModel, SegmentExperiment>();
        private readonly HashSet<string> _users;
        private readonly HashSet<string> _treatment;
        private readonly HashSet<string> _metrics = new HashSet<string>(StringComparer.Ordinal);
        private readonly bool _present;
        private readonly Guid _id;
        internal string FeatureKey { get; }

        private SegmentExperiment(FeatureDefinitionModel model)
        {
            FeatureKey = model.FeatureKey;
            var p = model.Filters?.FirstOrDefault(f => f.Parameters?.ContainsKey("Experiment.Id") == true)?.Parameters;
            // IConfiguration keys are case-insensitive. TogglyTargetingFilter defaults IgnoreCase to true.
            var policy = p?.FirstOrDefault(pair => string.Equals(pair.Key, "IgnoreCase", StringComparison.OrdinalIgnoreCase)).Value;
            var ignoreCase = true;
            var validPolicy = policy == null || bool.TryParse(policy, out ignoreCase);
            var comparer = ignoreCase ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
            _users = new HashSet<string>(comparer);
            _treatment = new HashSet<string>(comparer);
            if (p == null) return;
            _present = true;
            if (!validPolicy) return;
            if (!Guid.TryParse(p["Experiment.Id"], out _id) || !p.TryGetValue("Experiment.Metrics", out var raw) ||
                string.IsNullOrWhiteSpace(raw)) return;
            try { _metrics.UnionWith(JsonSerializer.Deserialize<string[]>(raw) ?? Array.Empty<string>()); }
            catch (JsonException) { return; }
            foreach (var pair in p)
            {
                if (pair.Key.StartsWith("Experiment.Eligible:", StringComparison.Ordinal)) _users.Add(pair.Value);
                if (pair.Key.StartsWith("Audience.Users:", StringComparison.Ordinal)) _treatment.Add(pair.Value);
            }
        }

        internal static SegmentExperiment? Read(FeatureDefinitionModel model)
        {
            var value = Cache.GetValue(model, key => new SegmentExperiment(key));
            return value._present ? value : null;
        }

        internal bool Includes(string? identity, string? metric = null, object? context = null) =>
            !string.IsNullOrWhiteSpace(identity) && _users.Contains(identity!)
            && (metric == null || _metrics.Contains(metric))
            && (context == null || context is ITargetingContext supplied && _users.Comparer.Equals(supplied.UserId, identity));

        internal bool Tracks(string metric) => _metrics.Contains(metric);

        internal bool Treatment(string identity) => _treatment.Contains(identity);

        // Resolve once. Different flags for the same metric can use different identity comparers.
        internal static async Task<string?> IdentityAsync(ITargetingContextAccessor? accessor)
        {
            if (accessor == null) return null;
            try { return (await accessor.GetContextAsync().ConfigureAwait(false))?.UserId; }
            catch (Exception)
            {
                // Background metrics may run outside a request. Keep global telemetry, omit attribution.
                return null;
            }
        }

        /// <summary>Bind exposure to the user actually evaluated by the targeting filter.</summary>
        internal sealed class Exposure : IDisposable
        {
            private static readonly AsyncLocal<Exposure?> Current = new AsyncLocal<Exposure?>();
            private readonly Exposure? _previous;
            private readonly SegmentExperiment _experiment;
            private string? _evaluatedUser;

            internal Exposure(SegmentExperiment experiment)
            {
                _experiment = experiment;
                _previous = Current.Value;
                Current.Value = this;
            }

            internal static void Capture(string feature, string? experimentId, string? identity)
            {
                var current = Current.Value;
                if (current != null && current._experiment.FeatureKey == feature &&
                    Guid.TryParse(experimentId, out var id) && current._experiment._id == id)
                    current._evaluatedUser = identity;
            }

            internal async Task<bool> MatchesAsync(bool allowed, ITargetingContextAccessor? accessor, object? context)
            {
                var identity = _evaluatedUser;
                if (identity == null || !_experiment.Includes(identity, context: context) || _experiment.Treatment(identity) != allowed)
                    return false;
                var currentIdentity = await IdentityAsync(accessor).ConfigureAwait(false);
                return currentIdentity != null && _experiment._users.Comparer.Equals(identity, currentIdentity);
            }

            public void Dispose() => Current.Value = _previous;
        }
    }
}
