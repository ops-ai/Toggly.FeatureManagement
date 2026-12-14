'use strict';

var React = require('react');
var togglyClientTelemetry = require('@ops-ai/toggly-client-telemetry');
var browser = require('@ops-ai/toggly-client-telemetry/browser');
var togglySignedDefs = require('@ops-ai/toggly-signed-defs');
var jsxRuntime = require('react/jsx-runtime');

var context = React.createContext({
    toggly: undefined,
});
var Provider = context.Provider, Consumer = context.Consumer;

/******************************************************************************
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
***************************************************************************** */
/* global Reflect, Promise */

var extendStatics = function(d, b) {
    extendStatics = Object.setPrototypeOf ||
        ({ __proto__: [] } instanceof Array && function (d, b) { d.__proto__ = b; }) ||
        function (d, b) { for (var p in b) if (Object.prototype.hasOwnProperty.call(b, p)) d[p] = b[p]; };
    return extendStatics(d, b);
};

function __extends(d, b) {
    if (typeof b !== "function" && b !== null)
        throw new TypeError("Class extends value " + String(b) + " is not a constructor or null");
    extendStatics(d, b);
    function __() { this.constructor = d; }
    d.prototype = b === null ? Object.create(b) : (__.prototype = b.prototype, new __());
}

var __assign = function() {
    __assign = Object.assign || function __assign(t) {
        for (var s, i = 1, n = arguments.length; i < n; i++) {
            s = arguments[i];
            for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p)) t[p] = s[p];
        }
        return t;
    };
    return __assign.apply(this, arguments);
};

function __awaiter(thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, [])).next());
    });
}

function __generator(thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g;
    return g = { next: verb(0), "throw": verb(1), "return": verb(2) }, typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
}

function __spreadArray(to, from, pack) {
    for (var i = 0, l = from.length, ar; i < l; i++) {
        if (ar || !(i in from)) {
            if (!ar) ar = Array.prototype.slice.call(from, 0, i);
            ar[i] = from[i];
        }
    }
    return to.concat(ar || Array.prototype.slice.call(from));
}

var dist = {};

var evaluationContext = {};

var hasRequiredEvaluationContext;

function requireEvaluationContext () {
	if (hasRequiredEvaluationContext) return evaluationContext;
	hasRequiredEvaluationContext = 1;
	(function (exports) {
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.MAX_EVALUATION_CLAIMS = void 0;
		exports.normalizeEvaluationClaims = normalizeEvaluationClaims;
		exports.buildEvaluatedSignedUrl = buildEvaluatedSignedUrl;
		exports.appendEvaluationContext = appendEvaluationContext;
		exports.evaluationContextCacheKey = evaluationContextCacheKey;
		/** Maximum claim entries sent or honored on evaluated-signed requests (worker enforces the same cap). */
		exports.MAX_EVALUATION_CLAIMS = 20;
		/**
		 * Produces a stable English alphabetical order without relying on the host
		 * default locale.
		 * Unicode strings which collate equally use their ordinal representation as a
		 * deterministic tie-breaker so their input order never changes a cache key.
		 */
		function compareEvaluationContextKeys(a, b) {
		    const collated = a.localeCompare(b, 'en');
		    if (collated !== 0 || a === b) {
		        return collated;
		    }
		    return a < b ? -1 : 1;
		}
		/**
		 * Returns up to {@link MAX_EVALUATION_CLAIMS} claims, sorted by type for stable URLs and cache keys.
		 * Extra entries are dropped deterministically (alphabetically last types first).
		 */
		function normalizeEvaluationClaims(claims) {
		    if (!claims) {
		        return undefined;
		    }
		    const entries = Object.entries(claims)
		        .filter(([type, value]) => type && value !== undefined && value !== null && String(value).length > 0)
		        .sort(([a], [b]) => compareEvaluationContextKeys(a, b));
		    if (entries.length === 0) {
		        return undefined;
		    }
		    return Object.fromEntries(entries.slice(0, exports.MAX_EVALUATION_CLAIMS));
		}
		/** Build an evaluated-signed (or variants-signed) definitions URL with evaluation context. */
		function buildEvaluatedSignedUrl(baseURI, appKey, environment, context, variants) {
		    const base = baseURI.replace(/\/$/, '');
		    const path = variants ? 'evaluated-variants-signed' : 'evaluated-signed';
		    const url = new URL(`${base}/${path}/${appKey}/${environment}`);
		    appendEvaluationContext(url, context, variants ? 'variants' : 'evaluated');
		    return url.toString();
		}
		/**
		 * Append identity, groups, and claims to an evaluated-signed fetch URL.
		 *
		 * Contract (Definitions worker):
		 * - evaluated mode: `?u=` for identity
		 * - variants mode: `?userId=` for identity
		 * - groups: repeatable `g` query params
		 * - claims: `claim.{type}={value}` per claim entry (max {@link MAX_EVALUATION_CLAIMS})
		 */
		function appendEvaluationContext(url, context, mode = 'evaluated') {
		    if (!context) {
		        return;
		    }
		    if (context.identity) {
		        if (mode === 'variants') {
		            url.searchParams.set('userId', context.identity);
		        }
		        else {
		            url.searchParams.set('u', context.identity);
		        }
		    }
		    if (context.groups) {
		        for (const group of context.groups) {
		            const trimmed = group.trim();
		            if (trimmed) {
		                url.searchParams.append('g', trimmed);
		            }
		        }
		    }
		    const claims = normalizeEvaluationClaims(context.claims);
		    if (claims) {
		        for (const [claimType, claimValue] of Object.entries(claims)) {
		            url.searchParams.set(`claim.${claimType}`, String(claimValue));
		        }
		    }
		}
		/**
		 * Stable cache key segment for evaluation context (identity + groups + claims).
		 */
		function evaluationContextCacheKey(context) {
		    if (!context) {
		        return '';
		    }
		    const parts = [];
		    if (context.identity) {
		        parts.push(`u:${context.identity}`);
		    }
		    if (context.groups?.length) {
		        parts.push(`g:${[...context.groups].sort(compareEvaluationContextKeys).join(',')}`);
		    }
		    if (context.claims && Object.keys(context.claims).length > 0) {
		        const normalized = normalizeEvaluationClaims(context.claims);
		        if (normalized) {
		            const claimPairs = Object.entries(normalized)
		                .sort(([a], [b]) => compareEvaluationContextKeys(a, b))
		                .map(([k, v]) => `${k}=${v}`);
		            parts.push(`c:${claimPairs.join('&')}`);
		        }
		    }
		    return parts.join('|');
		}
	} (evaluationContext));
	return evaluationContext;
}

var setEvaluationContext = {};

var hasRequiredSetEvaluationContext;

function requireSetEvaluationContext () {
	if (hasRequiredSetEvaluationContext) return setEvaluationContext;
	hasRequiredSetEvaluationContext = 1;
	Object.defineProperty(setEvaluationContext, "__esModule", { value: true });
	setEvaluationContext.bindEvaluationContextChangeState = bindEvaluationContextChangeState;
	setEvaluationContext.bindTogglyServiceContextState = bindTogglyServiceContextState;
	setEvaluationContext.setBrowserSdkEvaluationContext = setBrowserSdkEvaluationContext;
	setEvaluationContext.setEvaluationContextSafely = setEvaluationContextSafely;
	function bindEvaluationContextChangeState(bindings) {
	    return {
	        readState: () => ({
	            identity: bindings.identity.get(),
	            groups: [...bindings.groups.get()],
	            claims: { ...bindings.claims.get() },
	            features: bindings.features.get(),
	            variants: bindings.variants.get(),
	        }),
	        writeState: (state) => {
	            bindings.identity.set(state.identity);
	            bindings.groups.set([...state.groups]);
	            bindings.claims.set({ ...state.claims });
	            bindings.features.set(state.features);
	            bindings.variants.set(state.variants);
	        },
	    };
	}
	function bindTogglyServiceContextState(host) {
	    return bindEvaluationContextChangeState({
	        identity: {
	            get: () => host._config.identity,
	            set: (value) => {
	                host._config.identity = value;
	            },
	        },
	        groups: {
	            get: () => host._groups,
	            set: (value) => {
	                host._groups = value;
	            },
	        },
	        claims: {
	            get: () => host._claims,
	            set: (value) => {
	                host._claims = value;
	            },
	        },
	        features: {
	            get: () => host._features,
	            set: (value) => {
	                host._features = value;
	            },
	        },
	        variants: {
	            get: () => host._variants,
	            set: (value) => {
	                host._variants = value;
	            },
	        },
	    });
	}
	async function setBrowserSdkEvaluationContext(host, context, featureDefaults, runner) {
	    return setEvaluationContextSafely(context, featureDefaults, {
	        ...bindTogglyServiceContextState(host),
	        notifyRefresh: () => runner.notifyFeaturesRefresh(),
	        refreshStrict: () => runner.loadFeaturesStrict(),
	    });
	}
	/**
	 * Withhold prior evaluated state, apply partial context updates, and refresh under
	 * strict mode. Restores the prior snapshot when refresh fails.
	 */
	async function setEvaluationContextSafely(context, featureDefaults, options) {
	    const previous = options.readState();
	    const withheld = {
	        ...previous,
	        features: { ...featureDefaults },
	        variants: null,
	    };
	    options.writeState(withheld);
	    options.notifyRefresh();
	    const next = {
	        ...withheld,
	    };
	    if (context.identity !== undefined) {
	        next.identity = context.identity || undefined;
	    }
	    if (context.groups !== undefined) {
	        next.groups = [...context.groups];
	    }
	    if (context.claims !== undefined) {
	        next.claims = { ...context.claims };
	    }
	    options.writeState(next);
	    try {
	        await options.refreshStrict();
	    }
	    catch (error) {
	        options.writeState(previous);
	        options.notifyRefresh();
	        throw error;
	    }
	}
	return setEvaluationContext;
}

var cacheLru = {};

var hasRequiredCacheLru;

function requireCacheLru () {
	if (hasRequiredCacheLru) return cacheLru;
	hasRequiredCacheLru = 1;
	Object.defineProperty(cacheLru, "__esModule", { value: true });
	cacheLru.emptyCacheLruIndex = emptyCacheLruIndex;
	cacheLru.parseCacheLruIndex = parseCacheLruIndex;
	cacheLru.serializeCacheLruIndex = serializeCacheLruIndex;
	cacheLru.touchCacheLruKey = touchCacheLruKey;
	cacheLru.removeCacheLruKeys = removeCacheLruKeys;
	cacheLru.selectCacheLruKeysToEvict = selectCacheLruKeysToEvict;
	cacheLru.isCacheLruEnabled = isCacheLruEnabled;
	function emptyCacheLruIndex() {
	    return { entries: {} };
	}
	function parseCacheLruIndex(raw) {
	    if (!raw) {
	        return emptyCacheLruIndex();
	    }
	    try {
	        const parsed = JSON.parse(raw);
	        if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || !parsed.entries) {
	            return emptyCacheLruIndex();
	        }
	        const entries = {};
	        for (const [key, value] of Object.entries(parsed.entries)) {
	            if (!value || typeof value !== 'object') {
	                continue;
	            }
	            const lastAccessed = value.lastAccessed;
	            if (typeof lastAccessed === 'number' && Number.isFinite(lastAccessed)) {
	                entries[key] = { lastAccessed };
	            }
	        }
	        return { entries };
	    }
	    catch {
	        return emptyCacheLruIndex();
	    }
	}
	function serializeCacheLruIndex(index) {
	    return JSON.stringify({ entries: index.entries });
	}
	function touchCacheLruKey(index, key, now = Date.now()) {
	    return {
	        entries: {
	            ...index.entries,
	            [key]: { lastAccessed: now },
	        },
	    };
	}
	function removeCacheLruKeys(index, keys) {
	    const entries = { ...index.entries };
	    for (const key of keys) {
	        delete entries[key];
	    }
	    return { entries };
	}
	function protectedKeySet(options) {
	    const keys = new Set();
	    if (options?.protectKey) {
	        keys.add(options.protectKey);
	    }
	    if (options?.protectKeys) {
	        for (const key of options.protectKeys) {
	            if (key) {
	                keys.add(key);
	            }
	        }
	    }
	    return keys;
	}
	/**
	 * Oldest keys to remove so the index length is at most `maxKeys`.
	 *
	 * Skips keys in `protectKeys` / `protectKey` (typically the key(s) just written
	 * for the same evaluation context — e.g. flags + variants siblings).
	 */
	function selectCacheLruKeysToEvict(index, maxKeys, options) {
	    if (!Number.isFinite(maxKeys) || maxKeys <= 0) {
	        return [];
	    }
	    const limit = Math.floor(maxKeys);
	    if (limit <= 0) {
	        return [];
	    }
	    const keys = Object.keys(index.entries);
	    const over = keys.length - limit;
	    if (over <= 0) {
	        return [];
	    }
	    const protectedKeys = protectedKeySet(options);
	    const sorted = keys
	        .slice()
	        .sort((a, b) => (index.entries[a].lastAccessed - index.entries[b].lastAccessed) || a.localeCompare(b));
	    const toEvict = [];
	    for (const key of sorted) {
	        if (toEvict.length >= over) {
	            break;
	        }
	        if (protectedKeys.has(key)) {
	            continue;
	        }
	        toEvict.push(key);
	    }
	    return toEvict;
	}
	/** True when a positive finite max is configured. */
	function isCacheLruEnabled(maxCacheKeys) {
	    return typeof maxCacheKeys === 'number' && Number.isFinite(maxCacheKeys) && maxCacheKeys > 0;
	}
	return cacheLru;
}

var serializeForInlineScript = {};

var hasRequiredSerializeForInlineScript;

function requireSerializeForInlineScript () {
	if (hasRequiredSerializeForInlineScript) return serializeForInlineScript;
	hasRequiredSerializeForInlineScript = 1;
	Object.defineProperty(serializeForInlineScript, "__esModule", { value: true });
	serializeForInlineScript.serializeJsonForInlineScript = serializeJsonForInlineScript;
	/**
	 * Serialize a value as JSON safe for embedding inside an inline `<script>` tag.
	 *
	 * `JSON.stringify` does not escape the `</script` sequence. Without this
	 * replacement, attacker-influenced strings (e.g. identity, flag keys) can
	 * break out of the script element. Matches the Cloudflare edge rewriter.
	 */
	function serializeJsonForInlineScript(value) {
	    return JSON.stringify(value).replace(/<\/script/gi, '<\\/script');
	}
	return serializeForInlineScript;
}

var entityGate = {};

var hasRequiredEntityGate;

function requireEntityGate () {
	if (hasRequiredEntityGate) return entityGate;
	hasRequiredEntityGate = 1;
	Object.defineProperty(entityGate, "__esModule", { value: true });
	entityGate.isEntityGate = isEntityGate;
	entityGate.resolveEvaluatedDefinition = resolveEvaluatedDefinition;
	entityGate.toBooleanDefinitions = toBooleanDefinitions;
	entityGate.applyEntityGate = applyEntityGate;
	entityGate.registerContext = registerContext;
	entityGate.resolveEntityContext = resolveEntityContext;
	entityGate.mapEntityContext = mapEntityContext;
	entityGate.clearRegisteredContexts = clearRegisteredContexts;
	entityGate.normalizeEntityContext = normalizeEntityContext;
	entityGate.evaluateResolvedKeys = evaluateResolvedKeys;
	entityGate.evaluateStoredFeatureKeys = evaluateStoredFeatureKeys;
	entityGate.evaluateEvaluatedGate = evaluateEvaluatedGate;
	const equalityOps = new Set(['eq', 'neq']);
	const comparisonOps = new Set(['gt', 'gte', 'lt', 'lte']);
	const inOps = new Set(['in']);
	const containsOps = new Set(['contains']);
	function isEntityGate(value) {
	    if (typeof value !== 'object' || value === null) {
	        return false;
	    }
	    const gate = value;
	    if (!Array.isArray(gate.rules)) {
	        return false;
	    }
	    if (gate.requirement != null && gate.requirement !== 'all' && gate.requirement !== 'any') {
	        return false;
	    }
	    return true;
	}
	/**
	 * Resolves one evaluated definition to a boolean.
	 *
	 * An absent definition falls back to `defaultValue`; an entity gate without a
	 * context always fails closed, so a default can never enable a gated feature.
	 */
	function resolveEvaluatedDefinition(value, context, defaultValue = false) {
	    if (value == null) {
	        return defaultValue;
	    }
	    if (value === true) {
	        return true;
	    }
	    if (value === false) {
	        return false;
	    }
	    if (typeof value === 'object' &&
	        value !== null &&
	        Object.prototype.hasOwnProperty.call(value, 'enabled') && // NOSONAR typescript:S6653 — Object.hasOwn is ES2022; package target is ES2020
	        typeof value.enabled === 'boolean' &&
	        !isEntityGate(value)) {
	        return value.enabled;
	    }
	    if (!isEntityGate(value)) {
	        return false;
	    }
	    if (!context) {
	        return false;
	    }
	    return applyEntityGate(value, context.attributes);
	}
	/**
	 * Flattens mixed definitions to plain booleans for consumers that cannot carry
	 * entity gates (hook payloads, cached snapshots, legacy flag maps).
	 */
	function toBooleanDefinitions(definitions, context) {
	    const result = {};
	    for (const key of Object.keys(definitions)) {
	        result[key] = resolveEvaluatedDefinition(definitions[key], context);
	    }
	    return result;
	}
	function applyEntityGate(gate, attributes) {
	    if (gate.rules.length === 0) {
	        return false;
	    }
	    const requirement = gate.requirement === 'any' ? 'any' : 'all';
	    const results = gate.rules.map((rule) => evaluateRule(rule, attributes));
	    return requirement === 'all' ? results.every(Boolean) : results.some(Boolean);
	}
	function evaluateRule(rule, attributes) {
	    const expected = primitiveRuleValue(rule?.value);
	    if (rule == null ||
	        typeof rule.op !== 'string' ||
	        typeof rule.property !== 'string' ||
	        expected === undefined) {
	        return false;
	    }
	    const actualKey = findAttributeKey(attributes, rule.property);
	    if (actualKey === undefined) {
	        return false;
	    }
	    const actual = attributes[actualKey];
	    const op = rule.op.toLowerCase();
	    const valueType = rule.type ?? 'string';
	    if (equalityOps.has(op)) {
	        return compareEquality(actual, expected, op === 'eq');
	    }
	    if (comparisonOps.has(op)) {
	        return compareOrdered(actual, expected, valueType, op);
	    }
	    if (inOps.has(op)) {
	        return compareIn(actual, expected);
	    }
	    if (containsOps.has(op)) {
	        return compareContains(actual, expected, valueType);
	    }
	    return false;
	}
	/** String, finite number, or boolean. Other values fail closed so `.toLowerCase` cannot throw. */
	function primitiveRuleValue(value) {
	    if (typeof value === 'string') {
	        return value;
	    }
	    if (typeof value === 'number' && Number.isFinite(value)) {
	        return String(value);
	    }
	    if (typeof value === 'boolean') {
	        return value ? 'true' : 'false';
	    }
	    return undefined;
	}
	function findAttributeKey(attributes, property) {
	    if (Object.prototype.hasOwnProperty.call(attributes, property)) { // NOSONAR typescript:S6653 — Object.hasOwn is ES2022; package target is ES2020
	        return property;
	    }
	    const expected = property.toLowerCase();
	    return Object.keys(attributes).find((key) => key.toLowerCase() === expected);
	}
	function compareEquality(actual, expected, shouldEqual) {
	    const actualString = actual == null ? '' : String(actual);
	    const equal = actualString.toLowerCase() === expected.toLowerCase();
	    return shouldEqual ? equal : !equal;
	}
	function compareOrdered(actual, expected, valueType, op) {
	    if (valueType === 'datetime') {
	        const actualDate = parseDateTime(actual);
	        const expectedDate = parseDateTime(expected);
	        if (actualDate == null || expectedDate == null) {
	            return false;
	        }
	        return compareNumbers(actualDate, expectedDate, op);
	    }
	    if (valueType !== 'number') {
	        return false;
	    }
	    const actualNumber = parseNumber(actual);
	    const expectedNumber = parseNumber(expected);
	    if (actualNumber == null || expectedNumber == null) {
	        return false;
	    }
	    return compareNumbers(actualNumber, expectedNumber, op);
	}
	function compareNumbers(actual, expected, op) {
	    switch (op) {
	        case 'gt':
	            return actual > expected;
	        case 'gte':
	            return actual >= expected;
	        case 'lt':
	            return actual < expected;
	        case 'lte':
	            return actual <= expected;
	        default:
	            return false;
	    }
	}
	function compareIn(actual, expected) {
	    const actualString = actual == null ? '' : String(actual);
	    return expected
	        .split(',')
	        .map((value) => value.trim())
	        .filter(Boolean)
	        .some((candidate) => candidate.toLowerCase() === actualString.toLowerCase());
	}
	function compareContains(actual, expected, valueType) {
	    if (valueType === 'string[]' && Array.isArray(actual)) {
	        return actual.some((value) => String(value).toLowerCase() === expected.toLowerCase());
	    }
	    const actualString = actual == null ? '' : String(actual);
	    return actualString.toLowerCase().includes(expected.toLowerCase());
	}
	function parseDateTime(value) {
	    if (value instanceof Date) {
	        return value.getTime();
	    }
	    if (typeof value === 'number') {
	        return value;
	    }
	    const text = value == null ? '' : String(value);
	    if (!text) {
	        return null;
	    }
	    const parsed = Date.parse(text);
	    return Number.isNaN(parsed) ? null : parsed;
	}
	function parseNumber(value) {
	    if (typeof value === 'number' && Number.isFinite(value)) {
	        return value;
	    }
	    const text = value == null ? '' : String(value);
	    if (!text) {
	        return null;
	    }
	    const parsed = Number(text);
	    return Number.isNaN(parsed) ? null : parsed;
	}
	const contextMappers = new Map();
	function registerContext(kind, mapper) {
	    contextMappers.set(kind, mapper);
	}
	function resolveEntityContext(kind, entity) {
	    const mapper = contextMappers.get(kind);
	    if (!mapper) {
	        return null;
	    }
	    return mapper(entity);
	}
	function mapEntityContext(kind, entity, mapper) {
	    if (mapper) {
	        return mapper(entity);
	    }
	    return resolveEntityContext(kind, entity);
	}
	function clearRegisteredContexts() {
	    contextMappers.clear();
	}
	function normalizeEntityContext(context, kind) {
	    if (!context) {
	        return null;
	    }
	    if (typeof context === 'object' &&
	        'kind' in context &&
	        'key' in context &&
	        'attributes' in context) {
	        return context;
	    }
	    if (kind) {
	        return mapEntityContext(kind, context);
	    }
	    return null;
	}
	function evaluateResolvedKeys(featureKeys, requirement, negate, isEnabled) {
	    if (featureKeys.length === 0) {
	        return !negate;
	    }
	    const result = requirement === 'any' ? featureKeys.some(isEnabled) : featureKeys.every(isEnabled);
	    return negate ? !result : result;
	}
	/**
	 * Client-SDK gate evaluation over stored mixed defs. An empty definition
	 * set fails closed (`negate`) so a missing payload cannot open a gate.
	 */
	function evaluateStoredFeatureKeys(features, featureKeys, requirement, negate, isEnabled) {
	    if (featureKeys.length > 0 && (!features || Object.keys(features).length === 0)) {
	        return negate;
	    }
	    return evaluateResolvedKeys(featureKeys, requirement, negate, isEnabled);
	}
	function evaluateEvaluatedGate(features, featureKeys, requirement = 'all', negate = false, entityContext) {
	    return evaluateStoredFeatureKeys(features, featureKeys, requirement, negate, (key) => resolveEvaluatedDefinition(features[key], entityContext));
	}
	return entityGate;
}

var hasRequiredDist;

function requireDist () {
	if (hasRequiredDist) return dist;
	hasRequiredDist = 1;
	(function (exports) {
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.toBooleanDefinitions = exports.resolveEvaluatedDefinition = exports.resolveEntityContext = exports.registerContext = exports.normalizeEntityContext = exports.mapEntityContext = exports.isEntityGate = exports.evaluateStoredFeatureKeys = exports.evaluateResolvedKeys = exports.evaluateEvaluatedGate = exports.clearRegisteredContexts = exports.applyEntityGate = exports.serializeJsonForInlineScript = exports.touchCacheLruKey = exports.serializeCacheLruIndex = exports.selectCacheLruKeysToEvict = exports.removeCacheLruKeys = exports.parseCacheLruIndex = exports.isCacheLruEnabled = exports.emptyCacheLruIndex = exports.setEvaluationContextSafely = exports.setBrowserSdkEvaluationContext = exports.bindTogglyServiceContextState = exports.bindEvaluationContextChangeState = exports.normalizeEvaluationClaims = exports.evaluationContextCacheKey = exports.buildEvaluatedSignedUrl = exports.appendEvaluationContext = exports.MAX_EVALUATION_CLAIMS = void 0;
		var evaluation_context_1 = requireEvaluationContext();
		Object.defineProperty(exports, "MAX_EVALUATION_CLAIMS", { enumerable: true, get: function () { return evaluation_context_1.MAX_EVALUATION_CLAIMS; } });
		Object.defineProperty(exports, "appendEvaluationContext", { enumerable: true, get: function () { return evaluation_context_1.appendEvaluationContext; } });
		Object.defineProperty(exports, "buildEvaluatedSignedUrl", { enumerable: true, get: function () { return evaluation_context_1.buildEvaluatedSignedUrl; } });
		Object.defineProperty(exports, "evaluationContextCacheKey", { enumerable: true, get: function () { return evaluation_context_1.evaluationContextCacheKey; } });
		Object.defineProperty(exports, "normalizeEvaluationClaims", { enumerable: true, get: function () { return evaluation_context_1.normalizeEvaluationClaims; } });
		var set_evaluation_context_1 = requireSetEvaluationContext();
		Object.defineProperty(exports, "bindEvaluationContextChangeState", { enumerable: true, get: function () { return set_evaluation_context_1.bindEvaluationContextChangeState; } });
		Object.defineProperty(exports, "bindTogglyServiceContextState", { enumerable: true, get: function () { return set_evaluation_context_1.bindTogglyServiceContextState; } });
		Object.defineProperty(exports, "setBrowserSdkEvaluationContext", { enumerable: true, get: function () { return set_evaluation_context_1.setBrowserSdkEvaluationContext; } });
		Object.defineProperty(exports, "setEvaluationContextSafely", { enumerable: true, get: function () { return set_evaluation_context_1.setEvaluationContextSafely; } });
		var cache_lru_1 = requireCacheLru();
		Object.defineProperty(exports, "emptyCacheLruIndex", { enumerable: true, get: function () { return cache_lru_1.emptyCacheLruIndex; } });
		Object.defineProperty(exports, "isCacheLruEnabled", { enumerable: true, get: function () { return cache_lru_1.isCacheLruEnabled; } });
		Object.defineProperty(exports, "parseCacheLruIndex", { enumerable: true, get: function () { return cache_lru_1.parseCacheLruIndex; } });
		Object.defineProperty(exports, "removeCacheLruKeys", { enumerable: true, get: function () { return cache_lru_1.removeCacheLruKeys; } });
		Object.defineProperty(exports, "selectCacheLruKeysToEvict", { enumerable: true, get: function () { return cache_lru_1.selectCacheLruKeysToEvict; } });
		Object.defineProperty(exports, "serializeCacheLruIndex", { enumerable: true, get: function () { return cache_lru_1.serializeCacheLruIndex; } });
		Object.defineProperty(exports, "touchCacheLruKey", { enumerable: true, get: function () { return cache_lru_1.touchCacheLruKey; } });
		var serialize_for_inline_script_1 = requireSerializeForInlineScript();
		Object.defineProperty(exports, "serializeJsonForInlineScript", { enumerable: true, get: function () { return serialize_for_inline_script_1.serializeJsonForInlineScript; } });
		var entity_gate_1 = requireEntityGate();
		Object.defineProperty(exports, "applyEntityGate", { enumerable: true, get: function () { return entity_gate_1.applyEntityGate; } });
		Object.defineProperty(exports, "clearRegisteredContexts", { enumerable: true, get: function () { return entity_gate_1.clearRegisteredContexts; } });
		Object.defineProperty(exports, "evaluateEvaluatedGate", { enumerable: true, get: function () { return entity_gate_1.evaluateEvaluatedGate; } });
		Object.defineProperty(exports, "evaluateResolvedKeys", { enumerable: true, get: function () { return entity_gate_1.evaluateResolvedKeys; } });
		Object.defineProperty(exports, "evaluateStoredFeatureKeys", { enumerable: true, get: function () { return entity_gate_1.evaluateStoredFeatureKeys; } });
		Object.defineProperty(exports, "isEntityGate", { enumerable: true, get: function () { return entity_gate_1.isEntityGate; } });
		Object.defineProperty(exports, "mapEntityContext", { enumerable: true, get: function () { return entity_gate_1.mapEntityContext; } });
		Object.defineProperty(exports, "normalizeEntityContext", { enumerable: true, get: function () { return entity_gate_1.normalizeEntityContext; } });
		Object.defineProperty(exports, "registerContext", { enumerable: true, get: function () { return entity_gate_1.registerContext; } });
		Object.defineProperty(exports, "resolveEntityContext", { enumerable: true, get: function () { return entity_gate_1.resolveEntityContext; } });
		Object.defineProperty(exports, "resolveEvaluatedDefinition", { enumerable: true, get: function () { return entity_gate_1.resolveEvaluatedDefinition; } });
		Object.defineProperty(exports, "toBooleanDefinitions", { enumerable: true, get: function () { return entity_gate_1.toBooleanDefinitions; } });
	} (dist));
	return dist;
}

var distExports = requireDist();

/**
 * Builds a flag-key → gate-id index. Throws if a flag key appears in more than one gate.
 */
function buildFlagGateIndex(gates) {
    const index = new Map();
    for (const gate of gates) {
        for (const flagKey of gate.flagKeys) {
            const existing = index.get(flagKey);
            if (existing !== undefined && existing !== gate.id) {
                throw new Error(`Flag key "${flagKey}" is registered on multiple local gates ("${existing}" and "${gate.id}")`);
            }
            index.set(flagKey, gate.id);
        }
    }
    return index;
}
function findGate(gates, gateId) {
    return gates.find((gate) => gate.id === gateId);
}
/**
 * Returns whether the local prerequisite allows the flag (true when ungated).
 */
function isLocalPrerequisiteMet(flagKey, gates, gateIndex) {
    const gateId = gateIndex.get(flagKey);
    if (gateId === undefined) {
        return true;
    }
    const gate = findGate(gates, gateId);
    return gate?.isEnabled() ?? true;
}
/**
 * Applies the local post-filter to a single remote boolean.
 */
function applyLocalGate(remote, flagKey, gates, gateIndex) {
    if (!remote) {
        return false;
    }
    return isLocalPrerequisiteMet(flagKey, gates, gateIndex);
}

/**
 * Internal class that manages hook registration and execution
 */
var HookExecutor = /** @class */ (function () {
    function HookExecutor() {
        this.hooks = [];
    }
    /**
     * Register a new hook
     */
    HookExecutor.prototype.addHook = function (hook) {
        var metadata = hook.getMetadata();
        // Check for duplicate hook names
        if (this.hooks.some(function (hook) { return hook.getMetadata().name === metadata.name; })) {
            console.warn("[Toggly] Hook with name \"".concat(metadata.name, "\" already registered. Skipping."));
            return;
        }
        this.hooks.push(hook);
    };
    /**
     * Remove a hook by name
     * @returns true if hook was found and removed, false otherwise
     */
    HookExecutor.prototype.removeHook = function (name) {
        var index = this.hooks.findIndex(function (h) { return h.getMetadata().name === name; });
        if (index > -1) {
            this.hooks.splice(index, 1);
            return true;
        }
        return false;
    };
    /**
     * Execute beforeEvaluation hooks in registration order (FIFO)
     * Collects data from each hook to pass to afterEvaluation
     */
    HookExecutor.prototype.executeBeforeEvaluation = function (flagKey, defaultValue) {
        return __awaiter(this, void 0, void 0, function () {
            var dataMap, _i, _a, hook, data, error_1;
            return __generator(this, function (_b) {
                switch (_b.label) {
                    case 0:
                        dataMap = new Map();
                        _i = 0, _a = this.hooks;
                        _b.label = 1;
                    case 1:
                        if (!(_i < _a.length)) return [3 /*break*/, 6];
                        hook = _a[_i];
                        if (!hook.beforeEvaluation) return [3 /*break*/, 5];
                        _b.label = 2;
                    case 2:
                        _b.trys.push([2, 4, , 5]);
                        return [4 /*yield*/, hook.beforeEvaluation(flagKey, defaultValue)];
                    case 3:
                        data = _b.sent();
                        dataMap.set(hook.getMetadata().name, data);
                        return [3 /*break*/, 5];
                    case 4:
                        error_1 = _b.sent();
                        console.error("[Toggly] Error in hook \"".concat(hook.getMetadata().name, ".beforeEvaluation\":"), error_1);
                        return [3 /*break*/, 5];
                    case 5:
                        _i++;
                        return [3 /*break*/, 1];
                    case 6: return [2 /*return*/, dataMap];
                }
            });
        });
    };
    /**
     * Execute afterEvaluation hooks in reverse order (LIFO)
     * Passes data from corresponding beforeEvaluation
     */
    HookExecutor.prototype.executeAfterEvaluation = function (flagKey, dataMap, result) {
        return __awaiter(this, void 0, void 0, function () {
            var i, hook, data, error_2;
            return __generator(this, function (_a) {
                switch (_a.label) {
                    case 0:
                        i = this.hooks.length - 1;
                        _a.label = 1;
                    case 1:
                        if (!(i >= 0)) return [3 /*break*/, 6];
                        hook = this.hooks[i];
                        if (!hook.afterEvaluation) return [3 /*break*/, 5];
                        _a.label = 2;
                    case 2:
                        _a.trys.push([2, 4, , 5]);
                        data = dataMap.get(hook.getMetadata().name);
                        return [4 /*yield*/, hook.afterEvaluation(flagKey, data, result)];
                    case 3:
                        _a.sent();
                        return [3 /*break*/, 5];
                    case 4:
                        error_2 = _a.sent();
                        console.error("[Toggly] Error in hook \"".concat(hook.getMetadata().name, ".afterEvaluation\":"), error_2);
                        return [3 /*break*/, 5];
                    case 5:
                        i--;
                        return [3 /*break*/, 1];
                    case 6: return [2 /*return*/];
                }
            });
        });
    };
    /**
     * Execute beforeIdentify hooks in registration order (FIFO)
     */
    HookExecutor.prototype.executeBeforeIdentify = function (identity) {
        return __awaiter(this, void 0, void 0, function () {
            var dataMap, _i, _a, hook, data, error_3;
            return __generator(this, function (_b) {
                switch (_b.label) {
                    case 0:
                        dataMap = new Map();
                        _i = 0, _a = this.hooks;
                        _b.label = 1;
                    case 1:
                        if (!(_i < _a.length)) return [3 /*break*/, 6];
                        hook = _a[_i];
                        if (!hook.beforeIdentify) return [3 /*break*/, 5];
                        _b.label = 2;
                    case 2:
                        _b.trys.push([2, 4, , 5]);
                        return [4 /*yield*/, hook.beforeIdentify(identity)];
                    case 3:
                        data = _b.sent();
                        dataMap.set(hook.getMetadata().name, data);
                        return [3 /*break*/, 5];
                    case 4:
                        error_3 = _b.sent();
                        console.error("[Toggly] Error in hook \"".concat(hook.getMetadata().name, ".beforeIdentify\":"), error_3);
                        return [3 /*break*/, 5];
                    case 5:
                        _i++;
                        return [3 /*break*/, 1];
                    case 6: return [2 /*return*/, dataMap];
                }
            });
        });
    };
    /**
     * Execute afterIdentify hooks in reverse order (LIFO)
     */
    HookExecutor.prototype.executeAfterIdentify = function (identity, dataMap) {
        return __awaiter(this, void 0, void 0, function () {
            var i, hook, data, error_4;
            return __generator(this, function (_a) {
                switch (_a.label) {
                    case 0:
                        i = this.hooks.length - 1;
                        _a.label = 1;
                    case 1:
                        if (!(i >= 0)) return [3 /*break*/, 6];
                        hook = this.hooks[i];
                        if (!hook.afterIdentify) return [3 /*break*/, 5];
                        _a.label = 2;
                    case 2:
                        _a.trys.push([2, 4, , 5]);
                        data = dataMap.get(hook.getMetadata().name);
                        return [4 /*yield*/, hook.afterIdentify(identity, data)];
                    case 3:
                        _a.sent();
                        return [3 /*break*/, 5];
                    case 4:
                        error_4 = _a.sent();
                        console.error("[Toggly] Error in hook \"".concat(hook.getMetadata().name, ".afterIdentify\":"), error_4);
                        return [3 /*break*/, 5];
                    case 5:
                        i--;
                        return [3 /*break*/, 1];
                    case 6: return [2 /*return*/];
                }
            });
        });
    };
    /**
     * Execute afterRefresh hooks in registration order (FIFO)
     */
    HookExecutor.prototype.executeAfterRefresh = function (flags) {
        return __awaiter(this, void 0, void 0, function () {
            var _i, _a, hook, error_5;
            return __generator(this, function (_b) {
                switch (_b.label) {
                    case 0:
                        _i = 0, _a = this.hooks;
                        _b.label = 1;
                    case 1:
                        if (!(_i < _a.length)) return [3 /*break*/, 6];
                        hook = _a[_i];
                        if (!hook.afterRefresh) return [3 /*break*/, 5];
                        _b.label = 2;
                    case 2:
                        _b.trys.push([2, 4, , 5]);
                        return [4 /*yield*/, hook.afterRefresh(flags)];
                    case 3:
                        _b.sent();
                        return [3 /*break*/, 5];
                    case 4:
                        error_5 = _b.sent();
                        console.error("[Toggly] Error in hook \"".concat(hook.getMetadata().name, ".afterRefresh\":"), error_5);
                        return [3 /*break*/, 5];
                    case 5:
                        _i++;
                        return [3 /*break*/, 1];
                    case 6: return [2 /*return*/];
                }
            });
        });
    };
    return HookExecutor;
}());

/**
 * Soft-decode a variant configuration value as `T`.
 * Missing/null → null; with `isT` → null when guard fails; otherwise value as T.
 */
function decodeVariantValue(value, isT) {
    if (value === null || value === undefined)
        return null;
    if (isT)
        return isT(value) ? value : null;
    return value;
}

/**
 * Soft-decode resolved feature values by declared FeatureValueType (OPS-2102).
 * Never throws for shape alone; never returns a wrong-typed value.
 *
 * Local copy of `@ops-ai/toggly-eval`'s `feature-value-codec.ts`: this package
 * does not otherwise depend on `toggly-eval`, so the handful of pure decode
 * helpers are duplicated here to avoid adding a new runtime dependency.
 */
/** Prefer explicit catalog/evaluated valueType; soft-null when getter mismatches. */
function valueTypeMatches(declared, requested) {
    // `declared` crosses a runtime boundary (evaluated-defs payload), so a
    // same-type '' comparison is not a compile-time impossibility in practice.
    if (declared == null || declared === '') {
        // Legacy catalogs without valueType: allow decode attempt (soft-null on failure).
        return true;
    }
    return declared === requested;
}
function decodeStringValue(raw, declared) {
    if (!valueTypeMatches(declared, 'string'))
        return null;
    if (typeof raw === 'string')
        return raw;
    return null;
}
function decodeNumberValue(raw, declared) {
    if (!valueTypeMatches(declared, 'number'))
        return null;
    if (typeof raw === 'number' && Number.isFinite(raw))
        return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
        var n = Number(raw);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}
function decodeJsonValue(raw, declared) {
    if (!valueTypeMatches(declared, 'json'))
        return null;
    if (raw === null || raw === undefined)
        return null;
    if (typeof raw === 'object')
        return raw;
    if (typeof raw === 'string') {
        try {
            var parsed = JSON.parse(raw);
            if (parsed !== null && typeof parsed === 'object')
                return parsed;
        }
        catch (_a) {
            return null;
        }
    }
    return null;
}
/** ISO-8601 wire → Date; soft-null on failure. */
function decodeDateTimeValue(raw, declared) {
    if (!valueTypeMatches(declared, 'datetime'))
        return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime()))
        return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
        var d = new Date(raw);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        var d = new Date(raw);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}

var SDK_ID = 'react';
var SDK_VERSION = '1.14.1';
var SDK_HEADER_ID = 'X-Toggly-Sdk';
var SDK_HEADER_VERSION = 'X-Toggly-Sdk-Version';
function sdkUserAgent() {
    return "toggly-".concat(SDK_ID, "/").concat(SDK_VERSION);
}
function sdkCustomHeaders() {
    var _a;
    return _a = {},
        _a[SDK_HEADER_ID] = SDK_ID,
        _a[SDK_HEADER_VERSION] = SDK_VERSION,
        _a;
}
function appendSdkQueryParams(params) {
    params.set('sdk', SDK_ID);
    params.set('sdkVersion', SDK_VERSION);
}
/** Browser and React Native use custom headers on HTTP (User-Agent is forbidden in browser fetch). */
function usesSdkCustomHeaders() {
    var _a;
    var g = globalThis;
    if (g.window !== undefined && g.document !== undefined) {
        return true;
    }
    if (((_a = g.navigator) === null || _a === void 0 ? void 0 : _a.product) === 'ReactNative') {
        return true;
    }
    return false;
}
function buildDefinitionFetchHeaders(existing) {
    if (existing === void 0) { existing = {}; }
    var headers = __assign({}, existing);
    if (usesSdkCustomHeaders()) {
        Object.assign(headers, sdkCustomHeaders());
    }
    else {
        headers['User-Agent'] = sdkUserAgent();
    }
    return headers;
}

var WS_RECONNECT_BASE_MS = 5000;
var WS_RECONNECT_MAX_MS = 60000;
var REFRESH_DEBOUNCE_MS = 300;
function buildWebSocketUrl(baseUri, appKey, cachedEtag) {
    var wsBase = baseUri
        .replace(/^https:\/\//, 'wss://')
        .replace(/^http:\/\//, 'ws://')
        .replace(/\/$/, '');
    var params = new URLSearchParams();
    if (cachedEtag) {
        params.set('rev', cachedEtag);
    }
    appendSdkQueryParams(params);
    var query = params.toString();
    var querySuffix = query ? "?".concat(query) : '';
    return "".concat(wsBase, "/").concat(appKey, "/ws").concat(querySuffix);
}
function getNextReconnectDelayMs(attempt) {
    return Math.min(WS_RECONNECT_BASE_MS * Math.pow(2, attempt), WS_RECONNECT_MAX_MS);
}
function shouldFetchOnSync(message, cachedEtag) {
    if (message.type !== 'sync') {
        return false;
    }
    if (message.unchanged === true) {
        return false;
    }
    if (!cachedEtag) {
        return true;
    }
    if (message.etag && message.etag !== cachedEtag) {
        return true;
    }
    return false;
}
function shouldFetchOnFlagsUpdated(message, cachedEtag) {
    if (message.type !== 'flags-updated' && message.type !== 'update') {
        return false;
    }
    if (!message.etag || !cachedEtag) {
        return true;
    }
    return message.etag !== cachedEtag;
}
function shouldFetchOnSigningKeyUpdated(message) {
    return message.type === 'signing-key-updated';
}
function planFlagsUpdatedRefresh(message, previousRevision) {
    var _a;
    if (shouldFetchOnSigningKeyUpdated(message)) {
        return { action: 'refresh-jwks' };
    }
    if (shouldFetchOnFlagsUpdated(message, previousRevision)) {
        return { action: 'refresh-pinned', pin: (_a = message.etag) !== null && _a !== void 0 ? _a : null };
    }
    return { action: 'none' };
}
function applyFlagsUpdatedPlan(plan, message, hooks) {
    if (plan.action === 'refresh-jwks') {
        hooks.refreshJwks();
        return;
    }
    if (plan.action === 'refresh-pinned') {
        hooks.refreshPinned(plan.pin);
        return;
    }
    if (message.etag) {
        hooks.cacheEtagIfPresent(message.etag);
    }
}
/**
 * Append `?rev=` for a cache-proof definitions GET after `flags-updated`.
 * Invariant: never cache a WebSocket etag before HTTP confirms the revision;
 * post-notify GETs should use `?rev=` and must not send If-None-Match.
 */
function appendDefinitionsRevisionParam(url, rev) {
    if (!rev) {
        return url;
    }
    try {
        var parsed = new URL(url);
        parsed.searchParams.set('rev', rev);
        return parsed.toString();
    }
    catch (_a) {
        var separator = url.includes('?') ? '&' : '?';
        return "".concat(url).concat(separator, "rev=").concat(encodeURIComponent(rev));
    }
}

var canUseStorage = (function () {
    var _a;
    try {
        return ((_a = globalThis.window) === null || _a === void 0 ? void 0 : _a.localStorage) !== undefined;
    }
    catch (_b) {
        return false;
    }
})();
var CACHE_PREFIX = 'toggly:flags:';
var VARIANTS_CACHE_PREFIX = 'toggly:variants:';
var REVISION_CACHE_PREFIX = 'toggly:revision:';
var CACHE_LRU_KEY = 'toggly:cache-lru';
function stripEtagQuotes(revision) {
    if (revision == null)
        return undefined;
    var start = 0;
    var end = revision.length;
    while (start < end && revision[start] === '"')
        start++;
    while (end > start && revision[end - 1] === '"')
        end--;
    return revision.slice(start, end);
}
function getCacheKey(appKey, environment, contextKey) {
    if (contextKey === void 0) { contextKey = ''; }
    var suffix = contextKey ? ":".concat(contextKey) : '';
    return "".concat(CACHE_PREFIX).concat(appKey, ":").concat(environment).concat(suffix);
}
function getVariantsCacheKey(appKey, environment, contextKey) {
    if (contextKey === void 0) { contextKey = ''; }
    var suffix = contextKey ? ":".concat(contextKey) : '';
    return "".concat(VARIANTS_CACHE_PREFIX).concat(appKey, ":").concat(environment).concat(suffix);
}
function getRevisionCacheKey(appKey, environment, scope) {
    if (scope === void 0) { scope = ''; }
    return "".concat(REVISION_CACHE_PREFIX).concat(appKey, ":").concat(environment).concat(scope ? ':' + scope : '');
}
function isTrackedCacheKey(key) {
    return key.startsWith(CACHE_PREFIX) || key.startsWith(VARIANTS_CACHE_PREFIX);
}
function loadLruIndex() {
    try {
        return distExports.parseCacheLruIndex(localStorage.getItem(CACHE_LRU_KEY));
    }
    catch (_a) {
        return distExports.parseCacheLruIndex(null);
    }
}
function saveLruIndex(index) {
    try {
        localStorage.setItem(CACHE_LRU_KEY, distExports.serializeCacheLruIndex(index));
    }
    catch ( /* storage full or unavailable */_a) { /* storage full or unavailable */ }
}
function touchCacheKey(key, maxCacheKeys) {
    if (!canUseStorage || !distExports.isCacheLruEnabled(maxCacheKeys) || !isTrackedCacheKey(key)) {
        return;
    }
    try {
        saveLruIndex(distExports.touchCacheLruKey(loadLruIndex(), key));
    }
    catch ( /* ignore LRU failures */_a) { /* ignore LRU failures */ }
}
function enforceMaxCacheKeys(protectKeys, maxCacheKeys) {
    if (!canUseStorage || !distExports.isCacheLruEnabled(maxCacheKeys)) {
        return;
    }
    try {
        var index = loadLruIndex();
        var toEvict = distExports.selectCacheLruKeysToEvict(index, maxCacheKeys, { protectKeys: protectKeys }).filter(function (key) { return isTrackedCacheKey(key); });
        if (toEvict.length === 0) {
            return;
        }
        for (var _i = 0, toEvict_1 = toEvict; _i < toEvict_1.length; _i++) {
            var key = toEvict_1[_i];
            try {
                localStorage.removeItem(key);
                // Revisions follow their response-mode bodies without consuming LRU slots.
                var revisionKey = key.replace(/^toggly:(?:flags|variants):(.*?):v3:(variants|evaluated):/, 'toggly:revision:$1:v2:$2:');
                if (revisionKey !== key)
                    localStorage.removeItem(revisionKey);
            }
            catch ( /* ignore per-key removal failures */_a) { /* ignore per-key removal failures */ }
        }
        index = distExports.removeCacheLruKeys(index, toEvict);
        saveLruIndex(index);
    }
    catch ( /* ignore LRU failures */_b) { /* ignore LRU failures */ }
}
function removeCacheKeysFromLruIndex(keys, maxCacheKeys) {
    if (!canUseStorage || !distExports.isCacheLruEnabled(maxCacheKeys)) {
        return;
    }
    try {
        saveLruIndex(distExports.removeCacheLruKeys(loadLruIndex(), keys));
    }
    catch ( /* ignore LRU failures */_a) { /* ignore LRU failures */ }
}
function clearCachedFlagsAndVariants(appKey, environment, contextKey, maxCacheKeys) {
    if (contextKey === void 0) { contextKey = ''; }
    if (!canUseStorage)
        return;
    try {
        var bodyScopes = [contextKey, "v3:evaluated:".concat(contextKey), "v3:variants:".concat(contextKey)];
        var bodyKeys = bodyScopes.flatMap(function (scope) { return [
            getCacheKey(appKey, environment, scope), getVariantsCacheKey(appKey, environment, scope),
        ]; });
        bodyKeys.forEach(function (key) { return localStorage.removeItem(key); });
        localStorage.removeItem(getRevisionCacheKey(appKey, environment));
        for (var _i = 0, _a = ['variants', 'evaluated']; _i < _a.length; _i++) {
            var mode = _a[_i];
            localStorage.removeItem(getRevisionCacheKey(appKey, environment, "v2:".concat(mode, ":").concat(contextKey)));
        }
        removeCacheKeysFromLruIndex(bodyKeys, maxCacheKeys);
    }
    catch ( /* ignore */_b) { /* ignore */ }
}
function readCachedRevision(appKey, environment, scope) {
    if (!canUseStorage)
        return null;
    try {
        return localStorage.getItem(getRevisionCacheKey(appKey, environment, scope));
    }
    catch (_a) {
        return null;
    }
}
function writeCachedRevision(appKey, environment, revision, scope) {
    if (!canUseStorage)
        return;
    try {
        localStorage.setItem(getRevisionCacheKey(appKey, environment, scope), revision);
    }
    catch ( /* storage full or unavailable */_a) { /* storage full or unavailable */ }
}
function variantDefsToFlags(defs) {
    var _a;
    var out = {};
    for (var _i = 0, _b = Object.keys(defs); _i < _b.length; _i++) {
        var key = _b[_i];
        out[key] = ((_a = defs[key]) === null || _a === void 0 ? void 0 : _a.enabled) === true;
    }
    return out;
}
function readCachedFlags(appKey, environment, contextKey, maxCacheKeys) {
    if (contextKey === void 0) { contextKey = ''; }
    if (!canUseStorage)
        return null;
    try {
        var key = getCacheKey(appKey, environment, contextKey);
        var raw = localStorage.getItem(key);
        var parsed = raw ? JSON.parse(raw) : null;
        if (raw != null && parsed != null) {
            touchCacheKey(key, maxCacheKeys);
        }
        return parsed;
    }
    catch (_a) {
        return null;
    }
}
function writeCachedFlags(appKey, environment, flags, contextKey, maxCacheKeys) {
    if (contextKey === void 0) { contextKey = ''; }
    if (!canUseStorage)
        return;
    try {
        var key = getCacheKey(appKey, environment, contextKey);
        var variantsKey = getVariantsCacheKey(appKey, environment, contextKey);
        localStorage.setItem(key, JSON.stringify(flags));
        touchCacheKey(key, maxCacheKeys);
        enforceMaxCacheKeys([key, variantsKey], maxCacheKeys);
    }
    catch ( /* storage full or unavailable */_a) { /* storage full or unavailable */ }
}
function readCachedVariants(appKey, environment, contextKey, maxCacheKeys) {
    if (contextKey === void 0) { contextKey = ''; }
    if (!canUseStorage)
        return null;
    try {
        var key = getVariantsCacheKey(appKey, environment, contextKey);
        var raw = localStorage.getItem(key);
        var parsed = raw ? JSON.parse(raw) : null;
        if (raw != null && parsed != null) {
            touchCacheKey(key, maxCacheKeys);
        }
        return parsed;
    }
    catch (_a) {
        return null;
    }
}
function writeCachedVariants(appKey, environment, variants, contextKey, maxCacheKeys) {
    if (contextKey === void 0) { contextKey = ''; }
    if (!canUseStorage)
        return;
    try {
        var key = getVariantsCacheKey(appKey, environment, contextKey);
        var flagsKey = getCacheKey(appKey, environment, contextKey);
        localStorage.setItem(key, JSON.stringify(variants));
        touchCacheKey(key, maxCacheKeys);
        enforceMaxCacheKeys([flagsKey, key], maxCacheKeys);
    }
    catch ( /* storage full or unavailable */_a) { /* storage full or unavailable */ }
}
var Toggly = /** @class */ (function () {
    function Toggly(config) {
        var _this = this;
        this._config = {
            baseURI: 'https://definitions.toggly.io',
            verifySignatures: false,
            showFeatureDuringEvaluation: false,
            hooks: []
        };
        this._features = null;
        /** Evaluated-signed defs when enableVariants (entity gates + per-call context). */
        this._entityEvaluatedFeatures = null;
        /** Avoid skipping entity-rail fetch when variant flags were hydrated from cache. */
        this._entityEvaluatedFeaturesSynced = false;
        this._entityEvaluatedFeaturesLoadPromise = null;
        this._variants = null;
        this._loadingFeatures = false;
        this._hookExecutor = new HookExecutor();
        this._featuresRefreshListeners = new Set();
        this._localGates = [];
        this._localGateIndex = new Map();
        this._localGatesChangedListeners = new Set();
        this._groups = [];
        this._claims = {};
        this._generation = 0;
        this._disposed = false;
        this._isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
        this._ws = null;
        this._wsConnected = false;
        this._wsReconnectTimer = null;
        this._wsReconnectAttempt = 0;
        this._refreshDebounceTimer = null;
        this._cachedDefinitionsRevision = null;
        this._pendingDefinitionsPin = null;
        this._lastFallbackRefresh = 0;
        this._jwks = new togglySignedDefs.InMemoryJwksCache();
        this.shouldShowFeatureDuringEvaluation = false;
        this.setContext = function (context) { return __awaiter(_this, void 0, void 0, function () {
            var appKey, env, scope, generation;
            var _a, _b, _c, _d;
            return __generator(this, function (_e) {
                switch (_e.label) {
                    case 0:
                        if (this._disposed)
                            return [2 /*return*/];
                        this._generation++;
                        this._loadingFeatures = false;
                        this.stopWebSocket();
                        if (context.identity !== undefined) {
                            this._config.identity = context.identity || undefined;
                            if (context.instanceId === undefined)
                                this._config.instanceId = undefined;
                        }
                        if (context.instanceId !== undefined)
                            this._config.instanceId = context.instanceId.trim() || undefined;
                        if (context.groups !== undefined)
                            this._groups = __spreadArray([], context.groups);
                        if (context.claims !== undefined)
                            this._claims = __assign({}, context.claims);
                        this._cachedDefinitionsRevision = null;
                        this._pendingDefinitionsPin = null;
                        this._lastFallbackRefresh = 0;
                        this._entityEvaluatedFeatures = null;
                        this._entityEvaluatedFeaturesSynced = false;
                        this._entityEvaluatedFeaturesLoadPromise = null;
                        appKey = (_a = this._config.appKey) !== null && _a !== void 0 ? _a : '';
                        env = (_b = this._config.environment) !== null && _b !== void 0 ? _b : 'Production';
                        scope = this._bodyCacheKey();
                        this._variants = this._canPersist && this._config.enableVariants
                            ? readCachedVariants(appKey, env, scope, this._config.maxCacheKeys)
                            : null;
                        if (this._variants) {
                            this._features = variantDefsToFlags(this._variants);
                        }
                        else {
                            this._features = this._canPersist
                                ? readCachedFlags(appKey, env, scope, this._config.maxCacheKeys)
                                : null;
                            (_c = this._features) !== null && _c !== void 0 ? _c : (this._features = __assign({}, this._config.featureDefaults));
                        }
                        (_d = this._telemetry) === null || _d === void 0 ? void 0 : _d.setContext({ instanceId: this._config.instanceId, identity: this._config.identity });
                        generation = this._generation;
                        this.notifyFeaturesRefresh();
                        if (generation !== this._generation || this._disposed)
                            return [2 /*return*/];
                        // Failure retains this context and its scoped cache/defaults, never the previous user.
                        return [4 /*yield*/, this._loadFeatures(true, { strict: true })];
                    case 1:
                        // Failure retains this context and its scoped cache/defaults, never the previous user.
                        _e.sent();
                        return [2 /*return*/];
                }
            });
        }); };
        this._loadFeatures = function (forceRefresh, options) {
            if (forceRefresh === void 0) { forceRefresh = false; }
            return __awaiter(_this, void 0, void 0, function () {
                var generation, appKey, env, now, isInitialLoad, contextKey, url, pin, fetchUrl, loaded, entityLoaded, parsedDefs, defs, error_1, recovered;
                var _this = this;
                var _a, _b, _c, _d;
                return __generator(this, function (_e) {
                    switch (_e.label) {
                        case 0:
                            if (this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            generation = this._generation;
                            if (!this._loadingFeatures) return [3 /*break*/, 2];
                            return [4 /*yield*/, new Promise(function (resolve) {
                                    var checkIfApiCallFinished = function () {
                                        if (!_this._loadingFeatures || generation !== _this._generation || _this._disposed) {
                                            resolve();
                                        }
                                        else {
                                            setTimeout(checkIfApiCallFinished, 100);
                                        }
                                    };
                                    checkIfApiCallFinished();
                                })];
                        case 1:
                            _e.sent();
                            _e.label = 2;
                        case 2:
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            appKey = (_a = this._config.appKey) !== null && _a !== void 0 ? _a : '';
                            env = (_b = this._config.environment) !== null && _b !== void 0 ? _b : 'Production';
                            if (!(this._features !== null && !forceRefresh)) return [3 /*break*/, 4];
                            return [4 /*yield*/, this._syncEntityEvaluatedFeaturesIfNeeded(generation, appKey, env, null)];
                        case 3:
                            _e.sent();
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()
                                    // When WebSocket is connected, throttle HTTP refreshes to fallback interval
                                ];
                            // When WebSocket is connected, throttle HTTP refreshes to fallback interval
                            if (this._wsConnected) {
                                now = Date.now();
                                if (now - this._lastFallbackRefresh < Toggly.FALLBACK_REFRESH_INTERVAL) {
                                    return [2 /*return*/, this._booleanFeatures()];
                                }
                                this._lastFallbackRefresh = now;
                            }
                            return [2 /*return*/, this._booleanFeatures()];
                        case 4:
                            this._loadingFeatures = true;
                            isInitialLoad = this._ws === null && !this._wsConnected;
                            contextKey = this._bodyCacheKey();
                            _e.label = 5;
                        case 5:
                            _e.trys.push([5, 16, 19, 20]);
                            url = this._buildDefinitionsUrl(this._config.enableVariants ? 'evaluated-variants-signed' : 'evaluated-signed', appKey, env).toString();
                            pin = this._pendingDefinitionsPin;
                            this._pendingDefinitionsPin = null;
                            fetchUrl = appendDefinitionsRevisionParam(url, pin);
                            return [4 /*yield*/, togglySignedDefs.fetchEvaluatedSignedDefinitions(fetchUrl, this._jwks, __assign(__assign({}, this._config), { baseURI: (_c = this._config.baseURI) !== null && _c !== void 0 ? _c : 'https://definitions.toggly.io' }), {
                                    revision: pin ? null : this._definitionsRevision,
                                    headers: buildDefinitionFetchHeaders(),
                                })];
                        case 6:
                            loaded = _e.sent();
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            if (!loaded.notModified) return [3 /*break*/, 10];
                            this._cacheDefinitionsRevision(stripEtagQuotes(loaded.revision));
                            if (isInitialLoad)
                                this.startWebSocket();
                            if (!this._config.enableVariants) return [3 /*break*/, 9];
                            return [4 /*yield*/, this._runEntityEvaluatedFeaturesLoad(generation, appKey, env, pin)];
                        case 7:
                            entityLoaded = _e.sent();
                            if (!(entityLoaded && this._features)) return [3 /*break*/, 9];
                            return [4 /*yield*/, this._hookExecutor.executeAfterRefresh(distExports.toBooleanDefinitions(this._features))];
                        case 8:
                            _e.sent();
                            this.notifyFeaturesRefresh();
                            _e.label = 9;
                        case 9: return [2 /*return*/, this._booleanFeatures()];
                        case 10:
                            parsedDefs = loaded.defs;
                            if (!this._config.enableVariants) return [3 /*break*/, 12];
                            defs = togglySignedDefs.asVariantDefsRecord(parsedDefs);
                            this._variants = defs;
                            this._features = variantDefsToFlags(defs);
                            if (this._features && this._canPersist) {
                                writeCachedVariants(appKey, env, defs, contextKey, this._config.maxCacheKeys);
                                writeCachedFlags(appKey, env, this._features, contextKey, this._config.maxCacheKeys);
                            }
                            return [4 /*yield*/, this._runEntityEvaluatedFeaturesLoad(generation, appKey, env, pin)];
                        case 11:
                            _e.sent();
                            return [3 /*break*/, 13];
                        case 12:
                            this._variants = null;
                            this._entityEvaluatedFeatures = null;
                            this._features = (parsedDefs !== null && parsedDefs !== void 0 ? parsedDefs : {});
                            if (this._features && this._canPersist) {
                                writeCachedFlags(appKey, env, this._features, contextKey, this._config.maxCacheKeys);
                            }
                            _e.label = 13;
                        case 13:
                            this._cacheDefinitionsRevision(stripEtagQuotes(loaded.revision));
                            if (!this._features) return [3 /*break*/, 15];
                            return [4 /*yield*/, this._hookExecutor.executeAfterRefresh(distExports.toBooleanDefinitions(this._features))];
                        case 14:
                            _e.sent();
                            _e.label = 15;
                        case 15:
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            this.notifyFeaturesRefresh();
                            return [3 /*break*/, 20];
                        case 16:
                            error_1 = _e.sent();
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            this._reportError('Error fetching feature flags', error_1);
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            recovered = togglySignedDefs.resolveEvaluatedFetchErrorState({
                                enableVariants: !!this._config.enableVariants,
                                featuresAlreadyLoaded: this._features !== null,
                                readVariants: function () {
                                    return _this._canPersist
                                        ? readCachedVariants(appKey, env, contextKey, _this._config.maxCacheKeys)
                                        : null;
                                },
                                readFlags: function () {
                                    return _this._canPersist
                                        ? readCachedFlags(appKey, env, contextKey, _this._config.maxCacheKeys)
                                        : null;
                                },
                                defaults: (_d = this._config.featureDefaults) !== null && _d !== void 0 ? _d : {},
                                variantsToFlags: variantDefsToFlags,
                            });
                            if (recovered) {
                                this._variants = recovered.variants;
                                this._features = recovered.features;
                            }
                            if (options === null || options === void 0 ? void 0 : options.strict) {
                                throw error_1;
                            }
                            console.warn('Toggly --- Using cached/default features as features could not be loaded from the Toggly API');
                            if (!this._features) return [3 /*break*/, 18];
                            return [4 /*yield*/, this._hookExecutor.executeAfterRefresh(distExports.toBooleanDefinitions(this._features))];
                        case 17:
                            _e.sent();
                            _e.label = 18;
                        case 18:
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            this.notifyFeaturesRefresh();
                            return [3 /*break*/, 20];
                        case 19:
                            if (generation === this._generation)
                                this._loadingFeatures = false;
                            return [7 /*endfinally*/];
                        case 20:
                            // Start WebSocket live updates after initial feature load
                            if (generation !== this._generation || this._disposed)
                                return [2 /*return*/, this._booleanFeatures()];
                            if (isInitialLoad) {
                                this.startWebSocket();
                            }
                            return [2 /*return*/, this._features ? distExports.toBooleanDefinitions(this._features) : null];
                    }
                });
            });
        };
        this._featuresLoaded = function () { return __awaiter(_this, void 0, void 0, function () {
            var generation, appKey, env;
            var _a, _b;
            return __generator(this, function (_c) {
                switch (_c.label) {
                    case 0:
                        if (!this._features) return [3 /*break*/, 2];
                        generation = this._generation;
                        appKey = (_a = this._config.appKey) !== null && _a !== void 0 ? _a : '';
                        env = (_b = this._config.environment) !== null && _b !== void 0 ? _b : 'Production';
                        return [4 /*yield*/, this._syncEntityEvaluatedFeaturesIfNeeded(generation, appKey, env, null)];
                    case 1:
                        _c.sent();
                        if (this._generation !== generation || this._disposed) {
                            return [2 /*return*/, this._booleanFeatures()];
                        }
                        return [2 /*return*/, distExports.toBooleanDefinitions(this._features)];
                    case 2: return [4 /*yield*/, this._loadFeatures()];
                    case 3: return [2 /*return*/, _c.sent()];
                }
            });
        }); };
        this._evaluateFeatureGate = function (gate, requirement, negate, context, kind, snapshot) {
            if (requirement === void 0) { requirement = 'all'; }
            if (negate === void 0) { negate = false; }
            return __awaiter(_this, void 0, void 0, function () {
                var captured, entityContext;
                var _this = this;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            if (!!snapshot) return [3 /*break*/, 2];
                            return [4 /*yield*/, this._featuresLoaded()];
                        case 1:
                            _a.sent();
                            snapshot = this._captureEvaluation();
                            _a.label = 2;
                        case 2:
                            captured = snapshot;
                            entityContext = distExports.normalizeEntityContext(context, kind);
                            return [2 /*return*/, distExports.evaluateStoredFeatureKeys(captured.features, gate.map(String), requirement === 'any' ? 'any' : 'all', negate, function (key) { return _this._getEffectiveFlagValue(key, entityContext, captured); })];
                    }
                });
            });
        };
        this.evaluateFeatureGate = function (featureKeys, requirement, negate, context, kind) {
            if (requirement === void 0) { requirement = 'all'; }
            if (negate === void 0) { negate = false; }
            return __awaiter(_this, void 0, void 0, function () {
                var snapshot, dataMap, result;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0: return [4 /*yield*/, this._featuresLoaded()];
                        case 1:
                            _a.sent();
                            snapshot = this._captureEvaluation();
                            if (!(featureKeys.length > 0)) return [3 /*break*/, 5];
                            return [4 /*yield*/, this._hookExecutor.executeBeforeEvaluation(featureKeys[0])];
                        case 2:
                            dataMap = _a.sent();
                            return [4 /*yield*/, this._evaluateFeatureGate(featureKeys, requirement, negate, context, kind, snapshot)];
                        case 3:
                            result = _a.sent();
                            return [4 /*yield*/, this._hookExecutor.executeAfterEvaluation(featureKeys[0], dataMap, result)];
                        case 4:
                            _a.sent();
                            return [2 /*return*/, result];
                        case 5: return [2 /*return*/, this._evaluateFeatureGate(featureKeys, requirement, negate, context, kind, snapshot)];
                    }
                });
            });
        };
        this.isFeatureOn = function (featureKey, context, kind) { return __awaiter(_this, void 0, void 0, function () { return __generator(this, function (_a) {
            return [2 /*return*/, this.evaluateFeatureGate([featureKey], 'all', false, context, kind)];
        }); }); };
        this.isFeatureOff = function (featureKey, context, kind) { return __awaiter(_this, void 0, void 0, function () { return __generator(this, function (_a) {
            return [2 /*return*/, this.evaluateFeatureGate([featureKey], 'all', true, context, kind)];
        }); }); };
        this.registerContext = function (kind, mapper) {
            distExports.registerContext(kind, mapper);
        };
        /**
         * Resolve one typed flag value (OPS-2102).
         *
         * - Not enabled → `null`.
         * - Declared `valueType` (from the evaluated envelope; legacy catalogs omit
         *   it) mismatching `decode`'s own type soft-nulls instead of throwing.
         * - Source value: the evaluated envelope's `value`, else its
         *   `configurationValue`, else the assigned variant's `configurationValue`.
         */
        this._resolveTypedValue = function (featureKey, decode, context, kind) { return __awaiter(_this, void 0, void 0, function () {
            var enabled, snapshot, definition, carrier, declaredValueType, sourceValue, variantEntry;
            var _a, _b, _c, _d, _e, _f;
            return __generator(this, function (_g) {
                switch (_g.label) {
                    case 0: return [4 /*yield*/, this.isFeatureOn(featureKey, context, kind)];
                    case 1:
                        enabled = _g.sent();
                        if (!enabled) {
                            return [2 /*return*/, null];
                        }
                        snapshot = this._captureEvaluation();
                        definition = this._entityEvaluatedFeatures && featureKey in this._entityEvaluatedFeatures
                            ? this._entityEvaluatedFeatures[featureKey]
                            : (_a = snapshot.features) === null || _a === void 0 ? void 0 : _a[featureKey];
                        carrier = definition !== null && typeof definition === 'object'
                            ? definition
                            : undefined;
                        declaredValueType = (_e = (_b = carrier === null || carrier === void 0 ? void 0 : carrier['valueType']) !== null && _b !== void 0 ? _b : (_d = (_c = snapshot.variants) === null || _c === void 0 ? void 0 : _c[featureKey]) === null || _d === void 0 ? void 0 : _d.valueType) !== null && _e !== void 0 ? _e : null;
                        if (carrier) {
                            sourceValue =
                                carrier['value'] === undefined
                                    ? carrier['configurationValue']
                                    : carrier['value'];
                        }
                        else {
                            variantEntry = (_f = snapshot.variants) === null || _f === void 0 ? void 0 : _f[featureKey];
                            sourceValue =
                                (variantEntry === null || variantEntry === void 0 ? void 0 : variantEntry.value) === undefined
                                    ? variantEntry === null || variantEntry === void 0 ? void 0 : variantEntry.configurationValue
                                    : variantEntry.value;
                        }
                        return [2 /*return*/, decode(sourceValue, declaredValueType)];
                }
            });
        }); };
        /** Typed getter for `string` flag values. Returns `null` when disabled, unset, or mistyped. */
        this.getStringValue = function (featureKey, context, kind) { return _this._resolveTypedValue(featureKey, decodeStringValue, context, kind); };
        /** Typed getter for `number` flag values. Returns `null` when disabled, unset, or mistyped. */
        this.getNumberValue = function (featureKey, context, kind) { return _this._resolveTypedValue(featureKey, decodeNumberValue, context, kind); };
        /** Typed getter for `json` flag values (object/array). Returns `null` when disabled, unset, or mistyped. */
        this.getJsonValue = function (featureKey, context, kind) { return _this._resolveTypedValue(featureKey, decodeJsonValue, context, kind); };
        /** Typed getter for `datetime` flag values, decoded to a `Date`. Returns `null` when disabled, unset, or mistyped. */
        this.getDateTimeValue = function (featureKey, context, kind) { return _this._resolveTypedValue(featureKey, decodeDateTimeValue, context, kind); };
        this.startWebSocket = function () {
            var _a;
            if (_this._disposed || !_this._config.appKey) {
                return;
            }
            if (_this._config.enableLiveUpdates === false) {
                return;
            }
            _this.stopWebSocket();
            var wsUrl = buildWebSocketUrl((_a = _this._config.baseURI) !== null && _a !== void 0 ? _a : 'https://definitions.toggly.io', _this._config.appKey, _this._definitionsRevision);
            var ws = new WebSocket(wsUrl);
            var generation = _this._generation;
            var current = function () { return !_this._disposed && generation === _this._generation && _this._ws === ws; };
            ws.onopen = function () {
                if (!current())
                    return;
                _this._wsConnected = true;
                _this._wsReconnectAttempt = 0;
                _this._lastFallbackRefresh = Date.now();
            };
            ws.onmessage = function (event) {
                if (!current())
                    return;
                var data = event.data;
                if (typeof data === 'string') {
                    if (data === 'update' || data === 'flags-updated') {
                        _this._scheduleDebouncedRefresh();
                        return;
                    }
                    try {
                        var message = JSON.parse(data);
                        if (message.type === 'ping') {
                            return;
                        }
                        if (message.type === 'sync') {
                            _this._handleWsSyncMessage(message);
                            return;
                        }
                        if (message.type === 'flags-updated' || message.type === 'update' || message.type === 'signing-key-updated') {
                            _this._handleWsUpdateMessage(message);
                        }
                    }
                    catch (e) {
                        // Unrecognized message, ignore
                    }
                }
            };
            ws.onclose = function () {
                if (!current())
                    return;
                _this._wsConnected = false;
                _this._ws = null;
                var delay = getNextReconnectDelayMs(_this._wsReconnectAttempt);
                _this._wsReconnectAttempt += 1;
                _this._wsReconnectTimer = setTimeout(function () {
                    if (_this._disposed || generation !== _this._generation)
                        return;
                    _this.startWebSocket();
                }, delay);
            };
            ws.onerror = function (error) {
                if (!current())
                    return;
                console.error('[Toggly] WebSocket error:', error);
            };
            _this._ws = ws;
        };
        this.stopWebSocket = function () {
            if (_this._wsReconnectTimer) {
                clearTimeout(_this._wsReconnectTimer);
                _this._wsReconnectTimer = null;
            }
            if (_this._refreshDebounceTimer) {
                clearTimeout(_this._refreshDebounceTimer);
                _this._refreshDebounceTimer = null;
            }
            if (_this._ws) {
                _this._ws.onopen = null;
                _this._ws.onmessage = null;
                _this._ws.onclose = null;
                _this._ws.onerror = null;
                _this._ws.close();
                _this._ws = null;
            }
            _this._wsConnected = false;
        };
        /**
         * Force-refresh features from the API (bypasses the loaded cache).
         * Used by WebSocket handlers to pull fresh definitions on update signals.
         */
        this._refreshFeatures = function () { return __awaiter(_this, void 0, void 0, function () {
            var generation;
            var _a, _b;
            return __generator(this, function (_c) {
                switch (_c.label) {
                    case 0:
                        generation = this._generation;
                        return [4 /*yield*/, this._loadFeatures(true)];
                    case 1:
                        _c.sent();
                        if (generation !== this._generation || this._disposed)
                            return [2 /*return*/];
                        if (this._features && this._canPersist) {
                            writeCachedFlags((_a = this._config.appKey) !== null && _a !== void 0 ? _a : '', (_b = this._config.environment) !== null && _b !== void 0 ? _b : 'Production', this._features, this._bodyCacheKey(), this._config.maxCacheKeys);
                        }
                        return [2 /*return*/];
                }
            });
        }); };
        this._applyInitialDefaults(config);
        this._initializeConfiguredState(config);
        this._seedCachedFeatures();
    }
    Object.defineProperty(Toggly.prototype, "lastError", {
        get: function () {
            return this._lastError;
        },
        enumerable: false,
        configurable: true
    });
    Toggly.prototype._reportError = function (message, error) {
        var _a, _b;
        this._lastError = message;
        (_b = (_a = this._config).onError) === null || _b === void 0 ? void 0 : _b.call(_a, message, error);
    };
    Toggly.prototype._applyInitialDefaults = function (config) {
        if (!config.appKey) {
            this._applyFeatureDefaults(config);
            return;
        }
        this._applyDefaultEnvironment(config);
    };
    Toggly.prototype._applyFeatureDefaults = function (config) {
        if (config.featureDefaults) {
            this._features = config.featureDefaults;
            console.warn('Toggly --- Using feature defaults as no application key provided when initializing the Toggly');
            return;
        }
        console.warn('Toggly --- A valid application key is required to connect to your Toggly.io application for evaluating your features.');
    };
    Toggly.prototype._applyDefaultEnvironment = function (config) {
        if (config.environment)
            return;
        config.environment = 'Production';
        console.warn('Toggly --- Using Production environment as no environment provided when initializing the Toggly');
    };
    Toggly.prototype._initializeConfiguredState = function (config) {
        var _this = this;
        var _a, _b;
        this._config = __assign(__assign(__assign({}, this._config), config), { instanceId: ((_a = config.instanceId) === null || _a === void 0 ? void 0 : _a.trim()) || undefined });
        this.shouldShowFeatureDuringEvaluation = this._config.showFeatureDuringEvaluation;
        (_b = this._config.hooks) === null || _b === void 0 ? void 0 : _b.forEach(function (hook) { return _this._hookExecutor.addHook(hook); });
        if (this._config.localGates)
            this.setLocalGates(this._config.localGates);
        this._groups = this._config.groups ? __spreadArray([], this._config.groups) : [];
        this._claims = this._config.claims ? __assign({}, this._config.claims) : {};
    };
    Toggly.prototype._seedCachedFeatures = function () {
        var _a;
        if (this._features !== null || !this._canPersist || !this._config.appKey)
            return;
        var appKey = this._config.appKey;
        var env = (_a = this._config.environment) !== null && _a !== void 0 ? _a : 'Production';
        var contextKey = this._bodyCacheKey();
        if (this._config.enableVariants) {
            var variants = readCachedVariants(appKey, env, contextKey, this._config.maxCacheKeys);
            if (variants) {
                this._variants = variants;
                this._features = variantDefsToFlags(variants);
            }
        }
        if (this._features !== null)
            return;
        var flags = readCachedFlags(appKey, env, contextKey, this._config.maxCacheKeys);
        if (flags)
            this._features = flags;
    };
    Toggly.prototype._ensureTelemetry = function () {
        var _this = this;
        if (!this._disposed && !this._telemetry && this._isBrowser && this._config.appKey && this._config.enableTelemetry !== false) {
            this._telemetry = togglyClientTelemetry.createTelemetryReporter({
                appKey: this._config.appKey,
                identity: this._config.identity,
                instanceId: this._config.instanceId,
                environment: this._config.environment,
                metricsBaseUrl: this._config.metricsBaseUrl,
                telemetryFlushIntervalMs: this._config.telemetryFlushIntervalMs,
                onDiagnostic: function (diagnostic) { return _this._reportError("Toggly telemetry: ".concat(diagnostic)); },
            });
            this._detachTelemetry = browser.attachBrowserLifecycle(this._telemetry);
        }
        return this._telemetry;
    };
    Object.defineProperty(Toggly.prototype, "_definitionsRevision", {
        get: function () {
            var _a;
            if (this._cachedDefinitionsRevision) {
                return this._cachedDefinitionsRevision;
            }
            if (!this._canPersist || !this._config.appKey) {
                return null;
            }
            var appKey = this._config.appKey;
            var env = (_a = this._config.environment) !== null && _a !== void 0 ? _a : 'Production';
            var scope = this._bodyCacheKey();
            if (readCachedFlags(appKey, env, scope) === null ||
                (this._config.enableVariants && readCachedVariants(appKey, env, scope) === null))
                return null;
            return readCachedRevision(appKey, env, this._revisionScope());
        },
        enumerable: false,
        configurable: true
    });
    Toggly.prototype._cacheDefinitionsRevision = function (revision) {
        var _a;
        if (!revision || !this._config.appKey) {
            return;
        }
        this._cachedDefinitionsRevision = revision;
        if (this._canPersist) {
            var appKey = this._config.appKey;
            var env = (_a = this._config.environment) !== null && _a !== void 0 ? _a : 'Production';
            var scope = this._bodyCacheKey();
            // Another live owner can evict our persisted snapshot while memory remains valid.
            if (readCachedFlags(appKey, env, scope) === null ||
                (this._config.enableVariants && readCachedVariants(appKey, env, scope) === null))
                return;
            writeCachedRevision(appKey, env, revision, this._revisionScope());
        }
    };
    Toggly.prototype._scheduleDebouncedRefresh = function (forceJwksRefresh) {
        var _this = this;
        if (forceJwksRefresh === void 0) { forceJwksRefresh = false; }
        if (this._refreshDebounceTimer) {
            clearTimeout(this._refreshDebounceTimer);
        }
        var generation = this._generation;
        this._refreshDebounceTimer = setTimeout(function () {
            if (_this._disposed || generation !== _this._generation)
                return;
            _this._refreshDebounceTimer = null;
            if (forceJwksRefresh) {
                _this._cachedDefinitionsRevision = null;
                if (_this._config.verifySignatures) {
                    _this._jwks.clear();
                }
            }
            void _this._refreshFeatures();
        }, REFRESH_DEBOUNCE_MS);
    };
    Toggly.prototype._handleWsSyncMessage = function (message) {
        var previousRevision = this._definitionsRevision;
        if (shouldFetchOnSync(message, previousRevision)) {
            // Do not cache WS etag before HTTP confirms — avoids conditional 304 with stale defs.
            this._scheduleDebouncedRefresh();
            return;
        }
        if (message.etag) {
            this._cacheDefinitionsRevision(message.etag);
        }
    };
    Toggly.prototype._beginPinnedDefinitionsRefresh = function (pin) {
        this._pendingDefinitionsPin = pin;
        this._cachedDefinitionsRevision = null;
        this._scheduleDebouncedRefresh();
    };
    Toggly.prototype._handleWsUpdateMessage = function (message) {
        var _this = this;
        applyFlagsUpdatedPlan(planFlagsUpdatedRefresh(message, this._definitionsRevision), message, {
            refreshJwks: function () { return _this._scheduleDebouncedRefresh(true); },
            refreshPinned: function (pin) { return _this._beginPinnedDefinitionsRefresh(pin); },
            cacheEtagIfPresent: function (etag) { return _this._cacheDefinitionsRevision(etag); },
        });
    };
    Object.defineProperty(Toggly.prototype, "_canPersist", {
        get: function () {
            return this._config.persistCache !== false && canUseStorage;
        },
        enumerable: false,
        configurable: true
    });
    Toggly.prototype._getEvaluationContext = function () {
        return {
            identity: this._config.identity || undefined,
            groups: this._groups.length ? __spreadArray([], this._groups) : undefined,
            claims: Object.keys(this._claims).length ? __assign({}, this._claims) : undefined,
        };
    };
    Toggly.prototype._contextCacheKey = function () {
        var _a, _b, _c, _d;
        if (this._config.instanceId)
            return "i:".concat(encodeURIComponent(this._config.instanceId));
        var context = this._getEvaluationContext();
        if (!context.groups && !context.claims && !((_a = context.identity) === null || _a === void 0 ? void 0 : _a.includes('|')))
            return distExports.evaluationContextCacheKey(context);
        var groups = __spreadArray([], ((_b = context.groups) !== null && _b !== void 0 ? _b : [])).sort(function (left, right) {
            if (left === right)
                return 0;
            return left < right ? -1 : 1;
        });
        var claims = Object.entries((_c = distExports.normalizeEvaluationClaims(context.claims)) !== null && _c !== void 0 ? _c : {})
            .sort(function (_a, _b) {
            var left = _a[0];
            var right = _b[0];
            return left.localeCompare(right);
        });
        return "v2:".concat(encodeURIComponent(JSON.stringify([(_d = context.identity) !== null && _d !== void 0 ? _d : '', groups, claims])));
    };
    Toggly.prototype._bodyCacheKey = function () {
        // Legacy bodies were shared across modes and cannot validate a scoped revision.
        return "v3:".concat(this._config.enableVariants ? 'variants' : 'evaluated', ":").concat(this._contextCacheKey());
    };
    Toggly.prototype._revisionScope = function () {
        return "v2:".concat(this._config.enableVariants ? 'variants' : 'evaluated', ":").concat(this._contextCacheKey());
    };
    Toggly.prototype._buildDefinitionsUrl = function (endpoint, appKey, env) {
        var _a;
        var parsed = new URL((_a = this._config.baseURI) !== null && _a !== void 0 ? _a : 'https://definitions.toggly.io');
        parsed.pathname = "".concat(parsed.pathname.replace(/\/$/, ''), "/").concat(endpoint, "/").concat(appKey, "/").concat(env);
        parsed.searchParams.delete('i');
        var mode = endpoint === 'evaluated-variants-signed' ? 'variants' : 'evaluated';
        if (this._config.instanceId) {
            var keys_2 = [];
            parsed.searchParams.forEach(function (_value, key) { return keys_2.push(key); });
            for (var _i = 0, keys_1 = keys_2; _i < keys_1.length; _i++) {
                var key = keys_1[_i];
                if (key === 'u' || key === 'userId' || key === 'g' || key.startsWith('claim.')) {
                    parsed.searchParams.delete(key);
                }
            }
            parsed.searchParams.set('i', this._config.instanceId);
        }
        else {
            distExports.appendEvaluationContext(parsed, this._getEvaluationContext(), mode);
        }
        return parsed;
    };
    Toggly.prototype._entityRailRevision = function (pin) {
        if (pin)
            return null;
        if (!this._entityEvaluatedFeatures)
            return null;
        return this._definitionsRevision;
    };
    Toggly.prototype._loadEntityEvaluatedFeatures = function (generation, appKey, env, pin) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function () {
            var fetchUrl, previousEntityDefs, loaded, error_2;
            return __generator(this, function (_c) {
                switch (_c.label) {
                    case 0:
                        if (!this._config.enableVariants || !this._config.appKey) {
                            this._entityEvaluatedFeatures = null;
                            return [2 /*return*/, false];
                        }
                        fetchUrl = appendDefinitionsRevisionParam(this._buildDefinitionsUrl('evaluated-signed', appKey, env).toString(), pin);
                        previousEntityDefs = this._entityEvaluatedFeatures;
                        _c.label = 1;
                    case 1:
                        _c.trys.push([1, 3, , 4]);
                        return [4 /*yield*/, togglySignedDefs.fetchEvaluatedSignedDefinitions(fetchUrl, this._jwks, __assign(__assign({}, this._config), { baseURI: (_a = this._config.baseURI) !== null && _a !== void 0 ? _a : 'https://definitions.toggly.io' }), {
                                // Do not reuse the variants etag until entity defs were loaded once.
                                revision: this._entityRailRevision(pin),
                                headers: buildDefinitionFetchHeaders(),
                            })];
                    case 2:
                        loaded = _c.sent();
                        if (generation !== this._generation || this._disposed)
                            return [2 /*return*/, false];
                        if (loaded.notModified) {
                            return [2 /*return*/, this._entityEvaluatedFeatures !== null];
                        }
                        this._entityEvaluatedFeatures = ((_b = loaded.defs) !== null && _b !== void 0 ? _b : {});
                        return [2 /*return*/, true];
                    case 3:
                        error_2 = _c.sent();
                        if (generation === this._generation && !this._disposed) {
                            this._entityEvaluatedFeatures = previousEntityDefs;
                            this._reportError('Error fetching entity-evaluated features', error_2);
                        }
                        return [2 /*return*/, false];
                    case 4: return [2 /*return*/];
                }
            });
        });
    };
    Toggly.prototype._runEntityEvaluatedFeaturesLoad = function (generation, appKey, env, pin) {
        return __awaiter(this, void 0, void 0, function () {
            var loaded;
            return __generator(this, function (_a) {
                switch (_a.label) {
                    case 0: return [4 /*yield*/, this._loadEntityEvaluatedFeatures(generation, appKey, env, pin)];
                    case 1:
                        loaded = _a.sent();
                        if (loaded && generation === this._generation && !this._disposed) {
                            this._entityEvaluatedFeaturesSynced = true;
                        }
                        return [2 /*return*/, loaded];
                }
            });
        });
    };
    Toggly.prototype._syncEntityEvaluatedFeaturesIfNeeded = function (generation, appKey, env, pin) {
        return __awaiter(this, void 0, void 0, function () {
            return __generator(this, function (_a) {
                switch (_a.label) {
                    case 0:
                        if (!this._config.enableVariants ||
                            this._entityEvaluatedFeaturesSynced ||
                            generation !== this._generation ||
                            this._disposed) {
                            return [2 /*return*/];
                        }
                        if (!this._entityEvaluatedFeaturesLoadPromise) return [3 /*break*/, 2];
                        return [4 /*yield*/, this._entityEvaluatedFeaturesLoadPromise];
                    case 1:
                        _a.sent();
                        return [2 /*return*/];
                    case 2:
                        this._entityEvaluatedFeaturesLoadPromise = this._runEntityEvaluatedFeaturesLoad(generation, appKey, env, pin);
                        _a.label = 3;
                    case 3:
                        _a.trys.push([3, , 5, 6]);
                        return [4 /*yield*/, this._entityEvaluatedFeaturesLoadPromise];
                    case 4:
                        _a.sent();
                        return [3 /*break*/, 6];
                    case 5:
                        this._entityEvaluatedFeaturesLoadPromise = null;
                        return [7 /*endfinally*/];
                    case 6: return [2 /*return*/];
                }
            });
        });
    };
    Toggly.prototype._booleanFeatures = function () {
        return this._features ? distExports.toBooleanDefinitions(this._features) : null;
    };
    Toggly.prototype._captureEvaluation = function () {
        var _a;
        return { owner: this, features: this._features, variants: this._variants, recordCheck: (_a = this._ensureTelemetry()) === null || _a === void 0 ? void 0 : _a.captureCheck() };
    };
    Toggly.prototype._getEffectiveFlagValue = function (flagKey, entityContext, snapshot) {
        var _a, _b, _c, _d;
        if (snapshot === void 0) { snapshot = this._captureEvaluation(); }
        if (snapshot.owner !== this)
            return false;
        var variant = ((_b = (_a = snapshot.variants) === null || _a === void 0 ? void 0 : _a[flagKey]) === null || _b === void 0 ? void 0 : _b.variant) || 'enabled';
        var definition = this._entityEvaluatedFeatures && flagKey in this._entityEvaluatedFeatures
            ? this._entityEvaluatedFeatures[flagKey]
            : (_c = snapshot.features) === null || _c === void 0 ? void 0 : _c[flagKey];
        var remote = distExports.resolveEvaluatedDefinition(definition, entityContext);
        var enabled = applyLocalGate(remote, flagKey, this._localGates, this._localGateIndex);
        (_d = snapshot.recordCheck) === null || _d === void 0 ? void 0 : _d.call(snapshot, flagKey, enabled ? variant : 'disabled');
        return enabled;
    };
    /**
     * Current variant assignment for a feature (requires {@link TogglyOptions.enableVariants} and loaded data).
     */
    Toggly.prototype.getVariant = function (featureKey) {
        var _a;
        if (!this._config.enableVariants || !this._variants)
            return null;
        var snapshot = this._captureEvaluation();
        var entry = (_a = snapshot.variants) === null || _a === void 0 ? void 0 : _a[featureKey];
        var enabled = this._getEffectiveFlagValue(featureKey, undefined, snapshot);
        return enabled && (entry === null || entry === void 0 ? void 0 : entry.variant) ? { name: entry.variant, configurationValue: entry.configurationValue } : null;
    };
    /** @internal Silent projection for cached UI state or an already evaluated component gate. */
    Toggly.prototype._getVariantSnapshot = function (featureKey) {
        var _a;
        var entry = (_a = this._variants) === null || _a === void 0 ? void 0 : _a[featureKey];
        if (!this._config.enableVariants || !(entry === null || entry === void 0 ? void 0 : entry.variant) || !applyLocalGate(entry.enabled === true, featureKey, this._localGates, this._localGateIndex))
            return null;
        return { name: entry.variant, configurationValue: entry.configurationValue };
    };
    /**
     * Configuration payload for the assigned variant, if any.
     * Optional `isT` type guard soft-fails to null on mismatch.
     */
    Toggly.prototype.getVariantValue = function (featureKey, isT) {
        var variant = this.getVariant(featureKey);
        return decodeVariantValue(variant === null || variant === void 0 ? void 0 : variant.configurationValue, isT);
    };
    /**
     * Subscribe to feature (and variant) data updates after HTTP refresh or WebSocket-driven reload.
     * @returns Unsubscribe function.
     */
    Toggly.prototype.subscribeFeaturesRefresh = function (listener) {
        var _this = this;
        this._featuresRefreshListeners.add(listener);
        return function () {
            _this._featuresRefreshListeners.delete(listener);
        };
    };
    Toggly.prototype.notifyFeaturesRefresh = function () {
        this._featuresRefreshListeners.forEach(function (listener) {
            try {
                listener();
            }
            catch (e) {
                console.error('[Toggly] Error in features refresh listener:', e);
            }
        });
    };
    Toggly.prototype.setLocalGates = function (gates) {
        this._localGates = __spreadArray([], gates);
        this._localGateIndex = buildFlagGateIndex(this._localGates);
    };
    Toggly.prototype.notifyLocalGatesChanged = function () {
        this._localGatesChangedListeners.forEach(function (listener) {
            try {
                listener();
            }
            catch (e) {
                console.error('[Toggly] Error in local gates listener:', e);
            }
        });
    };
    Toggly.prototype.subscribeLocalGatesChanged = function (listener) {
        var _this = this;
        this._localGatesChangedListeners.add(listener);
        return function () {
            _this._localGatesChangedListeners.delete(listener);
        };
    };
    /**
     * Clear current identity-scoped flags/variants localStorage entries and update the LRU index.
     */
    Toggly.prototype.clearFeatureFlagsCache = function () {
        var _a;
        this._cachedDefinitionsRevision = null;
        if (!this._config.appKey || !this._canPersist) {
            this._features = null;
            this._variants = null;
            return;
        }
        clearCachedFlagsAndVariants(this._config.appKey, (_a = this._config.environment) !== null && _a !== void 0 ? _a : 'Production', this._contextCacheKey(), this._config.maxCacheKeys);
        this._features = null;
        this._variants = null;
    };
    /** Record explicit usage without evaluating a feature. */
    Toggly.prototype.recordUsage = function (featureKey, variant) {
        var _a;
        if (variant === void 0) { variant = 'enabled'; }
        (_a = this._ensureTelemetry()) === null || _a === void 0 ? void 0 : _a.recordUsage(featureKey, variant);
    };
    Toggly.prototype.use = function (featureKey, fn, variant) {
        if (variant === void 0) { variant = 'enabled'; }
        var reporter = this._ensureTelemetry();
        if (reporter)
            return reporter.use(featureKey, fn, variant);
        return togglyClientTelemetry.runFeatureUsageScope({ recordAttempt: function () { }, recordSuccessDuration: function () { }, recordFailure: function () { } }, fn);
    };
    /** Record a view without evaluating a feature. */
    Toggly.prototype.recordView = function (featureKey, variant) {
        var _a;
        if (variant === void 0) { variant = 'enabled'; }
        (_a = this._ensureTelemetry()) === null || _a === void 0 ? void 0 : _a.recordView(featureKey, variant);
    };
    Toggly.prototype.incrementCounter = function (metricKey, value) {
        var _a;
        if (value === void 0) { value = 1; }
        (_a = this._ensureTelemetry()) === null || _a === void 0 ? void 0 : _a.incrementCounter(metricKey, value);
    };
    Toggly.prototype.setGauge = function (metricKey, value) {
        var _a;
        (_a = this._ensureTelemetry()) === null || _a === void 0 ? void 0 : _a.setGauge(metricKey, value);
    };
    Toggly.prototype.flushTelemetry = function () {
        var _a, _b;
        return (_b = (_a = this._telemetry) === null || _a === void 0 ? void 0 : _a.flush()) !== null && _b !== void 0 ? _b : Promise.resolve();
    };
    /** Synchronously release resources and attempt one final telemetry flush. */
    Toggly.prototype.dispose = function () {
        var _a, _b;
        this._disposed = true;
        this._generation++;
        this._loadingFeatures = false;
        (_a = this._detachTelemetry) === null || _a === void 0 ? void 0 : _a.call(this);
        (_b = this._telemetry) === null || _b === void 0 ? void 0 : _b.dispose();
        this._detachTelemetry = undefined;
        this._telemetry = undefined;
        this.stopWebSocket();
        this._featuresRefreshListeners.clear();
        this._localGatesChangedListeners.clear();
    };
    /**
     * Add a hook dynamically
     */
    Toggly.prototype.addHook = function (hook) {
        this._hookExecutor.addHook(hook);
    };
    /**
     * Remove a hook by name
     * @returns true if hook was found and removed, false otherwise
     */
    Toggly.prototype.removeHook = function (name) {
        return this._hookExecutor.removeHook(name);
    };
    Toggly.FALLBACK_REFRESH_INTERVAL = 20 * 60 * 1000;
    return Toggly;
}());

function asCompatibleReactNode(node) {
    return node;
}
var Feature = /** @class */ (function (_super) {
    __extends(Feature, _super);
    function Feature(props) {
        var _this = _super.call(this, props) || this;
        _this.mounted = false;
        _this.evaluation = 0;
        _this.runGate = function () {
            var _a, _b;
            var gate = _this.buildGate();
            if (gate.length === 0 || !_this.context.toggly) {
                return;
            }
            var service = _this.context.toggly;
            var evaluation = ++_this.evaluation;
            void service
                .evaluateFeatureGate(gate, (_a = _this.props.requirement) !== null && _a !== void 0 ? _a : 'all', (_b = _this.props.negate) !== null && _b !== void 0 ? _b : false, _this.props.context, _this.props.contextKind)
                .then(function (isEnabled) {
                if (_this.mounted && _this.evaluation === evaluation && _this.context.toggly === service) {
                    _this.setState({ shouldShow: _this.applyVariantFilter(isEnabled) });
                }
            });
        };
        _this.state = { shouldShow: false };
        return _this;
    }
    Feature.prototype.buildGate = function () {
        var _a;
        var featureKeys = (_a = this.props.featureKeys) !== null && _a !== void 0 ? _a : [];
        return this.props.featureKey ? __spreadArray([this.props.featureKey], featureKeys) : __spreadArray([], featureKeys);
    };
    Feature.prototype.applyVariantFilter = function (isEnabled) {
        var _a = this.props, variant = _a.variant, featureKey = _a.featureKey;
        if (!isEnabled || variant == null || variant === '') {
            return isEnabled;
        }
        if (!featureKey) {
            return false;
        }
        var toggly = this.context.toggly;
        var assigned = (toggly === null || toggly === void 0 ? void 0 : toggly._getVariantSnapshot)
            ? toggly._getVariantSnapshot(featureKey)
            : toggly === null || toggly === void 0 ? void 0 : toggly.getVariant(featureKey);
        return (assigned === null || assigned === void 0 ? void 0 : assigned.name) === variant;
    };
    Feature.prototype.bindService = function () {
        var _a, _b, _c, _d;
        if (this.subscribedService === this.context.toggly)
            return;
        (_a = this.unsubscribeRefresh) === null || _a === void 0 ? void 0 : _a.call(this);
        (_b = this.unsubscribeLocalGates) === null || _b === void 0 ? void 0 : _b.call(this);
        this.subscribedService = this.context.toggly;
        this.unsubscribeRefresh = (_c = this.subscribedService) === null || _c === void 0 ? void 0 : _c.subscribeFeaturesRefresh(this.runGate);
        this.unsubscribeLocalGates = (_d = this.subscribedService) === null || _d === void 0 ? void 0 : _d.subscribeLocalGatesChanged(this.runGate);
    };
    Feature.prototype.componentDidMount = function () {
        var _a;
        this.mounted = true;
        this.bindService();
        if (this.buildGate().length === 0) {
            this.setState({ shouldShow: !((_a = this.props.negate) !== null && _a !== void 0 ? _a : false) });
            return;
        }
        this.runGate();
    };
    Feature.prototype.componentDidUpdate = function (prevProps) {
        var serviceChanged = this.subscribedService !== this.context.toggly;
        this.bindService();
        var gateChanged = prevProps.featureKey !== this.props.featureKey ||
            prevProps.featureKeys !== this.props.featureKeys;
        var contextChanged = prevProps.context !== this.props.context ||
            prevProps.contextKind !== this.props.contextKind;
        if (serviceChanged ||
            gateChanged ||
            contextChanged ||
            prevProps.requirement !== this.props.requirement ||
            prevProps.negate !== this.props.negate ||
            prevProps.variant !== this.props.variant) {
            this.runGate();
        }
    };
    Feature.prototype.componentWillUnmount = function () {
        var _a, _b;
        this.mounted = false;
        this.evaluation++;
        this.subscribedService = undefined;
        (_a = this.unsubscribeRefresh) === null || _a === void 0 ? void 0 : _a.call(this);
        (_b = this.unsubscribeLocalGates) === null || _b === void 0 ? void 0 : _b.call(this);
        this.unsubscribeRefresh = undefined;
        this.unsubscribeLocalGates = undefined;
    };
    Feature.prototype.render = function () {
        if (this.props.render) {
            return jsxRuntime.jsx(jsxRuntime.Fragment, { children: this.props.render(this.state.shouldShow) });
        }
        // Off path: prefer a separate <Feature negate>. `fallback` is deprecated.
        if (this.state.shouldShow) {
            return asCompatibleReactNode(this.props.children);
        }
        // Intentional: still honor deprecated `fallback` for one release. // NOSONAR typescript:S1874
        if (this.props.fallback != null) { // NOSONAR typescript:S1874
            if (typeof console !== 'undefined' && typeof console.warn === 'function') {
                console.warn('[Toggly] Feature `fallback` is deprecated. Use a separate <Feature negate> for the off path.');
            }
            return asCompatibleReactNode(this.props.fallback); // NOSONAR typescript:S1874
        }
        return null;
    };
    Feature.contextType = context;
    return Feature;
}(React.Component));

function createTogglyProvider(config) {
    return __awaiter(this, void 0, void 0, function () {
        var owner, mounts, generation, disposeIfReleased, scheduleDispose, TogglyProvider;
        return __generator(this, function (_a) {
            owner = new Toggly(config);
            mounts = 0;
            generation = 0;
            disposeIfReleased = function (released) {
                if (mounts === 0 && generation === released) {
                    owner === null || owner === void 0 ? void 0 : owner.dispose();
                    owner = undefined;
                }
            };
            scheduleDispose = function (released) {
                void Promise.resolve().then(function () { return disposeIfReleased(released); });
            };
            TogglyProvider = function (_a) {
                var children = _a.children;
                var _b = React.useState(owner), toggly = _b[0], setToggly = _b[1];
                React.useEffect(function () {
                    mounts++;
                    generation++;
                    owner !== null && owner !== void 0 ? owner : (owner = new Toggly(config));
                    setToggly(owner);
                    return function () {
                        mounts--;
                        // StrictMode immediately reattaches effects. Keep that owner alive,
                        // but dispose after the last actual unmount without adding a timer.
                        scheduleDispose(++generation);
                    };
                }, []);
                return jsxRuntime.jsx(Provider, __assign({ value: { toggly: toggly } }, { children: children }));
            };
            return [2 /*return*/, TogglyProvider];
        });
    });
}

/**
 * Subscribes to the current {@link VariantResult} for a feature when variants are enabled on the service.
 * Re-renders after feature definitions refresh (HTTP load or WebSocket update).
 */
function useVariant(featureKey) {
    var toggly = React.useContext(context).toggly;
    var _a = React.useState(function () { var _a; return (toggly === null || toggly === void 0 ? void 0 : toggly._getVariantSnapshot) ? toggly._getVariantSnapshot(featureKey) : (_a = toggly === null || toggly === void 0 ? void 0 : toggly.getVariant(featureKey)) !== null && _a !== void 0 ? _a : null; }), variant = _a[0], setVariant = _a[1];
    React.useEffect(function () {
        if (!toggly) {
            setVariant(null);
            return undefined;
        }
        var generation = 0;
        var sync = function () {
            var current = ++generation;
            var next = toggly.getVariant(featureKey);
            if (current === generation)
                setVariant(next);
        };
        var unsubRefresh = toggly.subscribeFeaturesRefresh(sync);
        var unsubLocalGates = toggly.subscribeLocalGatesChanged(sync);
        sync();
        return function () {
            generation++;
            unsubRefresh();
            unsubLocalGates();
        };
    }, [toggly, featureKey]);
    return variant;
}

function useTogglyService() {
    return React.useContext(context).toggly;
}
/**
 * Hook to check if a single feature flag is enabled.
 */
function useFeatureFlag(featureKey, options) {
    if (options === void 0) { options = {}; }
    return useFeatureGate(featureKey ? [featureKey] : [], __assign(__assign({}, options), { requirement: 'all' }));
}
/**
 * Hook to evaluate multiple feature keys as a gate.
 */
function useFeatureGate(featureKeys, options) {
    var _this = this;
    if (options === void 0) { options = {}; }
    var _a = options.requirement, requirement = _a === void 0 ? 'all' : _a, _b = options.negate, negate = _b === void 0 ? false : _b, _c = options.defaultValue, defaultValue = _c === void 0 ? false : _c, context = options.context, contextKind = options.contextKind;
    var toggly = useTogglyService();
    var evaluation = React.useRef(0);
    var _d = React.useState(defaultValue), isEnabled = _d[0], setIsEnabled = _d[1];
    var _e = React.useState(true), isLoading = _e[0], setIsLoading = _e[1];
    var keysKey = React.useMemo(function () { return featureKeys.join('\0'); }, [featureKeys]);
    var stableKeys = React.useMemo(function () { return __spreadArray([], featureKeys); }, [keysKey]);
    var evaluate = React.useCallback(function () { return __awaiter(_this, void 0, void 0, function () {
        var current, result;
        return __generator(this, function (_b) {
            switch (_b.label) {
                case 0:
                    current = ++evaluation.current;
                    if (!toggly) {
                        setIsEnabled(defaultValue);
                        setIsLoading(false);
                        return [2 /*return*/];
                    }
                    if (stableKeys.length === 0) {
                        setIsEnabled(!negate);
                        setIsLoading(false);
                        return [2 /*return*/];
                    }
                    setIsLoading(true);
                    _b.label = 1;
                case 1:
                    _b.trys.push([1, 3, 4, 5]);
                    return [4 /*yield*/, toggly.evaluateFeatureGate(stableKeys, requirement, negate, context, contextKind)];
                case 2:
                    result = _b.sent();
                    if (current === evaluation.current)
                        setIsEnabled(result);
                    return [3 /*break*/, 5];
                case 3:
                    _b.sent();
                    if (current === evaluation.current)
                        setIsEnabled(defaultValue);
                    return [3 /*break*/, 5];
                case 4:
                    if (current === evaluation.current)
                        setIsLoading(false);
                    return [7 /*endfinally*/];
                case 5: return [2 /*return*/];
            }
        });
    }); }, [toggly, stableKeys, keysKey, requirement, negate, defaultValue, context, contextKind]);
    React.useEffect(function () {
        void evaluate();
        return function () { evaluation.current++; };
    }, [evaluate]);
    React.useEffect(function () {
        if (!toggly || stableKeys.length === 0) {
            return;
        }
        var unsubRefresh = toggly.subscribeFeaturesRefresh(function () {
            void evaluate();
        });
        var unsubLocalGates = toggly.subscribeLocalGatesChanged(function () {
            void evaluate();
        });
        return function () {
            unsubRefresh();
            unsubLocalGates();
        };
    }, [toggly, keysKey, evaluate, stableKeys.length]);
    var refresh = React.useCallback(function () { return __awaiter(_this, void 0, void 0, function () {
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0: return [4 /*yield*/, evaluate()];
                case 1:
                    _a.sent();
                    return [2 /*return*/];
            }
        });
    }); }, [evaluate]);
    return { isEnabled: isEnabled, isLoading: isLoading, refresh: refresh };
}

exports.Consumer = Consumer;
exports.Feature = Feature;
exports.Provider = Provider;
exports.Toggly = Toggly;
exports.context = context;
exports.createTogglyProvider = createTogglyProvider;
exports.decodeVariantValue = decodeVariantValue;
exports.isEntityGate = distExports.isEntityGate;
exports.mapEntityContext = distExports.mapEntityContext;
exports.normalizeEntityContext = distExports.normalizeEntityContext;
exports.registerContext = distExports.registerContext;
exports.useFeatureFlag = useFeatureFlag;
exports.useFeatureGate = useFeatureGate;
exports.useVariant = useVariant;
//# sourceMappingURL=index.cjs.map
