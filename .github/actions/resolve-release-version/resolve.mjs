#!/usr/bin/env node
/**
 * Manifest-first release version resolver.
 * Compares manifest version to registry latest and outputs publish | skip | fail.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectManifestType as detectSharedManifestType, readManifestVersion } from '../../scripts/read-manifest-version.mjs';

export const FETCH_USER_AGENT = 'toggly-release-resolve/1.0 (ops-ai)';
export const DEFAULT_MAX_ATTEMPTS = 4;
export const DEFAULT_BASE_DELAY_MS = 1000;

export class RegistryLookupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegistryLookupError';
  }
}

export function isRetryableHttpStatus(status) {
  return status === 429 || status >= 500;
}

export function isTransientNetworkError(error) {
  if (!error) {
    return false;
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return true;
  }
  const message = String(error.message ?? error);
  return /fetch failed|network|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|aborted|timeout/i.test(
    message,
  );
}

export function isTransientNpmViewFailure(error) {
  const stderr = error?.stderr?.toString?.() ?? '';
  const message = String(error?.message ?? error ?? '');
  const combined = `${stderr}\n${message}`;
  if (/E404|404 Not Found|Not found/i.test(combined)) {
    return false;
  }
  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|socket|network|fetch failed|timeout|E429|429|5\d\d|EOT|EOF|temporarily unavailable|gateway|service unavailable/i.test(
    combined,
  );
}

export function parseRetryAfterMs(headerValue) {
  if (headerValue == null || headerValue === '') {
    return null;
  }
  const asSeconds = Number(headerValue);
  if (Number.isFinite(asSeconds)) {
    return Math.max(0, asSeconds * 1000);
  }
  const asDate = Date.parse(headerValue);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return null;
}

export function computeBackoffMs(
  attempt,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  retryAfterMs = null,
  random = Math.random,
) {
  if (retryAfterMs != null) {
    return retryAfterMs;
  }
  // attempt is 1-based for the failed attempt: 1s, 2s, 4s (+ small jitter)
  const exp = baseDelayMs * 2 ** (attempt - 1);
  const jitter = Math.floor(random() * Math.min(250, baseDelayMs / 4));
  return exp + jitter;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch with bounded retries for transient failures.
 * Does not retry HTTP 404 or other non-429 4xx responses.
 */
export async function fetchWithRetry(url, options = {}, deps = {}) {
  const {
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    logger = console,
    random = Math.random,
  } = deps;

  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': FETCH_USER_AGENT },
        ...options,
      });

      if (response.status === 404) {
        return response;
      }

      if (response.ok) {
        return response;
      }

      if (!isRetryableHttpStatus(response.status) || attempt === maxAttempts) {
        throw new RegistryLookupError(`HTTP ${response.status} for ${url}`);
      }

      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('Retry-After'));
      const delayMs = computeBackoffMs(attempt, baseDelayMs, retryAfterMs, random);
      const reason = `HTTP ${response.status}`;
      logger.warn?.(
        `Registry fetch retry ${attempt}/${maxAttempts} for ${url}: ${reason}; waiting ${delayMs}ms`,
      );
      await sleep(delayMs);
      lastError = new RegistryLookupError(`HTTP ${response.status} for ${url}`);
      continue;
    } catch (error) {
      if (error instanceof RegistryLookupError) {
        throw error;
      }

      const transient = isTransientNetworkError(error);
      lastError =
        error instanceof Error
          ? new RegistryLookupError(error.message)
          : new RegistryLookupError(String(error));

      if (!transient || attempt === maxAttempts) {
        throw lastError;
      }

      const delayMs = computeBackoffMs(attempt, baseDelayMs, null, random);
      const reason = error?.message || error?.name || 'network error';
      logger.warn?.(
        `Registry fetch retry ${attempt}/${maxAttempts} for ${url}: ${reason}; waiting ${delayMs}ms`,
      );
      await sleep(delayMs);
    }
  }

  throw lastError ?? new RegistryLookupError(`Registry fetch failed for ${url}`);
}

export async function fetchJson(url, deps = {}) {
  const response = await fetchWithRetry(url, {}, deps);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new RegistryLookupError(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

export async function fetchText(url, deps = {}) {
  const response = await fetchWithRetry(url, {}, deps);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new RegistryLookupError(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

export async function queryNpmLatest(packageName, deps = {}) {
  const {
    exec = execSync,
    sleep = defaultSleep,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    logger = console,
    random = Math.random,
  } = deps;

  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return exec(`npm view "${packageName}" version`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (error) {
      const stderr = error.stderr?.toString() ?? '';
      if (/E404|404 Not Found|Not found/i.test(stderr) || /E404|404 Not Found|Not found/i.test(error.message ?? '')) {
        return '';
      }

      lastError = new RegistryLookupError(
        `npm view failed for ${packageName}: ${stderr.trim() || error.message}`,
      );

      if (!isTransientNpmViewFailure(error) || attempt === maxAttempts) {
        throw lastError;
      }

      const delayMs = computeBackoffMs(attempt, baseDelayMs, null, random);
      logger.warn?.(
        `npm view retry ${attempt}/${maxAttempts} for ${packageName}: ${stderr.trim() || error.message}; waiting ${delayMs}ms`,
      );
      await sleep(delayMs);
    }
  }

  throw lastError ?? new RegistryLookupError(`npm view failed for ${packageName}`);
}

function writeOutput(key, value, githubOutput) {
  fs.appendFileSync(githubOutput, `${key}=${value}\n`);
}

function detectManifestType(manifestPath, manifestType) {
  return detectSharedManifestType(manifestPath, manifestType);
}

function normalizeVersionString(version) {
  return String(version).trim().replace(/^v+/i, '');
}

function parseVersion(version) {
  const normalized = normalizeVersionString(version);
  const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Invalid semver: ${version}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    base: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

function compareSemver(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (va.major !== vb.major) return va.major > vb.major ? 1 : -1;
  if (va.minor !== vb.minor) return va.minor > vb.minor ? 1 : -1;
  if (va.patch !== vb.patch) return va.patch > vb.patch ? 1 : -1;
  return 0;
}

function bumpSemver(version, bumpType) {
  const v = parseVersion(version);
  switch (bumpType) {
    case 'major':
      return `${v.major + 1}.0.0`;
    case 'minor':
      return `${v.major}.${v.minor + 1}.0`;
    case 'patch':
      return `${v.major}.${v.minor}.${v.patch + 1}`;
    default:
      throw new Error(`Invalid bump type: ${bumpType}`);
  }
}

function maxSemver(a, b) {
  if (!a) return b;
  if (!b) return a;
  return compareSemver(a, b) >= 0 ? parseVersion(a).base : parseVersion(b).base;
}

function writeManifestVersion(manifestPath, manifestType, newVersion) {
  let content = fs.readFileSync(manifestPath, 'utf8');

  switch (manifestType) {
    case 'npm':
    case 'composer': {
      const data = JSON.parse(content);
      data.version = newVersion;
      fs.writeFileSync(manifestPath, `${JSON.stringify(data, null, 2)}\n`);
      break;
    }
    case 'pubspec':
      content = content.replace(/^version:\s*.+$/m, `version: ${newVersion}`);
      fs.writeFileSync(manifestPath, content);
      break;
    case 'cargo':
      if (content.includes('[workspace.package]')) {
        content = content.replace(
          /(\[workspace\.package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
          `$1${newVersion}$2`,
        );
      } else {
        content = content.replace(/^version\s*=\s*"[^"]+"/m, `version = "${newVersion}"`);
      }
      fs.writeFileSync(manifestPath, content);
      break;
    case 'csproj':
      if (content.includes('<Version>')) {
        content = content.replace(/<Version>[^<]+<\/Version>/i, `<Version>${newVersion}</Version>`);
      } else if (content.includes('<PackageVersion>')) {
        content = content.replace(/<PackageVersion>[^<]+<\/PackageVersion>/i, `<PackageVersion>${newVersion}</PackageVersion>`);
      } else {
        throw new Error(`Cannot update version in ${manifestPath}`);
      }
      fs.writeFileSync(manifestPath, content);
      break;
    case 'props':
      if (content.includes('<Version>')) {
        content = content.replace(/<Version>[^<]+<\/Version>/i, `<Version>${newVersion}</Version>`);
      } else if (content.includes('<PackageVersion>')) {
        content = content.replace(/<PackageVersion>[^<]+<\/PackageVersion>/i, `<PackageVersion>${newVersion}</PackageVersion>`);
      } else {
        throw new Error(`Cannot update version in ${manifestPath}`);
      }
      fs.writeFileSync(manifestPath, content);
      break;
    case 'pyproject':
      content = content.replace(/^version\s*=\s*"[^"]+"/m, `version = "${newVersion}"`);
      fs.writeFileSync(manifestPath, content);
      break;
    case 'gemspec':
      content = content.replace(/\.version\s*=\s*['"][^'"]+['"]/, `.version = '${newVersion}'`);
      fs.writeFileSync(manifestPath, content);
      break;
    case 'version_file':
      fs.writeFileSync(manifestPath, `${newVersion}\n`);
      break;
    case 'ruby_version':
      content = content.replace(/VERSION\s*=\s*['"][^'"]+['"]/, `VERSION = "${newVersion}"`);
      fs.writeFileSync(manifestPath, content);
      break;
    case 'gradle_properties':
      if (/^version\s*=/m.test(content)) {
        content = content.replace(/^version\s*=.*/m, `version=${newVersion}`);
      } else if (/^VERSION_NAME\s*=/m.test(content)) {
        content = content.replace(/^VERSION_NAME\s*=.*/m, `VERSION_NAME=${newVersion}`);
      } else {
        content = `${content.trimEnd()}\nversion=${newVersion}\n`;
      }
      fs.writeFileSync(manifestPath, content);
      break;
    case 'gradle_kts':
      content = content.replace(/^\s*version\s*=\s*"[^"]+"/m, `    version = "${newVersion}"`);
      fs.writeFileSync(manifestPath, content);
      break;
    case 'pom': {
      const parentBlock = content.match(/<parent>[\s\S]*?<\/parent>/);
      const placeholder = '___PARENT_BLOCK___';
      let working = content;
      if (parentBlock) {
        working = content.replace(parentBlock[0], placeholder);
      }
      working = working.replace(/<version>\s*[^<]+?\s*<\/version>/i, `<version>${newVersion}</version>`);
      if (parentBlock) {
        working = working.replace(placeholder, parentBlock[0]);
      }
      fs.writeFileSync(manifestPath, working);
      break;
    }
    case 'swift':
      content = content.replace(
        /public let togglyVersion\s*=\s*"[^"]+"/,
        `public let togglyVersion = "${newVersion}"`,
      );
      fs.writeFileSync(manifestPath, content);
      break;
    default:
      throw new Error(`Unsupported manifest type for write: ${manifestType}`);
  }
}

async function queryLatestTag(prefix) {
  if (!prefix) {
    return '';
  }
  try {
    const output = execSync(`git tag -l "${prefix}*" --sort=-version:refname`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!output) {
      return '';
    }

    let best = '';
    for (const tag of output.split('\n').filter(Boolean)) {
      if (!tag.startsWith(prefix)) {
        continue;
      }
      const suffix = normalizeVersionString(tag.slice(prefix.length));
      try {
        const version = parseVersion(suffix).base;
        if (!best || compareSemver(version, best) > 0) {
          best = version;
        }
      } catch {
        console.log(`Ignoring malformed tag suffix for ${tag}`);
      }
    }
    return best;
  } catch {
    return '';
  }
}

export async function queryRegistryLatest(registry, packageName, deps = {}) {
  switch (registry) {
    case 'none':
      return '';
    case 'npm':
      return queryNpmLatest(packageName, deps);
    case 'pub': {
      const data = await fetchJson(`https://pub.dev/api/packages/${packageName}`, deps);
      return data?.latest?.version ?? '';
    }
    case 'nuget': {
      const id = packageName.toLowerCase();
      const data = await fetchJson(`https://api.nuget.org/v3-flatcontainer/${id}/index.json`, deps);
      if (!data) {
        return '';
      }
      const versions = (data?.versions ?? []).filter((v) => /^\d+\.\d+\.\d+$/.test(v));
      return versions.length ? versions[versions.length - 1] : '';
    }
    case 'crates': {
      const data = await fetchJson(`https://crates.io/api/v1/crates/${packageName}`, deps);
      if (!data) {
        return '';
      }
      return data?.crate?.max_version ?? '';
    }
    case 'pypi': {
      const data = await fetchJson(`https://pypi.org/pypi/${packageName}/json`, deps);
      if (!data) {
        return '';
      }
      return data?.info?.version ?? '';
    }
    case 'rubygems': {
      const data = await fetchJson(`https://rubygems.org/api/v1/gems/${packageName}.json`, deps);
      if (!data) {
        return '';
      }
      return data?.version ?? '';
    }
    case 'packagist': {
      const data = await fetchJson(`https://repo.packagist.org/p2/${packageName}.json`, deps);
      if (!data) {
        return '';
      }
      const packages = data?.packages?.[packageName] ?? [];
      return packages[0]?.version?.replace(/^v/, '') ?? '';
    }
    case 'maven': {
      // packageName: groupId:artifactId (e.g. io.toggly:toggly-core)
      const [groupId, artifactId] = packageName.split(':');
      if (!groupId || !artifactId) {
        throw new RegistryLookupError(
          `maven package_name must be groupId:artifactId, got: ${packageName}`,
        );
      }
      const metaPath = `${groupId.replaceAll('.', '/')}/${artifactId}/maven-metadata.xml`;
      const text = await fetchText(`https://repo1.maven.org/maven2/${metaPath}`, deps);
      if (!text) {
        return '';
      }
      const latest = text.match(/<latest>\s*([^<]+?)\s*<\/latest>/i)?.[1]?.trim();
      if (latest) {
        return latest;
      }
      const release = text.match(/<release>\s*([^<]+?)\s*<\/release>/i)?.[1]?.trim();
      if (release) {
        return release;
      }
      const versions = [...text.matchAll(/<version>\s*([^<]+?)\s*<\/version>/gi)]
        .map((m) => m[1].trim())
        .filter((v) => /^\d+\.\d+\.\d+/.test(v));
      return versions.length ? versions[versions.length - 1] : '';
    }
    default:
      throw new RegistryLookupError(`Unsupported registry: ${registry}`);
  }
}

async function main(env = process.env) {
  const {
    MANIFEST_PATH,
    MANIFEST_TYPE = '',
    REGISTRY,
    PACKAGE_NAME,
    RELEASE_MODE = 'publish',
    BUMP_TYPE = 'patch',
    TAG_PREFIX = '',
    GITHUB_OUTPUT,
  } = env;

  if (!MANIFEST_PATH || !REGISTRY || !PACKAGE_NAME || !GITHUB_OUTPUT) {
    console.error('Missing required environment variables');
    process.exit(1);
  }

  const manifestType = detectManifestType(MANIFEST_PATH, MANIFEST_TYPE);
  const manifestVersion = parseVersion(readManifestVersion(MANIFEST_PATH, manifestType)).base;
  let registryLatestRaw;
  try {
    registryLatestRaw = await queryRegistryLatest(REGISTRY, PACKAGE_NAME);
    if (REGISTRY === 'none' && TAG_PREFIX) {
      registryLatestRaw = await queryLatestTag(TAG_PREFIX);
    }
  } catch (error) {
    console.error(`Registry lookup failed (${REGISTRY}/${PACKAGE_NAME}): ${error.message}`);
    process.exit(1);
  }
  const registryLatest = registryLatestRaw ? parseVersion(registryLatestRaw).base : '';

  console.log(`Manifest: ${manifestVersion}`);
  console.log(`Registry latest (${REGISTRY}/${PACKAGE_NAME}): ${registryLatest || '(none)'}`);
  console.log(`Release mode: ${RELEASE_MODE}`);

  let version = manifestVersion;
  let action = 'publish';
  let reason = '';
  let manifestChanged = 'false';

  if (RELEASE_MODE === 'auto_bump') {
    const base = maxSemver(manifestVersion, registryLatest) || '0.0.0';
    version = bumpSemver(base, BUMP_TYPE);
    if (version !== manifestVersion) {
      writeManifestVersion(MANIFEST_PATH, manifestType, version);
      manifestChanged = 'true';
    }
    action = 'publish';
    reason = `auto_bump ${BUMP_TYPE} from ${base} -> ${version}`;
  } else {
    if (!registryLatest) {
      action = 'publish';
      reason = `manifest ${manifestVersion}; registry has no prior release`;
    } else {
      const cmp = compareSemver(manifestVersion, registryLatest);
      if (cmp > 0) {
        action = 'publish';
        reason = `manifest ${manifestVersion} is ahead of registry ${registryLatest}`;
      } else if (cmp === 0) {
        action = 'skip';
        reason = `${manifestVersion} already published on ${REGISTRY}`;
      } else {
        action = 'fail';
        reason = `manifest ${manifestVersion} is behind registry ${registryLatest}; bump version in a PR first`;
      }
    }
  }

  console.log(`Decision: ${action} — ${reason}`);

  writeOutput('version', version, GITHUB_OUTPUT);
  writeOutput('action', action, GITHUB_OUTPUT);
  writeOutput('reason', reason.replace(/\n/g, ' '), GITHUB_OUTPUT);
  writeOutput('registry_latest', registryLatest, GITHUB_OUTPUT);
  writeOutput('manifest_version', manifestVersion, GITHUB_OUTPUT);
  writeOutput('manifest_changed', manifestChanged, GITHUB_OUTPUT);

  if (action === 'fail') {
    process.exit(1);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
