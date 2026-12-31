using Microsoft.FeatureManagement.FeatureFilters;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Threading.Tasks;
using Toggly.FeatureManagement.Data;

namespace Toggly.FeatureManagement
{
    /// <summary>Immutable, definition-scoped eligibility. Never send the user's identity with a measurement.</summary>
    internal sealed class SegmentExperiment
    {
        private static readonly ConditionalWeakTable<FeatureDefinitionModel, SegmentExperiment> Cache =
            new ConditionalWeakTable<FeatureDefinitionModel, SegmentExperiment>();
        private readonly HashSet<string> _users = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> _treatment = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> _metrics = new HashSet<string>(StringComparer.Ordinal);
        private readonly bool _present;
        internal string FeatureKey { get; }

        private SegmentExperiment(FeatureDefinitionModel model)
        {
            FeatureKey = model.FeatureKey;
            var p = model.Filters?.FirstOrDefault(f => f.Parameters?.ContainsKey("Experiment.Id") == true)?.Parameters;
            if (p == null) return;
            _present = true;
            if (!Guid.TryParse(p["Experiment.Id"], out _) || !p.TryGetValue("Experiment.Metrics", out var raw) ||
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

        internal bool Includes(string? identity, string? metric = null) =>
            !string.IsNullOrWhiteSpace(identity) && _users.Contains(identity!) && (metric == null || _metrics.Contains(metric));

        internal bool Treatment(string identity) => _treatment.Contains(identity);

        // Match the targeting filter's context. An explicit context for a different user cannot be attributed.
        internal static async Task<string?> IdentityAsync(ITargetingContextAccessor? accessor, object? context)
        {
            if (accessor == null) return null;
            var identity = (await accessor.GetContextAsync().ConfigureAwait(false))?.UserId;
            if (context != null && (!(context is ITargetingContext supplied) ||
                !string.Equals(supplied.UserId, identity, StringComparison.OrdinalIgnoreCase))) return null;
            return identity;
        }
    }
}
