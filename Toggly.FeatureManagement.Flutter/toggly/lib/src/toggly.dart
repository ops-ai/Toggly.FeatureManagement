import 'dart:async';
import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:ecdsa/ecdsa.dart';
import 'package:elliptic/elliptic.dart';
import 'package:crypto/crypto.dart';

import 'package:feature_flags_toggly/feature_flags_toggly.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:uuid/uuid.dart';
import 'package:rxdart/rxdart.dart';

import 'entity_gate.dart' as entity_gate;
import 'feature_value_decode.dart';
import 'services/system_metrics_collector.dart';
import 'services/telemetry_reporter.dart';

enum _CachedFlagsVerification {
  verified,
  rejected,
  stale,
}

class _JwksUnavailableException implements Exception {
  const _JwksUnavailableException();
}

class _CachedFeatureFlags {
  _CachedFeatureFlags({
    required this.cache,
    required this.definitions,
    required this.flags,
  });

  final TogglyFeatureFlagsCache cache;
  final Map<String, dynamic> definitions;
  final Map<String, bool> flags;
}

/// Static class providing feature flags support.
///
/// Allows enabling and disabling of features easily. Can be used with or without Toggly.io.
class Toggly with WidgetsBindingObserver {
  static const _signatureVerificationFailed = 'Signature verification failed';
  static const _invalidJwksReceived = 'Invalid JWKs received from server';
  static const _keyNotTrusted = 'Key ID not in trusted whitelist';
  static const _jwksFetchFailed = 'Failed to fetch JWKs';
  static const _invalidVariantsSignature = 'Invalid variants signature';
  static const _missingJwkCoordinates =
      'Invalid JWK: missing x or y coordinates';

  static const Uuid _uuid = Uuid();
  static late String? _appKey;
  static String _environment = 'Production';
  static bool _useSignedDefinitions = false;
  static late String _identity;
  static String? _instanceId;
  static int _generation = 0;
  static const Object _unchangedInstance = Object();
  static List<String> _groups = [];
  static Map<String, String> _claims = {};
  static TogglyConfig _config = const TogglyConfig();
  static Map<String, bool> _flagDefaults = {};
  static final _http = HttpService.getInstance.http;
  static final _sync = SyncService.getInstance;
  static TelemetryReporter? _telemetry;
  static SystemMetricsCollector? _systemMetricsCollector;

  /// Optional persistence backend supplied via [TogglyConfig.cacheProvider].
  /// When null the SDK is memory-only.
  static TogglyCacheProvider? _cache;

  /// Ephemeral, process-scoped identity used when no explicit identity is
  /// provided. Not persisted — supply a stable identity for offline restart.
  static String? _deviceId;
  static BehaviorSubject<Map<String, bool>>? _featureFlagsSubject;
  static DateTime? _lastChecked;
  static DateTime? _lastSynced;
  static String? _definitionsRevision;
  // HTTP validators belong to their accepted body, never the shared WS revision.
  static String? _flagsRevision;
  static String? _variantsRevision;

  /// WS etag to pin via ?rev= on the next definitions/variants HTTP GETs.
  static String? _pendingHttpRevisionPin;
  static String? _lastError;
  // Add new static field for in-memory cache
  static Map<String, bool>? _inMemoryFlags;
  static Map<String, dynamic>? _inMemoryDefinitions;

  /// True until at least one successful HTTP definitions fetch sets [_lastSynced].
  static bool get _needsInitialHttpSync => _lastSynced == null;

  // Add new static field for in-memory JWKs cache
  static Map<String, dynamic>? _inMemoryJwks;

  /// Parsed `defs` map from the last successful variants response (feature key → payload).
  static Map<String, dynamic>? _inMemoryVariantDefs;

  static List<LocalGate> _localGates = [];
  static Map<String, String> _localGateIndex = {};
  static StreamController<void>? _localGatesChangedController;

  static final Toggly _instance = Toggly._internal();

  Toggly._internal() {
    // Register for lifecycle events only if binding is available
    try {
      WidgetsBinding.instance.addObserver(this);
    } catch (e) {
      // Binding not available (e.g., in tests), skip observer registration
      if (kDebugMode) {
        print(
            'Toggly: WidgetsBinding not available, skipping observer registration');
      }
    }
  }

  static Map<String, String?> debug() {
    return {
      'user': _identity,
      'appKey': _sanitizeAppKey(_appKey),
      'environment': _environment,
      'useSignedDefinitions': _useSignedDefinitions.toString(),
      'isAppInForeground': _checkAppVisibility().toString(),
      'refreshInterval': Toggly._config.featureFlagsRefreshInterval.toString(),
      'jwksCacheDuration': Toggly._config.jwksCacheDuration.toString(),
      'syncServiceRunning':
          Toggly._sync.refreshFeatureFlagsTimer != null ? 'Yes' : 'No',
      'lastChecked': _lastChecked?.toString(),
      'lastSynced': _lastSynced?.toString(),
      'definitionsRevision': _definitionsRevision,
      'lastError': _lastError,
      'enableVariants': Toggly._config.enableVariants.toString(),
    };
  }

  /// Masks app keys for debug surfaces (last 6 characters when long enough).
  static String _sanitizeAppKey(String? appKey) {
    if (appKey == null || appKey.isEmpty) {
      return '***';
    }
    return appKey.length > 6
        ? '***${appKey.substring(appKey.length - 6)}'
        : '***';
  }

  static Duration get _jwksCacheDuration {
    final configured = Toggly._config.jwksCacheDuration;
    const minDuration = Duration(minutes: 1);
    return configured < minDuration ? minDuration : configured;
  }

  static bool _checkAppVisibility() {
    try {
      final state = WidgetsBinding.instance.lifecycleState;
      // null lifecycleState means the app hasn't received any lifecycle
      // events yet (common in tests and on app startup) — treat as foreground
      return state == null || state == AppLifecycleState.resumed;
    } catch (e) {
      // Binding not available (e.g., in tests), assume app is in foreground
      return true;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!kIsWeb &&
        (state == AppLifecycleState.inactive ||
            state == AppLifecycleState.paused ||
            state == AppLifecycleState.detached)) {
      final reporter = _telemetry;
      if (reporter != null) unawaited(reporter.flushTelemetry(exit: true));
    }
    if (kDebugMode) {
      print(
          'Toggly: App state changed to ${_checkAppVisibility() ? "foreground" : "background"}');
    }

    // If app came to foreground, refresh flags if needed
    if (_checkAppVisibility()) {
      refresh();
    }
  }

  factory Toggly() => _instance;

  static void _reportError(
    String message, [
    Object? error,
    StackTrace? stackTrace,
  ]) {
    _lastError = message;
    try {
      Toggly._config.onError?.call(message, error, stackTrace);
    } catch (_) {
      // Consumer callbacks must not break SDK recovery or control flow.
    }
    if (kDebugMode) {
      print(error == null ? message : '$message: $error');
      if (stackTrace != null) {
        print('Stack trace: $stackTrace');
      }
    }
  }

  /// Stream of current feature flags. Widgets can subscribe to rebuild when
  /// refreshes, cache writes, or local gate changes affect evaluations.
  static Stream<Map<String, bool>> get featureFlagsStream {
    final subject = _featureFlagsSubject;
    if (subject == null) {
      return Stream<Map<String, bool>>.value(featureFlagsSnapshot);
    }

    return subject.stream;
  }

  /// Synchronous snapshot used by widgets before the first stream emission.
  static Map<String, bool> get featureFlagsSnapshot {
    final subject = _featureFlagsSubject;
    if (subject != null && subject.hasValue) {
      return Map<String, bool>.from(subject.value);
    }

    if (_inMemoryFlags != null) {
      return Map<String, bool>.from(_inMemoryFlags!);
    }

    return Map<String, bool>.from(Toggly._flagDefaults);
  }

  static bool _canReuseTelemetry(String? appKey, TogglyConfig config) =>
      _telemetry != null &&
      _telemetry!.isEnabled &&
      appKey != null &&
      appKey.isNotEmpty &&
      config.enableTelemetry &&
      _config.metricsBaseUrl == config.metricsBaseUrl &&
      _config.telemetryFlushIntervalMs == config.telemetryFlushIntervalMs &&
      _config.onTelemetryDiagnostic == config.onTelemetryDiagnostic &&
      _config.systemMetrics == config.systemMetrics;

  static void _configureLocalState(TogglyConfig config, String? identity) {
    final cacheProvider = config.cacheProvider;
    final maxCacheKeys = config.maxCacheKeys;
    if (cacheProvider != null && maxCacheKeys != null && maxCacheKeys > 0) {
      Toggly._cache = LruTogglyCacheProvider(
        cacheProvider,
        maxCacheKeys: maxCacheKeys,
      );
    } else {
      Toggly._cache = cacheProvider;
    }

    _localGatesChangedController?.close();
    _localGatesChangedController = StreamController<void>.broadcast();
    if (config.localGates != null) {
      setLocalGates(config.localGates!);
    } else {
      _localGates = [];
      _localGateIndex = {};
    }

    // An absent identity reuses the ephemeral in-memory device id. Stable
    // targeting and offline restart require an explicit identity.
    if (identity != null) {
      Toggly._identity = identity;
    } else {
      Toggly._identity = (Toggly._deviceId ??= _uuid.v4());
    }
  }

  /// Initialize Toggly either by providing [flagDefaults] (to allow usage
  /// without Toggly.io) or by providing your [appKey] and [environment] from
  /// your Toggly.io application.
  ///
  /// You can also set various configuration settings through [config], such as
  /// baseUri, connectTimeout or featureFlagsRefreshInterval
  static Future<TogglyInitResponse> init({
    String? appKey,
    String? environment,
    String? identity,
    String? instanceId,
    bool useSignedDefinitions = true,
    TogglyConfig config = const TogglyConfig(),
    Map<String, bool>? flagDefaults,
    List<String>? groups,
    Map<String, String>? claims,
  }) async {
    final generation = ++_generation;
    cancelTimers();
    _clearInMemoryEvaluationState();
    // Reattach after dispose, and cover static API use where Toggly() was
    // never constructed by the host application.
    try {
      WidgetsBinding.instance.removeObserver(_instance);
      WidgetsBinding.instance.addObserver(_instance);
    } catch (_) {
      // A binding may not exist in a pure Dart host.
    }
    final reuseTelemetry = _canReuseTelemetry(appKey, config);
    if (!reuseTelemetry) {
      _stopSystemMetrics();
      _telemetry?.dispose(flush: false);
      _telemetry = null;
    }
    _inMemoryJwks = null;
    Toggly._flagDefaults = Map<String, bool>.from(flagDefaults ?? {});
    Toggly._useSignedDefinitions = useSignedDefinitions;

    // Create new subject if needed
    _featureFlagsSubject?.close();
    _featureFlagsSubject =
        BehaviorSubject<Map<String, bool>>.seeded(Toggly._flagDefaults);

    Toggly._appKey = appKey;
    Toggly._environment = environment ?? 'Production';
    Toggly._config = config;
    _configureLocalState(config, identity);
    _instanceId = _normalizedToken(instanceId);
    if (reuseTelemetry) {
      _telemetry!.setContext(
          appKey: appKey,
          environment: _environment,
          instanceId: _instanceId,
          identity: _identity);
    } else {
      _telemetry = TelemetryReporter(
        appKey: appKey,
        identity: _identity,
        instanceId: _instanceId,
        environment: environment ?? 'Production',
        enableTelemetry: config.enableTelemetry,
        metricsBaseUrl: config.metricsBaseUrl,
        telemetryFlushIntervalMs: config.telemetryFlushIntervalMs,
        onDiagnostic: config.onTelemetryDiagnostic,
      );
      _startSystemMetrics(config);
    }
    Toggly._groups = _copyGroups(groups);
    Toggly._claims = claims != null ? Map<String, String>.from(claims) : {};
    await checkAndClearFeatureFlagsCache();
    if (generation != _generation) {
      return TogglyInitResponse(status: TogglyLoadFeatureFlagsResponse.cached);
    }
    await _loadCachedDefinitionsRevision();
    if (generation != _generation) {
      return TogglyInitResponse(status: TogglyLoadFeatureFlagsResponse.cached);
    }
    if (kDebugMode) {
      print('Toggly.init');
    }

    Toggly.startTimers();

    final result = await Toggly.refresh();
    if (generation != _generation) return result;

    // Start WebSocket for live updates after a successful first refresh
    if (Toggly._config.enableLiveUpdates && Toggly._appKey != null) {
      Toggly._startWebSocket();
    }

    return result;
  }

  /// Refreshes the feature flag values.
  ///
  /// In case there is no API key provided, only the flag defaults shall be
  /// used.
  ///
  /// Otherwise fetch feature flags values from the Toggly Client API. If
  /// that fails it loads feature flags from cache and defaults to the
  /// previously provided [flagDefaults] during [init]
  static Future<TogglyInitResponse> refresh() async {
    final generation = _generation;
    final appInForeground = _checkAppVisibility();

    if (kDebugMode) {
      print('Toggly.refresh - App in foreground: $appInForeground');
    }

    // Skip refresh if app is not in foreground
    if (!appInForeground) {
      if (kDebugMode) {
        print('Skipping refresh as app is not in foreground');
      }
      return TogglyInitResponse(
        status: TogglyLoadFeatureFlagsResponse.cached,
      );
    }

    // In case there is no API key provided, only the flag defaults shall be used
    if (Toggly._appKey == null) {
      Toggly._featureFlagsSubject?.add(Toggly._flagDefaults);

      return TogglyInitResponse(
        status: TogglyLoadFeatureFlagsResponse.defaults,
      );
    }

    // Try to fetch flags from the API
    if (Toggly._appKey != null && _definitionsRevision == null) {
      await _loadCachedDefinitionsRevision();
    }

    if (generation != _generation) {
      return TogglyInitResponse(status: TogglyLoadFeatureFlagsResponse.cached);
    }
    final status = await Toggly.fetchFeatureFlags();
    if (generation != _generation) return TogglyInitResponse(status: status);

    if (Toggly._config.enableVariants && Toggly._appKey != null) {
      await Toggly.fetchEvaluatedVariants();
    }

    if (generation != _generation) return TogglyInitResponse(status: status);
    // Consume pin only after both definitions and variants GETs have run.
    _pendingHttpRevisionPin = null;

    return TogglyInitResponse(
      status: status,
    );
  }

  static String? _normalizedToken(String? value) =>
      value == null || value.trim().isEmpty ? null : value.trim();

  /// Copies group names. A cast list can contain a null slot; reading that
  /// slot as [String] throws, so the slot is skipped and a real name beside
  /// it is kept. Identity is [String], so a numeric user id cannot be passed.
  static List<String> _copyGroups(List<String>? groups) {
    if (groups == null) {
      return <String>[];
    }
    final copy = <String>[];
    for (var index = 0; index < groups.length; index++) {
      Object? group;
      try {
        group = groups[index];
      } on TypeError {
        continue;
      }
      if (group is String) {
        copy.add(group);
      }
    }
    return copy;
  }

  /// Sets an unique identifier to the current session. Useful in case of custom
  /// feature rollouts.
  ///
  /// When the identity changes, in-memory evaluation state is cleared and
  /// [refresh] runs for the new context. Persisted flags, variants, and
  /// revisions for other users are kept so switching back does not require a
  /// full re-fetch. The feature-flag stream may briefly emit [flagDefaults]
  /// until [refresh] completes.
  static Future<TogglyInitResponse> setIdentity(String? identity,
      {String? instanceId}) async {
    final next = identity ?? (Toggly._deviceId ??= _uuid.v4());
    final token = _normalizedToken(instanceId);
    if (next == _identity && token == _instanceId) {
      return TogglyInitResponse(status: TogglyLoadFeatureFlagsResponse.cached);
    }
    _identity = next;
    _instanceId = token;
    return _contextChanged();
  }

  /// Atomically replaces/clears a host-minted capability for the current user.
  static Future<TogglyInitResponse> setInstanceId(String? instanceId) =>
      setContext(instanceId: instanceId);

  /// Omitted fields preserve existing targeting. A changed identity clears
  /// the previous capability unless a replacement is supplied in this call.
  static Future<TogglyInitResponse> setContext({
    String? identity,
    List<String>? groups,
    Map<String, String>? claims,
    Object? instanceId = _unchangedInstance,
  }) async {
    if (instanceId != null &&
        !identical(instanceId, _unchangedInstance) &&
        instanceId is! String) {
      throw ArgumentError.value(
          instanceId, 'instanceId', 'Must be a string or null');
    }
    var changed = false;
    if (identity != null && identity != _identity) {
      _identity = identity;
      _instanceId = null;
      changed = true;
    }
    if (!identical(instanceId, _unchangedInstance)) {
      final token = _normalizedToken(instanceId as String?);
      changed = changed || token != _instanceId;
      _instanceId = token;
    }
    if (groups != null) {
      _groups = _copyGroups(groups);
      changed = true;
    }
    if (claims != null) {
      _claims = Map.from(claims);
      changed = true;
    }
    if (changed) return _contextChanged();
    return TogglyInitResponse(status: TogglyLoadFeatureFlagsResponse.cached);
  }

  static Future<TogglyInitResponse> _contextChanged() {
    _generation++;
    _telemetry?.setContext(identity: _identity, instanceId: _instanceId);
    _clearInMemoryEvaluationState();
    return refresh();
  }

  /// Drops in-memory evaluation state for the current context without deleting
  /// persisted flags, variants, or revisions (supports multi-user switch-back).
  static void _clearInMemoryEvaluationState() {
    _flagsRevision = null;
    _variantsRevision = null;
    _inMemoryFlags = null;
    _inMemoryDefinitions = null;
    _inMemoryVariantDefs = null;
    _definitionsRevision = null;
    _pendingHttpRevisionPin = null;
    _sync.updateCachedRevision(null);
    _lastSynced = null;
    _lastChecked = null;
    _featureFlagsSubject?.add(Map<String, bool>.from(Toggly._flagDefaults));
  }

  static String get _contextCacheKey {
    if (_instanceId != null) {
      return 'i:${jsonEncode([_appKey, _environment, _instanceId])}';
    }
    final parts = <String>['u:${Toggly._identity}'];
    if (Toggly._groups.isNotEmpty) {
      final sorted = List<String>.from(Toggly._groups)..sort();
      parts.add('g:${sorted.join(',')}');
    }
    if (Toggly._claims.isNotEmpty) {
      final entries = Toggly._claims.entries.toList()
        ..sort((a, b) => a.key.compareTo(b.key));
      parts.add('c:${entries.map((e) => '${e.key}=${e.value}').join('&')}');
    }
    return parts.join('|');
  }

  static Map<String, dynamic> _buildEvaluationQueryParameters(
      {required bool variants}) {
    if (_instanceId != null) return {'i': _instanceId};
    final params = <String, dynamic>{};
    if (variants) {
      params['userId'] = Toggly._identity;
    } else {
      params['u'] = Toggly._identity;
    }
    if (Toggly._groups.isNotEmpty) {
      params['g'] = List<String>.from(Toggly._groups);
    }
    for (final entry in Toggly._claims.entries) {
      params['claim.${entry.key}'] = entry.value;
    }
    return params;
  }

  static String _definitionsUrl(String route, Map<String, dynamic> parameters) {
    final base = Uri.parse(_config.baseURI);
    final inherited = Map<String, dynamic>.from(base.queryParametersAll);
    inherited.addAll(parameters);
    if (_instanceId != null) {
      inherited.removeWhere((key, _) =>
          key == 'u' ||
          key == 'userId' ||
          key == 'g' ||
          key.startsWith('claim.'));
    }
    parameters
      ..clear()
      ..addAll(inherited);
    return base
        .replace(
            path:
                '${base.path.replaceFirst(RegExp(r'/+$'), '')}/$route/${_appKey!}/$_environment',
            query: '')
        .toString()
        .replaceFirst(RegExp(r'\?$'), '');
  }

  /// Returns a [Future] with the cached feature flags values.
  static Future<Map<String, bool>> get cachedFeatureFlags async {
    final generation = _generation;
    try {
      final inMemoryFlags = _inMemoryFlags;
      if (inMemoryFlags != null) return inMemoryFlags;

      final cached = await _readCachedFeatureFlags(generation);
      if (cached == null) return _defaultFlags();

      final verification = await _verifyCachedFeatureFlags(cached, generation);
      if (generation != _generation ||
          verification == _CachedFlagsVerification.rejected ||
          verification == _CachedFlagsVerification.stale) {
        return _defaultFlags();
      }

      return _publishCachedFeatureFlags(
        cached,
        verifiedForConditionalFetch:
            verification == _CachedFlagsVerification.verified,
      );
    } catch (e, stackTrace) {
      if (generation != _generation) return _defaultFlags();
      _reportError('Error fetching cached feature flags', e, stackTrace);
      await _clearCachedFeatureFlagsIfCurrent(generation);
    }

    return _defaultFlags();
  }

  static Map<String, bool> _defaultFlags() =>
      Map<String, bool>.from(Toggly._flagDefaults);

  static Future<_CachedFeatureFlags?> _readCachedFeatureFlags(
      int generation) async {
    final cache = await Toggly._cache?.readFlags(Toggly._contextCacheKey);
    if (generation != _generation || cache == null) return null;

    if (cache.identity != Toggly._contextCacheKey) {
      await _clearCachedFeatureFlagsIfCurrent(generation);
      _reportError(
        'Cached feature flags identity mismatch',
        Exception('Cached identity does not match current identity'),
        StackTrace.current,
      );
      return null;
    }

    final raw = jsonDecode(cache.flags);
    if (raw is! Map) throw const FormatException('Invalid cached flags body');
    final definitions = entity_gate.parseEvaluatedDefinitions(raw);
    return _CachedFeatureFlags(
      cache: cache,
      definitions: definitions,
      flags: entity_gate.toBooleanDefinitions(definitions),
    );
  }

  static Future<_CachedFlagsVerification> _verifyCachedFeatureFlags(
    _CachedFeatureFlags cached,
    int generation,
  ) async {
    if (!Toggly._useSignedDefinitions) {
      return _CachedFlagsVerification.verified;
    }

    final cache = cached.cache;
    if (cache.timestamp == null ||
        cache.signature == null ||
        cache.keyId == null) {
      await _clearCachedFeatureFlagsIfCurrent(generation);
      _reportError(
        'Cached feature flags missing signature metadata',
        Exception(
            'Timestamp, signature and keyId are required for signed definitions'),
        StackTrace.current,
      );
      return _CachedFlagsVerification.rejected;
    }

    final bool isValid;
    try {
      isValid = await _verifySignature(
        cache.flags,
        cache.signature!,
        cache.timestamp!,
        true,
        cache.keyId!,
      );
    } on _JwksUnavailableException {
      // Signed data cannot be trusted without a verifier. Retain it so a
      // usable persisted or fetched JWK can validate it on a later attempt.
      return _CachedFlagsVerification.rejected;
    } catch (error, stackTrace) {
      await _clearCachedFeatureFlagsIfCurrent(generation);
      _reportError(_signatureVerificationFailed, error, stackTrace);
      return _CachedFlagsVerification.rejected;
    }

    if (generation != _generation) return _CachedFlagsVerification.stale;
    if (isValid) return _CachedFlagsVerification.verified;

    await _clearCachedFeatureFlagsIfCurrent(generation);
    _reportError(
      _signatureVerificationFailed,
      Exception('Invalid signature'),
      StackTrace.current,
    );
    return _CachedFlagsVerification.rejected;
  }

  static Future<void> _clearCachedFeatureFlagsIfCurrent(int generation) async {
    if (generation != _generation) return;

    try {
      await clearFeatureFlagsCache();
    } catch (error, stackTrace) {
      _reportError('Error clearing cached feature flags', error, stackTrace);
    }
  }

  static Map<String, bool> _publishCachedFeatureFlags(
    _CachedFeatureFlags cached, {
    required bool verifiedForConditionalFetch,
  }) {
    final cache = cached.cache;
    _flagsRevision = verifiedForConditionalFetch
        ? _matchingBodyRevision(
            cache.revision,
            cache.appKey,
            cache.environment,
            cache.signed,
          )
        : null;
    _inMemoryDefinitions = cached.definitions;
    _inMemoryFlags = cached.flags;
    _featureFlagsSubject?.add(Map<String, bool>.from(cached.flags));
    return cached.flags;
  }

  /// Stores the provided [featureFlags] into cache.
  static void cacheFeatureFlags({
    required String featureFlags,
    int? timestamp,
    String? signature,
    String? keyId,
    String? revision,
  }) async {
    _flagsRevision = _normalizeRevision(revision);
    // Update in-memory cache first
    final parsed =
        entity_gate.parseEvaluatedDefinitions(jsonDecode(featureFlags));
    _inMemoryDefinitions = parsed;
    _inMemoryFlags = entity_gate.toBooleanDefinitions(parsed);
    _featureFlagsSubject?.add(Map<String, bool>.from(_inMemoryFlags!));

    if (Toggly._useSignedDefinitions) {
      if (timestamp == null || signature == null || keyId == null) {
        throw Exception(
            'Timestamp, signature and keyId are required for signed definitions');
      }
    }

    // Mirror through to the persistence backend, when configured.
    await Toggly._cache?.writeFlags(TogglyFeatureFlagsCache(
      identity: Toggly._contextCacheKey,
      flags: featureFlags,
      revision: _flagsRevision,
      appKey: _appKey,
      environment: _environment,
      signed: _useSignedDefinitions,
      timestamp: timestamp,
      signature: signature,
      keyId: keyId,
    ));
  }

  /// Clears the feature flags cache for the current evaluation context.
  ///
  /// Drops in-memory state and deletes persisted flags and variants for
  /// [_contextCacheKey]. By default also deletes the persisted definitions
  /// revision (ETag) used for `If-None-Match` and WebSocket `?rev=` sync.
  /// Pass [deletePersistedRevision: false] only when you need to invalidate
  /// flags/variants without discarding the conditional-fetch etag (uncommon).
  static Future clearFeatureFlagsCache(
      {bool deletePersistedRevision = true}) async {
    final cache = _cache;
    final key = _contextCacheKey;
    final revisionCache = _revisionCache;
    final app = _appKey;
    final environment = _environment;
    _clearInMemoryEvaluationState();
    await cache?.deleteFlags(key);
    await cache?.deleteVariants(key);
    if (deletePersistedRevision && app != null) {
      await revisionCache?.deleteDefinitionsRevision(app, environment, key);
    }
  }

  static Future checkAndClearFeatureFlagsCache() async {
    final generation = _generation;
    final provider = Toggly._cache;
    if (provider == null) {
      return;
    }

    final flagsCache = await provider.readFlags(Toggly._contextCacheKey);
    if (generation != _generation) return;
    if (flagsCache == null) {
      return;
    }

    if (Toggly._contextCacheKey != flagsCache.identity) {
      await clearFeatureFlagsCache();
      return;
    }

    final variantsCache = await provider.readVariants(Toggly._contextCacheKey);
    if (generation != _generation) return;
    if (variantsCache != null &&
        Toggly._contextCacheKey != variantsCache.identity) {
      await clearVariantCache();
    }
  }

  /// Returns the feature flags default values provided during [init]
  static Map<String, bool> get featureFlagDefaults {
    return Toggly._flagDefaults;
  }

  /// Retrieves feature flags values from the Toggly.io Client API.
  static Future<TogglyLoadFeatureFlagsResponse> fetchFeatureFlags() async {
    final generation = _generation;
    try {
      // Prepare headers
      final headers = <String, dynamic>{};
      // Keep pin until refresh() finishes both flags + variants fetches.
      final pin = _pendingHttpRevisionPin;
      if (_inMemoryFlags == null) await cachedFeatureFlags;
      if (generation != _generation) {
        return TogglyLoadFeatureFlagsResponse.cached;
      }
      final revision = pin != null ? null : _flagsRevision;
      if (revision != null) {
        headers['If-None-Match'] = revision;
      }

      final queryParameters =
          Toggly._buildEvaluationQueryParameters(variants: false);
      if (pin != null && pin.isNotEmpty) {
        queryParameters['rev'] = pin;
      }

      final response = await _http.get(
        _definitionsUrl('evaluated-signed', queryParameters),
        queryParameters: queryParameters,
        options: Options(
          headers: headers,
          // Keep the exact response body so signature verification can use the
          // raw `defs` JSON bytes the server signed (never re-serialize).
          responseType: Toggly._useSignedDefinitions
              ? ResponseType.plain
              : ResponseType.json,
        ),
      );
      if (generation != _generation) {
        return TogglyLoadFeatureFlagsResponse.cached;
      }

      if (kDebugMode) {
        print('Raw response: ${response.data}');
      }

      Map<String, dynamic> mixed;
      Map<String, bool> flags;

      if (Toggly._useSignedDefinitions) {
        final parsed = _parseSignedDefinitionsResponse(response.data);
        final signedResponse = parsed.envelope;
        final signedDefsJson = parsed.signedDefsJson;
        mixed = entity_gate.parseEvaluatedDefinitions(signedResponse['defs'] ??
            signedResponse['data'] ??
            <String, dynamic>{});
        flags = entity_gate.toBooleanDefinitions(mixed);
        String signature = signedResponse['signature'];
        int timestamp = signedResponse['timestamp'];
        String keyId = signedResponse['kid'];

        // Anti-rollback: reject definitions strictly OLDER than what we have
        // cached (a genuine downgrade attempt). An EQUAL timestamp is the same
        // signed definitions re-served — e.g. a 200 served without an
        // If-None-Match match, or a cold start before the revision/ETag is
        // known — and MUST be accepted. Treating equal timestamps as a
        // rollback (and clearing the cache) destructively resets every flag
        // back to flagDefaults. On a genuine rollback, keep the newer cached
        // flags and re-emit them instead of wiping to defaults.
        final existing =
            await Toggly._cache?.readFlags(Toggly._contextCacheKey);
        if (generation != _generation) {
          return TogglyLoadFeatureFlagsResponse.cached;
        }
        if (existing != null &&
            existing.timestamp != null &&
            timestamp < existing.timestamp!) {
          if (kDebugMode) {
            print(
              'Toggly.fetchFeatureFlags — rejected rollback: incoming timestamp '
              '($timestamp) is older than cached (${existing.timestamp}); '
              'keeping cached flags',
            );
          }
          final cached = await cachedFeatureFlags;
          if (generation != _generation) {
            return TogglyLoadFeatureFlagsResponse.cached;
          }
          Toggly._featureFlagsSubject?.add(cached);
          return TogglyLoadFeatureFlagsResponse.cached;
        }

        try {
          final flagsPayload = signedResponse['defs'] ?? signedResponse['data'];
          // Prefer the exact server-signed defs JSON; fall back to encode only
          // when interceptors/tests supply an already-decoded Map.
          final defsForSignature = signedDefsJson ?? jsonEncode(flagsPayload);
          final isValid = await _verifySignature(
              defsForSignature, signature, timestamp, false, keyId);
          if (generation != _generation) {
            return TogglyLoadFeatureFlagsResponse.cached;
          }

          if (!isValid) {
            throw Exception('Invalid signature');
          }
          if (kDebugMode) {
            print('Signature verification successful');
          }
          _lastChecked = DateTime.now();
          _lastSynced = DateTime.now();
          Toggly.cacheFeatureFlags(
              featureFlags: defsForSignature,
              timestamp: timestamp,
              signature: signature,
              keyId: keyId,
              revision: _extractDefinitionsRevision(response));
        } catch (e, stack) {
          if (generation != _generation) {
            return TogglyLoadFeatureFlagsResponse.cached;
          }
          _reportError(_signatureVerificationFailed, e, stack);
          if (generation != _generation) {
            return TogglyLoadFeatureFlagsResponse.cached;
          }
          await clearFeatureFlagsCache();
          if (generation != _generation) {
            return TogglyLoadFeatureFlagsResponse.cached;
          }
          throw Exception(_signatureVerificationFailed);
        }

        _applyDefinitionsRevision(response);
      } else {
        _lastChecked = DateTime.now();
        _lastSynced = DateTime.now();
        final payload = Map<String, dynamic>.from(response.data);
        mixed =
            entity_gate.parseEvaluatedDefinitions(payload['defs'] ?? payload);
        flags = entity_gate.toBooleanDefinitions(mixed);
        Toggly.cacheFeatureFlags(
            featureFlags: jsonEncode(payload['defs'] ?? payload),
            revision: _extractDefinitionsRevision(response));

        _applyDefinitionsRevision(response);
      }

      // Cache flags on successful response
      Toggly._inMemoryDefinitions = mixed;
      Toggly._inMemoryFlags = flags;
      Toggly._featureFlagsSubject?.add(flags);

      if (kDebugMode) {
        print('Toggly.fetchFeatureFlags - ${jsonEncode(flags)}');
      }

      return TogglyLoadFeatureFlagsResponse.fetched;
    } catch (e, stackTrace) {
      if (generation != _generation) {
        return TogglyLoadFeatureFlagsResponse.cached;
      }
      if (e is DioException && e.response?.statusCode == 304) {
        _lastChecked = DateTime.now();
        // Not modified, use cached version
        var cached = await cachedFeatureFlags;
        if (generation != _generation) {
          return TogglyLoadFeatureFlagsResponse.cached;
        }
        Toggly._featureFlagsSubject?.add(cached);
        return TogglyLoadFeatureFlagsResponse.cached;
      } else if (e is DioException && e.response?.statusCode == 403) {
        _reportError('Error fetching feature flags', e, stackTrace);
        if (generation != _generation) {
          return TogglyLoadFeatureFlagsResponse.cached;
        }
        // Clear cached data on 403 responses
        await clearFeatureFlagsCache();
        if (generation != _generation) {
          return TogglyLoadFeatureFlagsResponse.cached;
        }
        _inMemoryJwks = null;
        await Toggly._cache?.deleteJwks();
        if (generation != _generation) {
          return TogglyLoadFeatureFlagsResponse.cached;
        }

        return TogglyLoadFeatureFlagsResponse.error;
      }

      if (e.toString().contains(_signatureVerificationFailed)) {
        return TogglyLoadFeatureFlagsResponse.error;
      }

      _reportError('Error fetching feature flags', e, stackTrace);
      if (generation != _generation) {
        return TogglyLoadFeatureFlagsResponse.cached;
      }
      final cached = await cachedFeatureFlags;
      if (generation != _generation) {
        return TogglyLoadFeatureFlagsResponse.cached;
      }
      Toggly._featureFlagsSubject?.add(cached);
      return cached.isEmpty
          ? TogglyLoadFeatureFlagsResponse.defaults
          : TogglyLoadFeatureFlagsResponse.cached;
    }
  }

  /// Fetches signed variant assignments from the Client API.
  static Future<void> fetchEvaluatedVariants() async {
    final generation = _generation;
    if (!Toggly._config.enableVariants || Toggly._appKey == null) {
      return;
    }
    if (!_checkAppVisibility()) {
      return;
    }
    try {
      final headers = <String, dynamic>{};
      // Share the same ?rev= pin as fetchFeatureFlags; refresh() clears it after.
      final pin = _pendingHttpRevisionPin;
      if (_inMemoryVariantDefs == null) await cachedVariantDefinitions();
      if (generation != _generation) return;
      final revision = pin != null ? null : _variantsRevision;
      if (revision != null) {
        headers['If-None-Match'] = revision;
      }

      final queryParameters =
          Toggly._buildEvaluationQueryParameters(variants: true);
      if (pin != null && pin.isNotEmpty) {
        queryParameters['rev'] = pin;
      }

      final response = await _http.get(
        _definitionsUrl('evaluated-variants-signed', queryParameters),
        queryParameters: queryParameters,
        options: Options(
          headers: headers,
          responseType: ResponseType.plain,
        ),
      );
      if (generation != _generation) return;

      if (kDebugMode) {
        print('Toggly variants raw response: ${response.data}');
      }

      final parsed = _parseSignedDefinitionsResponse(response.data);
      final signedResponse = parsed.envelope;
      final defsPayload = signedResponse['defs'] ??
          signedResponse['data'] ??
          <String, dynamic>{};
      final defs = defsPayload is Map
          ? Map<String, dynamic>.from(defsPayload)
          : <String, dynamic>{};

      final signature = signedResponse['signature'] as String?;
      final timestamp = signedResponse['timestamp'] as int?;
      final keyId = signedResponse['kid'] as String?;
      if (signature == null || timestamp == null || keyId == null) {
        throw Exception('Variants response missing signature metadata');
      }

      // Anti-rollback: only reject variants strictly OLDER than cached. Equal
      // timestamps are the same signed variants re-served and must be accepted.
      // On a genuine rollback keep the newer cached variants instead of
      // discarding them.
      final existingVariants = await Toggly._cache?.readVariants(
        Toggly._contextCacheKey,
      );
      if (generation != _generation) return;
      if (existingVariants != null &&
          existingVariants.timestamp != null &&
          timestamp < existingVariants.timestamp!) {
        if (kDebugMode) {
          print('Toggly.fetchEvaluatedVariants — rejected rollback '
              '($timestamp < ${existingVariants.timestamp}); keeping cached');
        }
        final previous = await _readVerifiedVariantDefsFromCache();
        if (generation != _generation) return;
        _inMemoryVariantDefs = previous;
        return;
      }

      final payloadForSign = parsed.signedDefsJson ??
          jsonEncode(defsPayload is Map ? defsPayload : defs);
      if (Toggly._useSignedDefinitions) {
        final isValid = await _verifySignature(
          payloadForSign,
          signature,
          timestamp,
          false,
          keyId,
        );
        if (generation != _generation) return;
        if (!isValid) {
          throw Exception(_invalidVariantsSignature);
        }
        if (kDebugMode) {
          print('Toggly variants signature verification successful');
        }
      }

      _lastChecked = DateTime.now();
      _lastSynced = DateTime.now();
      await _persistVariantsCache(
        variantsJson: payloadForSign,
        timestamp: timestamp,
        signature: signature,
        keyId: keyId,
        revision: _extractDefinitionsRevision(response),
      );
      if (generation != _generation) return;

      _applyDefinitionsRevision(response);

      if (kDebugMode) {
        print('Toggly.fetchEvaluatedVariants — ${jsonEncode(defs)}');
      }
    } on DioException catch (e) {
      if (generation != _generation) return;
      if (e.response?.statusCode == 304) {
        _lastChecked = DateTime.now();
        final cached =
            _inMemoryVariantDefs ?? await _readVerifiedVariantDefsFromCache();
        if (generation != _generation) return;
        _inMemoryVariantDefs = cached;
      } else if (e.response?.statusCode == 403) {
        await clearVariantCache();
        if (generation != _generation) return;
        _inMemoryJwks = null;
        await Toggly._cache?.deleteJwks();
        if (generation != _generation) return;
      } else {
        if (kDebugMode) {
          print('Toggly.fetchEvaluatedVariants error: $e');
        }
      }
    } catch (e, stack) {
      if (generation != _generation) return;
      if (kDebugMode) {
        print('Toggly.fetchEvaluatedVariants error: $e');
        print('Stack trace: $stack');
      }
      _lastError = 'Variants fetch failed';
    }
  }

  static Future<void> _persistVariantsCache({
    required String variantsJson,
    required int timestamp,
    required String signature,
    required String keyId,
    String? revision,
  }) async {
    _variantsRevision = _normalizeRevision(revision);
    _inMemoryVariantDefs = Map<String, dynamic>.from(jsonDecode(variantsJson));

    await Toggly._cache?.writeVariants(TogglyVariantsCache(
      identity: Toggly._contextCacheKey,
      variants: variantsJson,
      revision: _variantsRevision,
      appKey: _appKey,
      environment: _environment,
      signed: _useSignedDefinitions,
      timestamp: timestamp,
      signature: signature,
      keyId: keyId,
    ));
  }

  /// Drops variant cache from memory and secure storage for the current identity.
  static Future<void> clearVariantCache() async {
    _variantsRevision = null;
    _inMemoryVariantDefs = null;

    await Toggly._cache?.deleteVariants(Toggly._contextCacheKey);
  }

  static Future<bool> _validateCachedVariantSignature(
      TogglyVariantsCache cache, int generation) async {
    if (cache.timestamp == null ||
        cache.signature == null ||
        cache.keyId == null) {
      throw Exception('Variants cache missing signature metadata');
    }
    final isValid = await _verifySignature(
      cache.variants,
      cache.signature!,
      cache.timestamp!,
      true,
      cache.keyId!,
    );
    if (generation != _generation) return false;
    if (!isValid) {
      _lastError = _invalidVariantsSignature;
      throw Exception(_invalidVariantsSignature);
    }
    return true;
  }

  static Future<Map<String, dynamic>?>
      _readVerifiedVariantDefsFromCache() async {
    final generation = _generation;
    try {
      final vc = await Toggly._cache?.readVariants(Toggly._contextCacheKey);
      if (generation != _generation) return {};
      if (vc == null) {
        return {};
      }
      if (vc.identity != Toggly._contextCacheKey) {
        return {};
      }

      if (_useSignedDefinitions &&
          !await _validateCachedVariantSignature(vc, generation)) {
        return {};
      }

      final defs = Map<String, dynamic>.from(jsonDecode(vc.variants));
      _variantsRevision = _matchingBodyRevision(
          vc.revision, vc.appKey, vc.environment, vc.signed);
      return defs;
    } on _JwksUnavailableException {
      // Match signed flag-cache policy: keep unverifiable variants so a later
      // usable JWK can validate them instead of wiping offline assignments.
      // Null distinguishes this retryable state from a verified empty cache.
      return null;
    } catch (e, stackTrace) {
      if (generation != _generation) return {};
      _reportError('Error loading cached variant definitions', e, stackTrace);
      if (generation != _generation) {
        return {};
      }
      await clearVariantCache();
      if (generation != _generation) return {};
      return {};
    }
  }

  /// Variant definitions map (feature key → server payload), from memory or verified cache.
  static Future<Map<String, dynamic>> cachedVariantDefinitions() async {
    final generation = _generation;
    if (!Toggly._config.enableVariants) {
      return {};
    }
    try {
      if (_inMemoryVariantDefs != null) {
        return _inMemoryVariantDefs!;
      }
      if (!_checkAppVisibility()) {
        return {};
      }
      final defs = await _readVerifiedVariantDefsFromCache();
      if (generation != _generation || defs == null) return {};
      _inMemoryVariantDefs = defs;
      return defs;
    } catch (e, stackTrace) {
      if (generation != _generation) return {};
      _reportError('Error loading cached variant definitions', e, stackTrace);
      return {};
    }
  }

  static VariantResult _variantResultFromDef(dynamic raw) {
    if (raw is! Map) {
      return const VariantResult(
        enabled: false,
        name: null,
        configurationValue: null,
      );
    }
    final variant = raw['variant'];
    final valueType = raw['valueType'];
    return VariantResult(
      enabled: raw['enabled'] == true,
      name: variant is String ? variant : null,
      configurationValue: raw['configurationValue'],
      valueType: valueType is String ? valueType : null,
    );
  }

  /// Returns variant assignment for [featureKey].
  static Future<VariantResult> getVariant(String featureKey,
      {bool recordCheck = true}) async {
    if (!Toggly._config.enableVariants) {
      return const VariantResult(
        enabled: false,
        name: null,
        configurationValue: null,
      );
    }
    final generation = _generation;
    final telemetry = _telemetry;
    final attribution = telemetry?.captureContext();
    final gates = _localGates;
    final gateIndex = _localGateIndex;
    final defs = await cachedVariantDefinitions();
    if (generation != _generation) {
      return const VariantResult(
          enabled: false, name: null, configurationValue: null);
    }
    final raw = defs[featureKey];
    if (raw == null) {
      if (recordCheck && attribution != null) {
        telemetry?.recordCapturedCheck(attribution, featureKey, 'disabled');
      }
      return const VariantResult(
        enabled: false,
        name: null,
        configurationValue: null,
      );
    }
    final result = _variantResultFromDef(raw);
    if (!applyLocalGate(
      result.enabled,
      featureKey,
      gates,
      gateIndex,
    )) {
      if (recordCheck && attribution != null) {
        telemetry?.recordCapturedCheck(attribution, featureKey, 'disabled');
      }
      return const VariantResult(
        enabled: false,
        name: null,
        configurationValue: null,
      );
    }
    if (recordCheck && attribution != null) {
      telemetry?.recordCapturedCheck(attribution, featureKey,
          result.enabled ? (result.name ?? 'enabled') : 'disabled');
    }
    return result;
  }

  /// Register device-local gates (read-time AND on worker booleans).
  static void setLocalGates(List<LocalGate> gates) {
    _localGates = List<LocalGate>.from(gates);
    _localGateIndex = buildFlagGateIndex(_localGates);
  }

  /// Notify listeners that local gate state changed (no network fetch).
  static void notifyLocalGatesChanged() {
    _localGatesChangedController?.add(null);
    _featureFlagsSubject?.add(featureFlagsSnapshot);
  }

  /// Stream that fires when [notifyLocalGatesChanged] is called.
  static Stream<void> get onLocalGatesChanged =>
      _localGatesChangedController?.stream ?? const Stream.empty();

  /// Returns [VariantResult.configurationValue] for [featureKey], or null if none.
  ///
  /// When [fromJson] is provided, soft-decodes the payload; returns null when
  /// missing, not a [Map], or [fromJson] throws.
  static Future<T?> getVariantValue<T>(
    String featureKey, [
    T Function(Map<String, dynamic>)? fromJson,
  ]) async {
    final r = await getVariant(featureKey);
    final value = r.configurationValue;
    if (value == null) return null;
    if (fromJson == null) return value as T?;
    if (value is! Map) return null;
    try {
      return fromJson(Map<String, dynamic>.from(value));
    } catch (_) {
      return null;
    }
  }

  /// Resolves `(raw value, declared valueType)` for the typed getters, or null
  /// when the feature is disabled, gated without a value, or valueless.
  ///
  /// - `enableVariants: true`: the assigned variant's `configurationValue`
  ///   (as [getVariant]); a variant-less flag falls back to its envelope `value`.
  /// - Otherwise: the evaluated boolean rail's `{enabled, valueType, value}`
  ///   envelope. No variants required.
  static Future<({dynamic raw, String? valueType})?> _resolveFlagValue(
      String featureKey) async {
    if (Toggly._config.enableVariants) {
      final r = await getVariant(featureKey);
      if (!r.enabled) return null;
      if (r.name != null || r.configurationValue != null) {
        return (raw: r.configurationValue, valueType: r.valueType);
      }
      final def = _inMemoryVariantDefs?[featureKey];
      final value = def is Map ? def['value'] : null;
      return value == null ? null : (raw: value, valueType: r.valueType);
    }
    if (!await isFeatureOn(featureKey)) return null;
    final envelope = _inMemoryDefinitions?[featureKey];
    if (envelope is! EvaluatedEnvelope || envelope.value == null) return null;
    return (raw: envelope.value, valueType: envelope.valueType);
  }

  /// Returns the flag's value decoded as a [String], soft-nulling when the
  /// feature is disabled, the declared `valueType` disagrees, or the value is
  /// not a string.
  ///
  /// Reads the evaluated envelope `value` without `enableVariants`; with it,
  /// reads the assigned variant's `configurationValue`.
  static Future<String?> getStringValue(String featureKey) async {
    final r = await _resolveFlagValue(featureKey);
    if (r == null) return null;
    return decodeStringValue(r.raw, r.valueType);
  }

  /// Returns the flag's value decoded as a [num], soft-nulling when the
  /// feature is disabled, the declared `valueType` disagrees, or the value
  /// cannot be parsed as a number. See [getStringValue] for rail resolution.
  static Future<num?> getNumberValue(String featureKey) async {
    final r = await _resolveFlagValue(featureKey);
    if (r == null) return null;
    return decodeNumberValue(r.raw, r.valueType);
  }

  /// Returns the flag's value as JSON, soft-nulling when the feature is
  /// disabled or the declared `valueType` disagrees. When [fromJson] is
  /// provided, soft-decodes a map payload through it; returns null when the
  /// payload is not a map or [fromJson] throws. See [getStringValue] for rail
  /// resolution.
  static Future<T?> getJsonValue<T>(
    String featureKey, [
    T Function(Map<String, dynamic>)? fromJson,
  ]) async {
    final r = await _resolveFlagValue(featureKey);
    if (r == null) return null;
    return decodeJsonValue<T>(r.raw, r.valueType, fromJson);
  }

  /// Returns the flag's value decoded as a [DateTime] (ISO-8601 wire string),
  /// soft-nulling when the feature is disabled, the declared `valueType`
  /// disagrees, or the value cannot be parsed. See [getStringValue] for rail
  /// resolution.
  static Future<DateTime?> getDateTimeValue(String featureKey) async {
    final r = await _resolveFlagValue(featureKey);
    if (r == null) return null;
    return decodeDateTimeValue(r.raw, r.valueType);
  }

  /// Records explicit use of a feature without evaluating it.
  static void recordUsage(String featureKey, [String variant = 'enabled']) =>
      _telemetry?.recordUsage(featureKey, variant);

  /// Runs [action] inside a usage scope (used count, duration, errors).
  static Future<T> use<T>(
    String featureKey,
    Future<T> Function(void Function() fail) action, [
    String variant = 'enabled',
  ]) =>
      _telemetry?.use(featureKey, action, variant) ?? action(() {});

  /// Records an explicit feature view without evaluating it.
  static void recordView(String featureKey, [String variant = 'enabled']) =>
      _telemetry?.recordView(featureKey, variant);

  /// Adds a nonnegative integer application metric delta.
  static void incrementCounter(String metricKey, [int value = 1]) =>
      _telemetry?.incrementCounter(metricKey, value);

  /// Sets the latest nonnegative finite application gauge value.
  static void setGauge(String metricKey, num value) =>
      _telemetry?.setGauge(metricKey, value);

  /// Waits for buffered telemetry requests to finish or be dropped.
  static Future<void> flushTelemetry() =>
      _telemetry?.flushTelemetry() ?? Future<void>.value();

  /// Fetches and caches JWKs from the server
  static Future<Map<String, dynamic>?> _fetchAndCacheJwks({
    bool ignoreExpiration = true,
  }) async {
    try {
      // Check in-memory cache first
      if (_inMemoryJwks != null) {
        final keys = List<Map<String, dynamic>>.from(_inMemoryJwks!['keys']);
        if (_validateJwks(keys)) {
          if (ignoreExpiration ||
              _inMemoryJwks!['_expiresAt'] == null ||
              _inMemoryJwks!['_expiresAt'] >=
                  DateTime.now().millisecondsSinceEpoch) {
            if (kDebugMode) {
              print('Using in-memory JWKs');
            }
            return _inMemoryJwks;
          }
        }
      }

      // Try to get cached JWKs from the persistence backend.
      var cachedJwks = await Toggly._cache?.readJwks();
      if (cachedJwks != null) {
        if (kDebugMode) {
          print('Using cached JWKs from storage');
        }
        final jwksData = jsonDecode(cachedJwks);

        // Validate cached keys
        final keys = List<Map<String, dynamic>>.from(jwksData['keys']);
        if (!_validateJwks(keys)) {
          if (kDebugMode) {
            print('Cached JWKs validation failed, fetching new ones');
          }
          _reportError(
            'Invalid cached JWKs',
            Exception('Invalid cached JWKs'),
            StackTrace.current,
          );
        } else if (ignoreExpiration ||
            jwksData['_expiresAt'] == null ||
            jwksData['_expiresAt'] >= DateTime.now().millisecondsSinceEpoch) {
          _inMemoryJwks = jwksData; // Cache in memory
          return jwksData;
        }
      }

      // Fetch JWKs from server
      final jwksResponse = await _http.get(
        '${Toggly._config.baseURI}/.well-known/jwks',
        queryParameters: {},
      );

      final jwksData = Map<String, dynamic>.from(jwksResponse.data);
      final keys = List<Map<String, dynamic>>.from(jwksData['keys']);

      // Validate fetched keys
      if (!_validateJwks(keys)) {
        _reportError(
          _invalidJwksReceived,
          Exception(_invalidJwksReceived),
          StackTrace.current,
        );
        throw Exception(_invalidJwksReceived);
      }

      jwksData['_expiresAt'] =
          DateTime.now().add(_jwksCacheDuration).millisecondsSinceEpoch;

      // Cache in memory
      _inMemoryJwks = jwksData;

      // Cache through the persistence backend, when configured.
      await Toggly._cache?.writeJwks(jsonEncode(jwksData));

      if (kDebugMode) {
        print('Fetched and cached new JWKs');
      }

      return jwksData;
    } catch (e, stackTrace) {
      _reportError('Error fetching JWKs', e, stackTrace);
      return null;
    }
  }

  /// Validates JWKs by computing and checking their key IDs
  static bool _validateJwks(List<Map<String, dynamic>> keys) {
    try {
      for (var key in keys) {
        if (key['x'] == null || key['y'] == null) {
          if (kDebugMode) {
            print(_missingJwkCoordinates);
          }
          _lastError = _missingJwkCoordinates;
          return false;
        }

        // Pad base64url strings and decode
        String padBase64(String value) {
          var output = value.replaceAll('-', '+').replaceAll('_', '/');
          switch (output.length % 4) {
            case 0:
              break;
            case 2:
              output += '==';
              break;
            case 3:
              output += '=';
              break;
            default:
              throw Exception('Illegal base64url string');
          }
          return output;
        }

        // Decode X and Y coordinates
        final xBytes = base64Url.decode(padBase64(key['x']));
        final yBytes = base64Url.decode(padBase64(key['y']));

        // Concatenate X and Y bytes
        final List<int> kidInput = [...xBytes, ...yBytes];

        // Compute SHA1 hash
        final hash = sha1.convert(kidInput);

        // Convert to uppercase hex string and append ES256
        final computedKid =
            '${hash.bytes.map((b) => b.toRadixString(16).padLeft(2, '0').toUpperCase()).join()}ES256';

        // Verify key ID matches computed value
        if (key['kid'] != computedKid) {
          if (kDebugMode) {
            print(
                'Invalid key ID in JWK. Expected: $computedKid, Got: ${key['kid']}');
          }
          _lastError = 'Invalid key ID in JWK';
          return false;
        }
      }
      return true;
    } catch (e) {
      if (kDebugMode) {
        print('Error validating JWKs: $e');
      }
      _lastError = 'Error validating JWKs';
      return false;
    }
  }

  /// Parses a signed definitions HTTP body into an envelope map plus the exact
  /// raw `defs`/`data` JSON substring the server signed.
  ///
  /// When [responseData] is already a decoded [Map] (unit-test interceptors),
  /// [signedDefsJson] is null and callers must fall back to `jsonEncode`.
  static _SignedDefinitionsParseResult _parseSignedDefinitionsResponse(
    dynamic responseData,
  ) {
    if (responseData is String) {
      final envelope = Map<String, dynamic>.from(jsonDecode(responseData));
      final signedDefsJson = _extractRawJsonProperty(responseData, 'defs') ??
          _extractRawJsonProperty(responseData, 'data');
      return _SignedDefinitionsParseResult(
        envelope: envelope,
        signedDefsJson: signedDefsJson,
      );
    }
    if (responseData is Map) {
      return _SignedDefinitionsParseResult(
        envelope: Map<String, dynamic>.from(responseData),
        signedDefsJson: null,
      );
    }
    throw Exception('Unexpected signed definitions response type');
  }

  /// Returns the exact JSON text of a **top-level** [property] from [json],
  /// matching System.Text.Json `GetRawText()` / Go's raw `Defs` bytes.
  ///
  /// Nested keys (e.g. `data.defs`) are ignored so unsigned outer fields
  /// cannot be swapped in after verifying nested signed bytes.
  static String? _extractRawJsonProperty(String json, String property) {
    var index = 0;
    var depth = 0;
    var inString = false;
    var escape = false;

    while (index < json.length) {
      final character = json[index];
      if (inString) {
        if (escape) {
          escape = false;
        } else if (character == '\\') {
          escape = true;
        } else if (character == '"') {
          inString = false;
        }
        index++;
        continue;
      }

      if (character == '"') {
        if (depth == 1) {
          final keyEnd = _findJsonStringEnd(json, index);
          if (keyEnd == null) {
            return null;
          }
          final propertyName = json.substring(index + 1, keyEnd);
          var valueStart = keyEnd + 1;
          while (valueStart < json.length &&
              _isJsonWhitespace(json.codeUnitAt(valueStart))) {
            valueStart++;
          }
          if (propertyName == property &&
              valueStart < json.length &&
              json[valueStart] == ':') {
            valueStart++;
            while (valueStart < json.length &&
                _isJsonWhitespace(json.codeUnitAt(valueStart))) {
              valueStart++;
            }
            return _extractJsonValue(json, valueStart);
          }
          index = keyEnd + 1;
          continue;
        }
        inString = true;
        index++;
        continue;
      }

      if (character == '{' || character == '[') {
        depth++;
      } else if (character == '}' || character == ']') {
        depth--;
      }
      index++;
    }

    return null;
  }

  static int? _findJsonStringEnd(String text, int startQuote) {
    var escape = false;
    for (var i = startQuote + 1; i < text.length; i++) {
      final c = text[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (c == '\\') {
        escape = true;
        continue;
      }
      if (c == '"') {
        return i;
      }
    }
    return null;
  }

  static String? _extractJsonValue(String text, int start) {
    if (start >= text.length) {
      return null;
    }

    final first = text[start];
    if (first == '{' || first == '[') {
      return _extractJsonContainer(text, start);
    }

    if (first == '"') {
      final end = _findJsonStringEnd(text, start);
      return end == null ? null : text.substring(start, end + 1);
    }

    var j = start;
    while (j < text.length) {
      final ch = text[j];
      if (ch == ',' ||
          ch == '}' ||
          ch == ']' ||
          _isJsonWhitespace(ch.codeUnitAt(0))) {
        break;
      }
      j++;
    }
    return text.substring(start, j);
  }

  static String? _extractJsonContainer(String text, int start) {
    var depth = 0;
    for (var j = start; j < text.length; j++) {
      final c = text[j];
      if (c == '"') {
        final stringEnd = _findJsonStringEnd(text, j);
        if (stringEnd == null) {
          return null;
        }
        j = stringEnd;
        continue;
      }
      if (c == '{' || c == '[') {
        depth++;
      } else if (c == '}' || c == ']') {
        depth--;
        if (depth == 0) {
          return text.substring(start, j + 1);
        }
      }
    }
    return null;
  }

  static bool _isJsonWhitespace(int codeUnit) =>
      codeUnit == 0x20 || // space
      codeUnit == 0x09 || // tab
      codeUnit == 0x0A || // LF
      codeUnit == 0x0D; // CR

  /// Verifies the signature of feature flags data
  static Future<bool> _verifySignature(String flags, String signature,
      int timestamp, bool allowOfflineValidation, String keyId) async {
    if (signature.isEmpty || keyId.isEmpty) {
      _reportError(
        _signatureVerificationFailed,
        Exception('Empty signature or key ID'),
        StackTrace.current,
      );
      throw Exception('Empty signature or key ID');
    }

    // Check if keyId is in whitelist if one is provided
    if (Toggly._config.trustedKeyIds != null &&
        !Toggly._config.trustedKeyIds!.contains(keyId)) {
      _reportError(
        _keyNotTrusted,
        Exception(_keyNotTrusted),
        StackTrace.current,
      );
      throw Exception(_keyNotTrusted);
    }

    // Get JWKs
    final jwksData =
        await _fetchAndCacheJwks(ignoreExpiration: allowOfflineValidation);
    if (jwksData == null) {
      _reportError(
        _jwksFetchFailed,
        Exception(_jwksFetchFailed),
        StackTrace.current,
      );
      throw const _JwksUnavailableException();
    }

    final jwksList = List<Map<String, dynamic>>.from(jwksData['keys']);

    // Find matching key
    final matchingKeys = jwksList.where((jwk) => jwk['kid'] == keyId);
    if (matchingKeys.isEmpty) {
      _reportError(
        'No matching key found for ID: $keyId',
        Exception('No matching key found for ID: $keyId'),
        StackTrace.current,
      );
      throw Exception('No matching key found for ID: $keyId');
    }
    final jwk = matchingKeys.first;

    // Create data string to verify. Match Toggly.Definitions / Web Crypto
    // subtle.sign(ECDSA, SHA-256): pre-hash once, then the ES256 algorithm
    // hashes again — so verifiers must SHA-256 twice (see Go verify.go and
    // .NET ComputeSignedDefinitionsPayloadHash).
    final dataToVerify = '$flags|$timestamp';
    final firstDigest = sha256.convert(utf8.encode(dataToVerify)).bytes;
    final messageHash = sha256.convert(firstDigest).bytes;

    try {
      if (jwk['x'] == null || jwk['y'] == null) {
        _reportError(
          _missingJwkCoordinates,
          Exception(_missingJwkCoordinates),
          StackTrace.current,
        );
        throw Exception(_missingJwkCoordinates);
      }

      if (kDebugMode) {
        print('Data to verify: $dataToVerify');
        print('Timestamp: $timestamp');
        print('Signature (base64): $signature');
      }
      if (kDebugMode) {
        print(
            'Message hash (hex): ${messageHash.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join()}');
      }

      // Create EC public key from JWK components
      final ec = getP256();

      // Pad base64url strings and decode
      String padBase64(String value) {
        var output = value.replaceAll('-', '+').replaceAll('_', '/');
        switch (output.length % 4) {
          case 0:
            break;
          case 2:
            output += '==';
            break;
          case 3:
            output += '=';
            break;
          default:
            throw Exception('Illegal base64url string');
        }
        return output;
      }

      final publicKey = PublicKey(
          ec,
          BigInt.parse(
              base64Url
                  .decode(padBase64(jwk['x']))
                  .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
                  .join(),
              radix: 16),
          BigInt.parse(
              base64Url
                  .decode(padBase64(jwk['y']))
                  .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
                  .join(),
              radix: 16));

      // Decode signature from base64
      final sigBytes = base64.decode(signature);

      if (kDebugMode) {
        print('Signature bytes length: ${sigBytes.length}');
        print(
            'R bytes: ${sigBytes.sublist(0, 32).map((byte) => byte.toRadixString(16).padLeft(2, '0')).join()}');
        print(
            'S bytes: ${sigBytes.sublist(32).map((byte) => byte.toRadixString(16).padLeft(2, '0')).join()}');
      }

      // ES256 signature is 64 bytes: first 32 bytes are R, last 32 bytes are S
      final r = BigInt.parse(
          sigBytes
              .sublist(0, 32)
              .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
              .join(),
          radix: 16);
      final s = BigInt.parse(
          sigBytes
              .sublist(32)
              .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
              .join(),
          radix: 16);

      if (kDebugMode) {
        print('R: $r');
        print('S: $s');
      }

      // Verify signature
      final sig = Signature.fromRS(r, s);
      final isValid = verify(publicKey, messageHash, sig);

      return isValid;
    } catch (e, stack) {
      _reportError(_signatureVerificationFailed, e, stack);
      throw Exception(_signatureVerificationFailed);
    }
  }

  static Future<bool> evaluateFeatureGate(
    List<String> gate, {
    FeatureRequirement requirement = FeatureRequirement.all,
    bool negate = false,
    Object? context,
    String? kind,
  }) async {
    final generation = _generation;
    final flags = await cachedFeatureFlags;
    if (generation != _generation) return false;
    return _evaluateFeatureGate(flags,
        gate: gate,
        requirement: requirement,
        negate: negate,
        context: context,
        kind: kind);
  }

  static Future<bool> isFeatureOn(
    String key, {
    Object? context,
    String? kind,
  }) {
    return evaluateFeatureGate([key], context: context, kind: kind);
  }

  static void registerContext(String kind, EntityContextMapper mapper) {
    entity_gate.registerContext(kind, mapper);
  }

  /// Synchronously evaluates a gate against a known flag map.
  static bool evaluateFeatureGateSync(
    List<String> gate, {
    required Map<String, bool> flags,
    FeatureRequirement requirement = FeatureRequirement.all,
    bool negate = false,
    Object? context,
    String? kind,
  }) {
    return _evaluateFeatureGate(
      flags,
      gate: gate,
      requirement: requirement,
      negate: negate,
      context: context,
      kind: kind,
    );
  }

  static bool _evaluateFeatureGate(
    Map<String, bool> flags, {
    required List<String> gate,
    FeatureRequirement requirement = FeatureRequirement.all,
    bool negate = false,
    Object? context,
    String? kind,
  }) {
    final mixed = _inMemoryDefinitions ??
        {for (final entry in flags.entries) entry.key: entry.value};
    final telemetry = _telemetry;
    final attribution = telemetry?.captureContext();
    final variants = <String, VariantResult>{};
    for (final key in gate) {
      try {
        variants[key] = _variantResultFromDef(_inMemoryVariantDefs?[key]);
      } catch (_) {}
    }
    final localGates = _localGates;
    final localIndex = _localGateIndex;
    final entity = entity_gate.normalizeEntityContext(context, kind);
    return entity_gate.evaluateStoredFeatureKeys(
      mixed,
      gate,
      requirement == FeatureRequirement.all,
      negate,
      (key) {
        final remote = entity_gate.resolveEvaluatedDefinition(
          mixed[key],
          context: entity,
        );
        final enabled = applyLocalGate(remote, key, localGates, localIndex);
        if (telemetry != null && attribution != null && telemetry.isEnabled) {
          try {
            telemetry.recordCapturedCheck(
              attribution,
              key,
              _capturedVariantName(enabled, variants[key]),
            );
          } catch (_) {
            // Optional reporting must never change the evaluated boolean.
          }
        }
        return enabled;
      },
    );
  }

  static String _capturedVariantName(bool enabled, VariantResult? assignment) {
    if (!enabled) {
      return 'disabled';
    }
    if (assignment?.enabled != true) {
      return 'enabled';
    }
    return assignment?.name ?? 'enabled';
  }

  static void _startSystemMetrics(TogglyConfig config) {
    _stopSystemMetrics();
    final reporter = _telemetry;
    if (!config.systemMetrics || reporter == null || !reporter.isEnabled) {
      return;
    }
    final collector = SystemMetricsCollector(
      observe: (metric, value) => reporter.setGauge(metric, value),
    );
    reporter.onBatchAccepted = collector.onFlushed;
    collector.start();
    _systemMetricsCollector = collector;
  }

  static void _stopSystemMetrics() {
    _systemMetricsCollector?.stop();
    _systemMetricsCollector = null;
    _telemetry?.onBatchAccepted = null;
  }

  /// Cancels registered timers and closes the feature flags stream.
  static void dispose() {
    _generation++;
    _instanceId = null;
    _stopSystemMetrics();
    _telemetry?.dispose();
    _telemetry = null;
    cancelTimers();
    _flagsRevision = null;
    _variantsRevision = null;
    _inMemoryFlags = null;
    _inMemoryDefinitions = null;
    _inMemoryVariantDefs = null;
    _definitionsRevision = null;
    _pendingHttpRevisionPin = null;
    _sync.updateCachedRevision(null);
    _lastSynced = null;
    _lastChecked = null;
    _lastError = null;
    _inMemoryJwks = null; // Clear JWKs cache
    entity_gate.clearRegisteredContexts();
    _featureFlagsSubject?.close();
    _featureFlagsSubject = null;
    _localGatesChangedController?.close();
    _localGatesChangedController = null;

    // Remove lifecycle observer only if binding is available
    try {
      WidgetsBinding.instance.removeObserver(_instance);
    } catch (e) {
      // Binding not available (e.g., in tests), skip observer removal
      if (kDebugMode) {
        print(
            'Toggly: WidgetsBinding not available, skipping observer removal');
      }
    }
  }

  /// Starts a [Timer] to periodically retrieve the feature flags values from
  /// the Toggly.io Client API.
  ///
  /// It only registers the timer if an [appKey] is provided during the [init]
  /// call.
  static void startTimers() {
    cancelTimers();

    // Automatic refresh only runs if there is an API key provided
    if (Toggly._appKey != null) {
      Toggly._sync.refreshFeatureFlagsTimer = Timer.periodic(
        Duration(milliseconds: Toggly._config.featureFlagsRefreshInterval),
        (timer) async {
          if (kDebugMode) {
            print(
                'Toggly.syncFeatureFlags - every ${Toggly._config.featureFlagsRefreshInterval / 1000}s');
          }

          // When WebSocket is connected or reconnecting, skip polling — live
          // updates are handled by the WebSocket. Polling resumes once the
          // connection drops and reconnect is not in progress.
          // Exception: never skip while we still need an initial HTTP sync;
          // WS connectivity is not a substitute for a successful fetch.
          if ((Toggly._sync.wsConnected || Toggly._sync.wsReconnecting) &&
              !Toggly._needsInitialHttpSync) {
            if (kDebugMode) {
              print(
                'Toggly: Skipping poll refresh — WebSocket active or reconnecting',
              );
            }
            return;
          }

          // Only refresh if app is in foreground
          if (_checkAppVisibility()) {
            await Toggly.refresh();
          } else if (kDebugMode) {
            print('Skipping refresh as app is not in foreground');
          }
        },
      );
    }
  }

  /// Starts the WebSocket connection for live feature flag updates.
  static void _startWebSocket() {
    Toggly._sync.onSyncMessage =
        ({required bool unchanged, String? etag}) async {
      final previousRevision = _definitionsRevision;

      if (shouldFetchOnSync(
        unchanged: unchanged,
        messageEtag: etag,
        cachedRevision: previousRevision,
        hasSuccessfulSync: !Toggly._needsInitialHttpSync,
      )) {
        // Do not cache WS etag before HTTP confirms — avoids If-None-Match 304.
        Toggly._sync.requestRefresh(pinnedRevision: etag);
        return;
      } else if (kDebugMode) {
        print('Toggly: WebSocket sync unchanged — skipping fetch');
      }

      if (etag != null) {
        await _cacheDefinitionsRevision(etag);
      }
    };

    Toggly._sync.onRefreshRequested =
        ({required bool forceJwksRefresh, String? pinnedRevision}) async {
      if (forceJwksRefresh) {
        _flagsRevision = null;
        _variantsRevision = null;
        _definitionsRevision = null;
        Toggly._sync.updateCachedRevision(null);
        await _deleteCachedDefinitionsRevision();
        _inMemoryJwks = null;
        await Toggly._cache?.deleteJwks();
      }

      // Clear cached revision so If-None-Match is not sent; pin via ?rev=.
      if (pinnedRevision != null) {
        _definitionsRevision = null;
        Toggly._sync.updateCachedRevision(null);
        Toggly._pendingHttpRevisionPin = pinnedRevision;
      }

      if (kDebugMode) {
        print('Toggly: WebSocket triggered refresh');
      }
      await Toggly.refresh();
    };

    Toggly._sync.onDefinitionsRevisionUpdated = (etag) {
      unawaited(_cacheDefinitionsRevision(etag));
    };

    Toggly._sync.onConnected = () {
      if (Toggly._needsInitialHttpSync) {
        if (kDebugMode) {
          print(
            'Toggly: WebSocket connected — forcing initial definitions fetch',
          );
        }
        Toggly._sync.requestRefresh();
      }
    };

    Toggly._sync.startWebSocket(
      baseURI: Toggly._config.baseURI,
      appKey: Toggly._appKey!,
      cachedRevision: _definitionsRevision,
    );
  }

  static TogglyRevisionCacheProvider? get _revisionCache {
    final cache = Toggly._cache;
    return cache is TogglyRevisionCacheProvider ? cache : null;
  }

  static String? _normalizeRevision(String? revision) {
    final normalized = revision?.replaceAll(RegExp(r'^"+|"+$'), '');
    return normalized == null || normalized.isEmpty ? null : normalized;
  }

  static String? _matchingBodyRevision(
      String? revision, String? appKey, String? environment, bool? signed) {
    if (appKey != _appKey ||
        environment != _environment ||
        signed != _useSignedDefinitions) {
      return null;
    }
    return _normalizeRevision(revision);
  }

  static Future<void> _loadCachedDefinitionsRevision() async {
    final generation = _generation;
    final appKey = Toggly._appKey;
    if (appKey == null) {
      return;
    }

    final revision = await _revisionCache?.readDefinitionsRevision(
      appKey,
      Toggly._environment,
      Toggly._contextCacheKey,
    );
    if (generation != _generation) return;
    if (revision != null && revision.isNotEmpty) {
      _definitionsRevision = revision;
    }
  }

  static Future<void> _cacheDefinitionsRevision(String revision) async {
    final normalized = revision.replaceAll(RegExp(r'^"+|"+$'), '');
    if (normalized.isEmpty) {
      return;
    }

    _definitionsRevision = normalized;
    Toggly._sync.updateCachedRevision(normalized);

    final appKey = Toggly._appKey;
    if (appKey == null) {
      return;
    }

    await _revisionCache?.writeDefinitionsRevision(
      appKey,
      Toggly._environment,
      Toggly._contextCacheKey,
      normalized,
    );
  }

  static Future<void> _deleteCachedDefinitionsRevision() async {
    final appKey = Toggly._appKey;
    if (appKey == null) {
      return;
    }

    await _revisionCache?.deleteDefinitionsRevision(
      appKey,
      Toggly._environment,
      Toggly._contextCacheKey,
    );
  }

  static void _applyDefinitionsRevision(Response<dynamic> response) {
    final revision = _extractDefinitionsRevision(response);
    if (revision != null) {
      unawaited(_cacheDefinitionsRevision(revision));
    }
  }

  static String? _extractDefinitionsRevision(Response<dynamic> response) {
    final custom = response.headers.value(definitionsRevisionHeader) ??
        response.headers.value(definitionsRevisionHeader.toLowerCase());
    if (custom != null && custom.isNotEmpty) {
      return custom;
    }

    final etag = response.headers.value('etag');
    if (etag != null && etag.isNotEmpty) {
      return etag;
    }

    return null;
  }

  /// Cancels the registered timers and stops the WebSocket connection.
  static void cancelTimers() {
    Toggly._sync.refreshFeatureFlagsTimer?.cancel();
    Toggly._sync.stopWebSocket();
  }
}

class _SignedDefinitionsParseResult {
  const _SignedDefinitionsParseResult({
    required this.envelope,
    required this.signedDefsJson,
  });

  final Map<String, dynamic> envelope;
  final String? signedDefsJson;
}
