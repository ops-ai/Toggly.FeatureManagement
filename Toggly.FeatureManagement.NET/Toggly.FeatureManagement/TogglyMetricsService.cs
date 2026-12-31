using ConcurrentCollections;
using Google.Protobuf.WellKnownTypes;
using Grpc.Core;
using Grpc.Net.Client;
using Grpc.Net.Client.Configuration;
using Grpc.Net.Client.Web;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.FeatureManagement;
using Microsoft.FeatureManagement.FeatureFilters;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Toggly.Web;

namespace Toggly.FeatureManagement
{
    public class TogglyMetricsService : IMetricsService, IMetricsDebug, IDisposable
    {
        private readonly string _appKey;

        private readonly string _environment;

        private readonly string _baseUrl;

        private readonly ILogger _logger;

        // Multi-variant support: Track metrics per variant name instead of boolean enabled/disabled
        private readonly ConcurrentDictionary<(string MetricKey, string? FeatureKey, string Variant), double> _stats = new ConcurrentDictionary<(string, string?, string), double>();
        
        private readonly ConcurrentDictionary<(string MetricKey, string? FeatureKey, string Variant), double> _counters = new ConcurrentDictionary<(string, string?, string), double>();
        
        private readonly ConcurrentBag<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> _observations = new ConcurrentBag<(DateTime, string, string?, string, double)>();

        /// <summary>
        /// Approximate pending observation count. Avoids contended <see cref="ConcurrentBag{T}.Count"/>
        /// on the hot ObserveAsync path; kept in sync via Interlocked increment/decrement.
        /// </summary>
        private int _pendingObservationCount;

        private readonly Timer _timer;

        /// <summary>
        /// Earliest UTC time the periodic timer may transmit. Collection keeps running on
        /// <see cref="DefaultSendInterval"/> while this is in the future; only the network send waits.
        /// Explicit sends (shutdown, tests) ignore it.
        /// </summary>
        private DateTime _nextSendUtc = DateTime.MinValue;

        private readonly string userAgent;

        private readonly IFeatureExperimentProvider _featureExperimentProvider;

        private readonly IFeatureManager _featureManager;
        private readonly ITargetingContextAccessor? _targeting;

        private readonly IMetricsRegistryService _metricsRegistryService;

        private readonly string? appInstanceName;

        private readonly Metrics.MetricsClient _metricsClient;

        /// <summary>
        /// keyed by feature name
        /// values are list of unique users with status: d-email vs e-email
        /// </summary>
        private readonly SemaphoreSlim _sendMetricsSemaphore = new SemaphoreSlim(1, 1);

        private volatile bool _disposed = false;
        private volatile bool _shuttingDown = false;

        /// <summary>
        /// Caps pending observation samples retained across failed sends to keep memory bounded.
        /// </summary>
        internal const int MaxPendingObservations = 10000;

        private readonly GrpcTransientError.BackoffState _transientBackoff = new GrpcTransientError.BackoffState();

        private static readonly TimeSpan DefaultSendInterval = TimeSpan.FromMinutes(1);

        private const string EnabledVariant = "enabled";

        private const string DisabledVariant = "disabled";

        public TogglyMetricsService(IOptions<TogglySettings> togglySettings, ILoggerFactory loggerFactory, IHttpClientFactory clientFactory, IHostApplicationLifetime applicationLifetime, IServiceProvider serviceProvider, IFeatureDefinitionProvider featureDefinitionProvider, IFeatureManager featureManager, Metrics.MetricsClient metricsClient)
        {
            _appKey = togglySettings.Value.AppKey;
            _environment = togglySettings.Value.Environment;
            _baseUrl = togglySettings.Value.ResolveMetricsBaseUrl();
            _featureExperimentProvider = (IFeatureExperimentProvider)featureDefinitionProvider;
            _featureManager = featureManager;
            _targeting = serviceProvider.GetService<ITargetingContextAccessor>();
            _metricsRegistryService = serviceProvider.GetRequiredService<IMetricsRegistryService>();
            appInstanceName = togglySettings.Value.InstanceName ?? Environment.MachineName;
            _metricsClient = metricsClient;

            _logger = loggerFactory.CreateLogger<TogglyMetricsService>();

            _timer = new Timer(TimerCallback, null, DefaultSendInterval, DefaultSendInterval);
            applicationLifetime.ApplicationStopping.Register(OnApplicationStopping);

            // Same shape as usage + definitions for platform SdkUserAgentParser.
            userAgent = TogglySdkIdentity.UserAgent;
        }

        private void OnApplicationStopping()
        {
            _shuttingDown = true;
            
            // Stop the timer immediately to prevent new callbacks
            _timer.Change(Timeout.Infinite, Timeout.Infinite);
            
            // Send metrics synchronously during shutdown to avoid async/dispose race conditions
            try
            {
                // Use a synchronous wait with timeout
                var sendTask = SendMetrics(suppressLogging: true);
                sendTask.Wait(TimeSpan.FromSeconds(30));
            }
            catch (AggregateException ae)
            {
                // Swallow exceptions during shutdown - logger may already be disposed
                foreach (var ex in ae.Flatten().InnerExceptions)
                {
                    TryLog(LogLevel.Error, ex, "Error sending metrics during shutdown");
                }
            }
            catch (Exception ex)
            {
                TryLog(LogLevel.Error, ex, "Error sending metrics during shutdown");
            }
        }

        /// <summary>
        /// Safely attempts to log, handling cases where the logger may be disposed
        /// </summary>
        private void TryLog(LogLevel level, string message, params object[] args)
        {
            if (_disposed) return;
            
            try
            {
                _logger.Log(level, message, args);
            }
            catch (ObjectDisposedException)
            {
                // Logger factory was disposed, ignore
            }
        }

        /// <summary>
        /// Safely attempts to log an exception, handling cases where the logger may be disposed
        /// </summary>
        private void TryLog(LogLevel level, Exception? exception, string message, params object[] args)
        {
            if (_disposed) return;
            
            try
            {
                _logger.Log(level, exception, message, args);
            }
            catch (ObjectDisposedException)
            {
                // Logger factory was disposed, ignore
            }
        }

        private volatile string _lastError = string.Empty;
        private DateTime? _lastErrorTime = null;
        private DateTime? _lastSend = null;

        private void TimerCallback(object? state)
        {
            // Skip if shutting down or disposed
            if (_shuttingDown || _disposed) return;
            
            // Fire and forget with proper error handling.
            // Honor send backoff here only: registry collection still runs every interval.
            _ = Task.Run(async () =>
            {
                try
                {
                    await SendMetrics(suppressLogging: false, honorBackoff: true).ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    TryLog(LogLevel.Error, ex, "Error in timer callback while sending metrics");
                }
            });
        }

        private async Task BeforeSendMetrics()
        {
            var measurements = await _metricsRegistryService.GetMeasurementValuesAsync().ConfigureAwait(false);
            foreach (var m in measurements)
                IncrementMeasurement(m.Key, null, m.Value, true);

            var counters = await _metricsRegistryService.GetCounterValuesAsync().ConfigureAwait(false);
            foreach (var m in counters)
                IncrementMetricCounter(m.Key, null, m.Value, true);

            var observations = await _metricsRegistryService.GetObservationValuesAsync().ConfigureAwait(false);
            foreach (var m in observations)
                StoreObservationInstance(m.Value.Item1, m.Key, null, m.Value.Item2, true);
        }

        private Task SendMetrics(bool suppressLogging) => SendMetrics(suppressLogging, honorBackoff: false);

        private async Task SendMetrics(bool suppressLogging, bool honorBackoff)
        {
            // Prevent concurrent send operations (timer and ApplicationStopping could overlap)
            if (!await _sendMetricsSemaphore.WaitAsync(0).ConfigureAwait(false))
            {
                if (!suppressLogging) TryLog(LogLevel.Debug, "SendMetrics already in progress, skipping");
                return;
            }

            var drainedStats = new List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)>();
            var drainedCounters = new List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)>();
            var drainedObservations = new List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)>();

            try
            {
                await BeforeSendMetrics().ConfigureAwait(false);

                if (honorBackoff && DateTime.UtcNow < _nextSendUtc)
                {
                    if (!suppressLogging)
                        TryLog(LogLevel.Debug, "Metrics send backoff active; retained registry observations for a later send");
                    return;
                }

                if (_stats.IsEmpty && _counters.IsEmpty && _observations.IsEmpty)
                {
                    if (!suppressLogging) TryLog(LogLevel.Trace, "Send metrics - nothing to send");
                    return;
                }

                await TransmitMetricsAsync(drainedStats, drainedCounters, drainedObservations, suppressLogging).ConfigureAwait(false);
                ResetTransientBackoff();
            }
            catch (RpcException ex) when (GrpcTransientError.IsTransient(ex, _shuttingDown))
            {
                HandleTransientSendFailure(ex, drainedStats, drainedCounters, drainedObservations, suppressLogging);
            }
            catch (Exception ex)
            {
                HandleSendFailure(ex, drainedStats, drainedCounters, drainedObservations, suppressLogging);
            }
            finally
            {
                _sendMetricsSemaphore.Release();
            }
        }

        private async Task TransmitMetricsAsync(
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedStats,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedCounters,
            List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> drainedObservations,
            bool suppressLogging)
        {
            if (!suppressLogging) TryLog(LogLevel.Trace, "Sending metrics");
            var dataPacket = new MetricStat
            {
                AppKey = _appKey,
                Environment = _environment,
                Time = Timestamp.FromDateTime(DateTime.UtcNow),
                InstanceName = appInstanceName
            };

            DrainMeasurements(dataPacket, drainedStats);
            DrainCounters(dataPacket, drainedCounters);
            DrainObservations(dataPacket, drainedObservations);

            var grpcMetadata = new Metadata { { "UA", userAgent } };
            var result = await _metricsClient.SendMetricsAsync(dataPacket, grpcMetadata, DateTime.UtcNow.AddSeconds(180)).ConfigureAwait(false);

            if (result.Count != dataPacket.Stats.Count && !suppressLogging)
                TryLog(LogLevel.Warning, "Metric count did not match. Possible data integrity issues");

            _lastSend = DateTime.UtcNow;
        }

        private void HandleTransientSendFailure(
            RpcException ex,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedStats,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedCounters,
            List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> drainedObservations,
            bool suppressLogging)
        {
            RecordLastError(ex.Message);
            RestoreDrainedMetrics(drainedStats, drainedCounters, drainedObservations);
            ApplyTransientBackoff(ex, suppressLogging, "Transient error sending metrics to toggly");
        }

        private void HandleSendFailure(
            Exception ex,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedStats,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedCounters,
            List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> drainedObservations,
            bool suppressLogging)
        {
            if (!suppressLogging) TryLog(LogLevel.Error, ex, "Error sending metrics to toggly");
            RecordLastError(ex.Message);
            RestoreDrainedMetrics(drainedStats, drainedCounters, drainedObservations);
        }

        private void RecordLastError(string message)
        {
            _lastError = message;
            _lastErrorTime = DateTime.UtcNow;
        }

        private void RestoreDrainedMetrics(
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedStats,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drainedCounters,
            List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> drainedObservations)
        {
            foreach (var (key, value) in drainedStats)
                _stats.AddOrUpdate(key, value, (_, existing) => existing + value);

            foreach (var (key, value) in drainedCounters)
                _counters.AddOrUpdate(key, value, (_, existing) => existing + value);

            var restored = 0;
            while (restored < drainedObservations.Count &&
                   TryEnqueueObservation(drainedObservations[restored]))
            {
                restored++;
            }

            if (restored < drainedObservations.Count)
            {
                TryLog(
                    LogLevel.Debug,
                    "Pending metrics observations cap ({Cap}) reached; dropping restored observation {MetricKey}",
                    MaxPendingObservations,
                    drainedObservations[restored].MetricKey);
            }
        }

        private void ApplyTransientBackoff(RpcException ex, bool suppressLogging, string message)
        {
            var (shouldLog, delay) = _transientBackoff.RecordFailure();
            if (!suppressLogging && shouldLog)
                TryLog(LogLevel.Warning, ex, message);

            // Keep the timer on DefaultSendInterval so registry snapshots keep accumulating.
            // Only the transmit step waits.
            if (!_shuttingDown && !_disposed)
                _nextSendUtc = DateTime.UtcNow.Add(delay);
        }

        private void ResetTransientBackoff()
        {
            _transientBackoff.Reset();
            _nextSendUtc = DateTime.MinValue;
        }

        private void DrainMeasurements(
            MetricStat dataPacket,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drained)
        {
            var statKeys = _stats.Keys
                .Select(t => (t.MetricKey, t.FeatureKey))
                .Distinct()
                .ToList();
            for (int i = 0; i < statKeys.Count; i++)
            {
                var stat = new MetricStatMessage
                {
                    Metric = statKeys[i].MetricKey
                };

                if (statKeys[i].FeatureKey != null) stat.Feature = statKeys[i].FeatureKey;

                // Collect all variants for this metric+feature combination
                var variantsToRemove = _stats.Keys
                    .Where(k => k.MetricKey == statKeys[i].MetricKey && k.FeatureKey == statKeys[i].FeatureKey)
                    .ToList();

                foreach (var key in variantsToRemove)
                {
                    if (_stats.TryRemove(key, out var value) && value > 0)
                    {
                        drained.Add((key, value));
                        stat.VariantValues[key.Variant] = value;
                    }
                }

                // Only add if we have variant values
                if (stat.VariantValues.Count > 0)
                {
                    dataPacket.Stats.Add(stat);
                }
            }
        }

        private void DrainCounters(
            MetricStat dataPacket,
            List<((string MetricKey, string? FeatureKey, string Variant) Key, double Value)> drained)
        {
            var counterKeys = _counters.Keys
                .Select(t => (t.MetricKey, t.FeatureKey))
                .Distinct()
                .ToList();
            for (int i = 0; i < counterKeys.Count; i++)
            {
                var counter = new MetricCounterMessage
                {
                    Metric = counterKeys[i].MetricKey
                };

                if (counterKeys[i].FeatureKey != null) counter.Feature = counterKeys[i].FeatureKey;

                // Collect all variants for this metric+feature combination
                var variantsToRemove = _counters.Keys
                    .Where(k => k.MetricKey == counterKeys[i].MetricKey && k.FeatureKey == counterKeys[i].FeatureKey)
                    .ToList();

                foreach (var key in variantsToRemove)
                {
                    if (_counters.TryRemove(key, out var value) && value > 0)
                    {
                        drained.Add((key, value));
                        counter.VariantValues[key.Variant] = value;
                    }
                }

                // Only add if we have variant values
                if (counter.VariantValues.Count > 0)
                {
                    dataPacket.Counters.Add(counter);
                }
            }
        }

        private void DrainObservations(
            MetricStat dataPacket,
            List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> drained)
        {
            // Group observations by metric+feature+time, then aggregate variants
            var observationGroups = new Dictionary<(DateTime, string, string?), MetricObservationMessage>();

            while (_observations.TryTake(out var observation))
            {
                // Item left the bag — keep the Interlocked counter aligned even when the sample
                // is later dropped as unencodable (so pending count can fall back toward zero / reset).
                Interlocked.Decrement(ref _pendingObservationCount);

                Google.Protobuf.WellKnownTypes.Timestamp observationTime;
                try
                {
                    observationTime = observation.Date.ToTimestamp();
                }
                catch (ArgumentException)
                {
                    // Drop observations that cannot be encoded (e.g. Unspecified DateTimeKind).
                    // Do not requeue them or they would permanently block SendMetrics after restore.
                    continue;
                }

                drained.Add(observation);
                var key = (observation.Date, observation.MetricKey, observation.FeatureKey);

                if (!observationGroups.TryGetValue(key, out var observationMessage))
                {
                    observationMessage = new MetricObservationMessage
                    {
                        Time = observationTime,
                        Metric = observation.MetricKey
                    };

                    if (observation.FeatureKey != null) observationMessage.Feature = observation.FeatureKey;
                    observationGroups[key] = observationMessage;
                }

                // Add to variant values map
                observationMessage.VariantValues[observation.Variant] = observation.Value;
            }

            dataPacket.Observations.AddRange(observationGroups.Values);
        }

        public MetricsDebugInfo GetDebugInfo()
        {
            return new MetricsDebugInfo
            {
                AppKey = AppKeySanitizer.Sanitize(_appKey),
                BaseUrl = _baseUrl,
                Environment = _environment,
                //Stats = _stats,
                UserAgent = userAgent,
                LastError = _lastError,
                LastErrorTime = _lastErrorTime,
                LastSend = _lastSend
            };
        }


        #region Measure

        /// <inheritdoc/>
        [Obsolete]
        public Task AddMetricAsync(string metricKey, int value)
        {
            return MeasureAsync(metricKey, value);
        }

        /// <inheritdoc/>
        [Obsolete]
        public Task AddMetricAsync<TContext>(string metricKey, TContext context, int value)
        {
            return MeasureAsync(metricKey, context, value);
        }

        private void IncrementMeasurement(string metricKey, string? featureKey, double value, bool enabled)
        {
            // Map boolean to variant name for backward compatibility
            var variant = enabled ? EnabledVariant : DisabledVariant;
            IncrementMeasurement(metricKey, featureKey, value, variant);
        }
        
        private void IncrementMeasurement(string metricKey, string? featureKey, double value, string variant)
        {
            if (string.IsNullOrEmpty(metricKey))
            {
                TryLog(LogLevel.Debug, "Skipping measurement without a metric key");
                return;
            }

            // Use AddOrUpdate with lambda for atomic increment - prevents race condition with SendMetrics
            _stats.AddOrUpdate(
                (metricKey, featureKey, variant),
                value, // Add: if key doesn't exist, set to value
                (key, existingValue) => existingValue + value); // Update: if key exists, add value
        }

        /// <inheritdoc/>
        private async Task<List<(string Feature, bool Treatment)>> SegmentMeasurementsAsync(string key, object? context)
        {
            var matches = new List<(string Feature, bool Treatment)>();
            if (!(_featureExperimentProvider is TogglyFeatureProvider provider)) return matches;
            var experiments = provider.SegmentExperiments;
            if (experiments.Length == 0) return matches;
            var identity = await SegmentExperiment.IdentityAsync(_targeting, context).ConfigureAwait(false);
            if (identity == null) return matches;
            foreach (var experiment in experiments)
                if (experiment.Includes(identity, key))
                    matches.Add((experiment.FeatureKey, experiment.Treatment(identity)));
            return matches;
        }

        /// <inheritdoc/>
        public async Task MeasureAsync(string metricKey, double value)
        {
            TryLog(LogLevel.Trace, "Record feature usage: {metricKey}", metricKey);
            IncrementMeasurement(metricKey, null, value, true);

            foreach (var match in await SegmentMeasurementsAsync(metricKey, null).ConfigureAwait(false))
                IncrementMeasurement(metricKey, match.Feature, value, match.Treatment);
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    IncrementMeasurement(metricKey, feature, value, await _featureManager.IsEnabledAsync(feature));
        }

        /// <inheritdoc/>
        public async Task MeasureAsync<TContext>(string metricKey, TContext context, double value)
        {
            TryLog(LogLevel.Trace, "Record feature usage: {metricKey}", metricKey);
            IncrementMeasurement(metricKey, null, value, true);

            foreach (var match in await SegmentMeasurementsAsync(metricKey, context).ConfigureAwait(false))
                IncrementMeasurement(metricKey, match.Feature, value, match.Treatment);
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    IncrementMeasurement(metricKey, feature, value, await _featureManager.IsEnabledAsync(feature, context));
        }

        #endregion


        #region Observe

        private void StoreObservationInstance(DateTime date, string metricKey, string? featureKey, double value, bool enabled)
        {
            // Map boolean to variant name for backward compatibility
            var variant = enabled ? EnabledVariant : DisabledVariant;
            StoreObservationInstance(date, metricKey, featureKey, value, variant);
        }
        
        private void StoreObservationInstance(DateTime date, string metricKey, string? featureKey, double value, string variant)
        {
            if (string.IsNullOrEmpty(metricKey))
            {
                TryLog(LogLevel.Debug, "Skipping observation without a metric key");
                return;
            }

            if (!TryEnqueueObservation((date, metricKey, featureKey, variant, value)))
            {
                TryLog(LogLevel.Debug, "Pending metrics observations cap ({Cap}) reached; dropping observation {MetricKey}", MaxPendingObservations, metricKey);
            }
        }

        /// <summary>
        /// Reserves a pending-observation slot with <see cref="Interlocked"/> and enqueues when under cap.
        /// </summary>
        private bool TryEnqueueObservation((DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value) observation)
        {
            var pending = Interlocked.Increment(ref _pendingObservationCount);
            if (pending > MaxPendingObservations)
            {
                Interlocked.Decrement(ref _pendingObservationCount);
                return false;
            }

            _observations.Add(observation);
            return true;
        }

        /// <summary>
        /// Enqueues every entry in <paramref name="observations"/> or none of them, so one
        /// logical sample is not split when the pending cap is reached mid-call.
        /// </summary>
        private bool TryEnqueueObservationGroup(List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)> observations)
        {
            if (observations.Count == 0)
                return true;

            while (true)
            {
                var current = Volatile.Read(ref _pendingObservationCount);
                var next = current + observations.Count;
                if (next > MaxPendingObservations)
                    return false;

                if (Interlocked.CompareExchange(ref _pendingObservationCount, next, current) == current)
                {
                    foreach (var observation in observations)
                        _observations.Add(observation);
                    return true;
                }
            }
        }

        /// <inheritdoc/>
        public async Task ObserveAsync(string metricKey, double value)
        {
            var date = DateTime.UtcNow;
            TryLog(LogLevel.Trace, "Record observed value: {metricKey}", metricKey);
            if (string.IsNullOrEmpty(metricKey))
            {
                TryLog(LogLevel.Debug, "Skipping observation without a metric key");
                return;
            }

            var batch = new List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)>
            {
                (date, metricKey, null, EnabledVariant, value)
            };

            foreach (var match in await SegmentMeasurementsAsync(metricKey, null).ConfigureAwait(false))
                batch.Add((date, metricKey, match.Feature, match.Treatment ? EnabledVariant : DisabledVariant, value));
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    batch.Add((date, metricKey, feature, (await _featureManager.IsEnabledAsync(feature).ConfigureAwait(false)) ? EnabledVariant : DisabledVariant, value));

            if (!TryEnqueueObservationGroup(batch))
                TryLog(LogLevel.Debug, "Pending metrics observations cap ({Cap}) reached; dropping observation {MetricKey}", MaxPendingObservations, metricKey);
        }

        /// <inheritdoc/>
        public async Task ObserveAsync<TContext>(string metricKey, TContext context, double value)
        {
            var date = DateTime.UtcNow;
            TryLog(LogLevel.Trace, "Record observed value: {metricKey}", metricKey);
            if (string.IsNullOrEmpty(metricKey))
            {
                TryLog(LogLevel.Debug, "Skipping observation without a metric key");
                return;
            }

            var batch = new List<(DateTime Date, string MetricKey, string? FeatureKey, string Variant, double Value)>
            {
                (date, metricKey, null, EnabledVariant, value)
            };

            foreach (var match in await SegmentMeasurementsAsync(metricKey, context).ConfigureAwait(false))
                batch.Add((date, metricKey, match.Feature, match.Treatment ? EnabledVariant : DisabledVariant, value));
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    batch.Add((date, metricKey, feature, (await _featureManager.IsEnabledAsync(feature, context).ConfigureAwait(false)) ? EnabledVariant : DisabledVariant, value));

            if (!TryEnqueueObservationGroup(batch))
                TryLog(LogLevel.Debug, "Pending metrics observations cap ({Cap}) reached; dropping observation {MetricKey}", MaxPendingObservations, metricKey);
        }

        #endregion


        #region Counters

        private void IncrementMetricCounter(string metricKey, string? featureKey, double value, bool enabled)
        {
            // Map boolean to variant name for backward compatibility
            var variant = enabled ? EnabledVariant : DisabledVariant;
            IncrementMetricCounter(metricKey, featureKey, value, variant);
        }
        
        private void IncrementMetricCounter(string metricKey, string? featureKey, double value, string variant)
        {
            if (string.IsNullOrEmpty(metricKey))
            {
                TryLog(LogLevel.Debug, "Skipping counter without a metric key");
                return;
            }

            // Use AddOrUpdate with lambda for atomic increment - prevents race condition with SendMetrics
            _counters.AddOrUpdate(
                (metricKey, featureKey, variant),
                value, // Add: if key doesn't exist, set to value
                (key, existingValue) => existingValue + value); // Update: if key exists, add value
        }

        /// <inheritdoc/>
        public async Task IncrementCounterAsync(string metricKey, double value)
        {
            TryLog(LogLevel.Trace, "Record feature usage: {metricKey}", metricKey);
            IncrementMetricCounter(metricKey, null, value, true);

            foreach (var match in await SegmentMeasurementsAsync(metricKey, null).ConfigureAwait(false))
                IncrementMetricCounter(metricKey, match.Feature, value, match.Treatment);
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    IncrementMetricCounter(metricKey, feature, value, await _featureManager.IsEnabledAsync(feature));
        }

        /// <inheritdoc/>
        public async Task IncrementCounterAsync<TContext>(string metricKey, TContext context, double value)
        {
            TryLog(LogLevel.Trace, "Record feature usage: {metricKey}", metricKey);
            IncrementMetricCounter(metricKey, null, value, true);

            foreach (var match in await SegmentMeasurementsAsync(metricKey, context).ConfigureAwait(false))
                IncrementMetricCounter(metricKey, match.Feature, value, match.Treatment);
            var features = _featureExperimentProvider.GetFeaturesForMetric(metricKey);
            if (features != null)
                foreach (var feature in features)
                    IncrementMetricCounter(metricKey, feature, value, await _featureManager.IsEnabledAsync(feature, context));
        }

        #endregion

        #region IDisposable

        /// <summary>
        /// Disposes the metrics service, stopping the timer and releasing resources
        /// </summary>
        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            _shuttingDown = true;

            // Stop the timer
            _timer.Change(Timeout.Infinite, Timeout.Infinite);
            _timer.Dispose();

            // Dispose the semaphore
            _sendMetricsSemaphore.Dispose();

            GC.SuppressFinalize(this);
        }

        #endregion
    }

    /// <summary>
    /// A class that holds debug information about the metrics client
    /// </summary>
    public class MetricsDebugInfo
    {
        /// <summary>
        /// The app key
        /// </summary>
        public string? AppKey { get; set; }

        /// <summary>
        /// The registered environment
        /// </summary>
        public string? Environment { get; set; }

        /// <summary>
        /// The base url of the toggly instance
        /// </summary>
        public string? BaseUrl { get; set; }

        /// <summary>
        /// Currently collected stats (multi-variant support)
        /// </summary>
        public ConcurrentDictionary<(string MetricKey, string? FeatureKey, string Variant), double>? Stats { get; set; }

        /// <summary>
        /// The user agent
        /// </summary>
        public string? UserAgent { get; set; }

        /// <summary>
        /// The last error encountered
        /// </summary>
        public string? LastError { get; set; }

        /// <summary>
        /// The time of the last error
        /// </summary>
        public DateTime? LastErrorTime { get; set; }

        /// <summary>
        /// The last time metrics were sent successfully
        /// </summary>
        public DateTime? LastSend { get; set; }
    }
}
