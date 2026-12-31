using Microsoft.Extensions.DependencyInjection;
using Microsoft.FeatureManagement;
using Microsoft.FeatureManagement.FeatureFilters;
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Toggly.FeatureManagement.Context;
using Toggly.FeatureManagement.Data;
using Toggly.FeatureManagement.Filters;

namespace Toggly.FeatureManagement
{
    /// <summary>
    /// Extended feature manager enabled to record feature check stats and optionally check for security
    /// </summary>
    public class TogglyFeatureManager : IFeatureManager
    {
        private readonly IFeatureManager _featureManager;
        private readonly ITargetingContextAccessor? _targeting;

        private readonly IFeatureUsageStatsProvider _featureUsageStatsProvider;

        private readonly ISecureFeatureProvider _secureFeatureProvider;

        private readonly IFeatureDefinitionModelProvider? _definitions;

        private readonly ITogglyEntityContextResolver? _entityResolver;

        private readonly IFeatureAuthorizationService? _featureAuthorizationService = null;

        private readonly IEvaluationSnapshotScope? _evaluationSnapshotScope;

        private readonly FeatureFilterDiagnostics? _featureFilterDiagnostics;

        /// <summary>
        /// Constructor
        /// </summary>
        /// <param name="featureManager"></param>
        /// <param name="featureUsageStatsProvider"></param>
        /// <param name="secureFeatureProvider"></param>
        /// <param name="serviceProvider"></param>
        public TogglyFeatureManager(IFeatureManager featureManager, IFeatureUsageStatsProvider featureUsageStatsProvider, ISecureFeatureProvider secureFeatureProvider, IServiceProvider serviceProvider)
        {
            _featureManager = featureManager;
            _targeting = serviceProvider.GetService<ITargetingContextAccessor>();
            _featureUsageStatsProvider = featureUsageStatsProvider;
            _secureFeatureProvider = secureFeatureProvider;
            _definitions = serviceProvider.GetService<IFeatureDefinitionModelProvider>();
            _entityResolver = serviceProvider.GetService<ITogglyEntityContextResolver>();
            _featureAuthorizationService = serviceProvider.GetService<IFeatureAuthorizationService>();
            _evaluationSnapshotScope = serviceProvider.GetService<IEvaluationSnapshotScope>();
            _featureFilterDiagnostics = serviceProvider.GetService<FeatureFilterDiagnostics>();
        }

        /// <summary>
        /// Get feature names
        /// </summary>
        /// <returns></returns>
        public IAsyncEnumerable<string> GetFeatureNamesAsync() => _featureManager.GetFeatureNamesAsync();

        /// <summary>
        /// Check if a feature is enabled
        /// </summary>
        /// <param name="feature"></param>
        /// <returns></returns>
        public async Task<bool> IsEnabledAsync(string feature)
        {
            using var evaluationScope = _evaluationSnapshotScope?.BeginScope();
            var provider = _definitions as TogglyFeatureProvider;
            var generation = provider?.SegmentExperiments;
            using var exposure = BeginExposure(generation, feature);
            bool allowed = await EvaluateUserOnlyAsync(feature).ConfigureAwait(false);
            allowed = await ApplySecurityAsync(feature, allowed).ConfigureAwait(false);

            //Notify usage stats service that it was checked
            if (await ShouldRecordAsync(feature, allowed, null, exposure, generation).ConfigureAwait(false))
                await _featureUsageStatsProvider.RecordCheckAsync(feature, allowed).ConfigureAwait(false);

            return allowed;
        }

        /// <summary>
        /// Check if a feature is enabled given a context
        /// </summary>
        /// <typeparam name="TContext"></typeparam>
        /// <param name="feature"></param>
        /// <param name="context"></param>
        /// <returns></returns>
        public async Task<bool> IsEnabledAsync<TContext>(string feature, TContext context)
        {
            using var evaluationScope = _evaluationSnapshotScope?.BeginScope();
            var provider = _definitions as TogglyFeatureProvider;
            var generation = provider?.SegmentExperiments;
            using var exposure = BeginExposure(generation, feature);
            bool allowed = await EvaluateWithContextAsync(feature, context).ConfigureAwait(false);
            allowed = await ApplySecurityAsync(feature, allowed).ConfigureAwait(false);

            //Notify usage stats service that it was checked
            if (await ShouldRecordAsync(feature, allowed, context, exposure, generation).ConfigureAwait(false))
                await _featureUsageStatsProvider.RecordUsageAsync(feature, context, allowed).ConfigureAwait(false);

            return allowed;
        }

        private async Task<bool> ShouldRecordAsync(string feature, bool allowed, object? context,
            SegmentExperiment.Exposure? exposure, IReadOnlyDictionary<string, SegmentExperiment>? generation)
        {
            var provider = _definitions as TogglyFeatureProvider;
            // Ordinary checks survive unrelated refreshes. Never attribute an ordinary check
            // to a newly started segment experiment, or a segment check to a later generation.
            if (exposure == null) return provider?.SegmentExperiments.ContainsKey(feature) != true;
            return await exposure.MatchesAsync(allowed, _targeting, context).ConfigureAwait(false)
                && ReferenceEquals(provider?.SegmentExperiments, generation);
        }

        private SegmentExperiment.Exposure? BeginExposure(IReadOnlyDictionary<string, SegmentExperiment>? generation,
            string feature)
        {
            if (generation != null)
                return generation.TryGetValue(feature, out var current) ? new SegmentExperiment.Exposure(current) : null;
            if (!TryGetDefinition(feature, out var model) || model == null) return null;
            var experiment = SegmentExperiment.Read(model);
            return experiment == null ? null : new SegmentExperiment.Exposure(experiment);
        }

        private async Task<bool> EvaluateUserOnlyAsync(string feature)
        {
            if (TryGetDefinition(feature, out var definition)
                && definition != null
                && ContextPropertyEvaluator.HasEntityFilters(definition))
            {
                await WarnForMissingFiltersAsync(feature).ConfigureAwait(false);
                return false;
            }

            await WarnForMissingFiltersAsync(feature).ConfigureAwait(false);
            return await _featureManager.IsEnabledAsync(feature).ConfigureAwait(false);
        }

        private async Task<bool> EvaluateWithContextAsync<TContext>(string feature, TContext context)
        {
            if (!TryGetDefinition(feature, out var definition) || definition == null
                || !ContextPropertyEvaluator.HasEntityFilters(definition))
            {
                await WarnForMissingFiltersAsync(feature).ConfigureAwait(false);
                return await _featureManager.IsEnabledAsync(feature, context).ConfigureAwait(false);
            }

            if (ContextPropertyEvaluator.HasUserFilters(definition))
            {
                await WarnForMissingFiltersAsync(feature).ConfigureAwait(false);
                if (!await _featureManager.IsEnabledAsync(feature).ConfigureAwait(false))
                    return false;
            }

            if (_entityResolver == null || !_entityResolver.TryResolve(context, out var entity) || entity == null)
                return false;

            return ContextPropertyEvaluator.EvaluateEntityFilters(definition, entity);
        }

        private bool TryGetDefinition(string feature, out FeatureDefinitionModel? definition)
        {
            definition = null;
            return _definitions != null && _definitions.TryGetFeatureModel(feature, out definition);
        }

        private async Task<bool> ApplySecurityAsync(string feature, bool allowed)
        {
            if (allowed && _featureAuthorizationService != null && _secureFeatureProvider.IsFeatureSecured(feature))
                allowed = await _featureAuthorizationService.IsAllowedAsync(feature).ConfigureAwait(false);

            return allowed;
        }

        private Task WarnForMissingFiltersAsync(string feature) =>
            _featureFilterDiagnostics == null
                ? Task.CompletedTask
                : _featureFilterDiagnostics.WarnForMissingFiltersOnFeatureAsync(feature);
    }
}
