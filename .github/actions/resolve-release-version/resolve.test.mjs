#!/usr/bin/env node
/**
 * Unit tests for resolve-release-version logic (no network).
 * Run: node --test .github/actions/resolve-release-version/resolve.test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {
  RegistryLookupError,
  computeBackoffMs,
  fetchJson,
  fetchWithRetry,
  isTransientNetworkError,
  parseRetryAfterMs,
  queryNpmLatest,
} from './resolve.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resolveScript = path.join(__dirname, 'resolve.mjs');

function writeTempPackageJson(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'package.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify({ name: '@ops-ai/test-pkg', version }, null, 2)}\n`);
  return { dir, manifestPath };
}

function runResolve(env) {
  const outputFile = path.join(env.TMP_DIR, 'github_output');
  fs.writeFileSync(outputFile, '');
  execFileSync('node', [resolveScript], {
    cwd: env.TMP_DIR,
    env: { ...process.env, ...env, GITHUB_OUTPUT: outputFile },
    stdio: 'pipe',
  });
  const outputs = Object.fromEntries(
    fs.readFileSync(outputFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const idx = line.indexOf('=');
        return [line.slice(0, idx), line.slice(idx + 1)];
      }),
  );
  return outputs;
}

function initGitRepo(dir) {
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README'), 'test\n');
  execFileSync('git', ['add', 'README'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
}

function mockResponse({ status = 200, body = {}, headers = {}, jsonFails = false } = {}) {
  const headerMap = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        return headerMap.get(String(name).toLowerCase()) ?? null;
      },
    },
    async json() {
      if (jsonFails) {
        throw new Error('invalid json');
      }
      return typeof body === 'string' ? JSON.parse(body) : body;
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

test('publish ahead of registry', () => {
  const { dir, manifestPath } = writeTempPackageJson('1.3.1');
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: '@ops-ai/test-pkg',
    RELEASE_MODE: 'publish',
    BUMP_TYPE: 'patch',
  });
  assert.equal(outputs.action, 'publish');
  assert.equal(outputs.version, '1.3.1');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('publish with registry none when no prior release', () => {
  const { dir, manifestPath } = writeTempPackageJson('2.0.0');
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: '@ops-ai/test-pkg',
    RELEASE_MODE: 'publish',
    BUMP_TYPE: 'patch',
  });
  assert.equal(outputs.action, 'publish');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auto_bump updates manifest', () => {
  const { dir, manifestPath } = writeTempPackageJson('1.0.0');
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: '@ops-ai/test-pkg',
    RELEASE_MODE: 'auto_bump',
    BUMP_TYPE: 'patch',
  });
  assert.equal(outputs.action, 'publish');
  assert.equal(outputs.version, '1.0.1');
  assert.equal(outputs.manifest_changed, 'true');
  const updated = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(updated.version, '1.0.1');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pubspec read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'pubspec.yaml');
  fs.writeFileSync(manifestPath, 'name: test\nversion: 0.5.2+1\n');
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: 'test',
    RELEASE_MODE: 'publish',
  });
  assert.equal(outputs.manifest_version, '0.5.2');
  assert.equal(outputs.version, '0.5.2');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('legacy malformed tag suffix (cli-vv0.1.0) normalizes to 0.1.0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'VERSION');
  fs.writeFileSync(manifestPath, '0.1.0\n');
  initGitRepo(dir);
  execFileSync('git', ['tag', 'cli-vv0.1.0'], { cwd: dir });
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    TAG_PREFIX: 'cli-v',
    PACKAGE_NAME: 'toggly-cli',
    RELEASE_MODE: 'publish',
  });
  assert.equal(outputs.registry_latest, '0.1.0');
  assert.equal(outputs.action, 'skip');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('picks highest valid tag when multiple exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'VERSION');
  fs.writeFileSync(manifestPath, '0.3.0\n');
  initGitRepo(dir);
  execFileSync('git', ['tag', 'cli-v0.1.0'], { cwd: dir });
  execFileSync('git', ['tag', 'cli-v0.2.0'], { cwd: dir });
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    TAG_PREFIX: 'cli-v',
    PACKAGE_NAME: 'toggly-cli',
    RELEASE_MODE: 'publish',
  });
  assert.equal(outputs.registry_latest, '0.2.0');
  assert.equal(outputs.action, 'publish');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cargo workspace.package version read + auto_bump write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'Cargo.toml');
  fs.writeFileSync(
    manifestPath,
    `[workspace]
members = ["toggly"]

[workspace.package]
version = "0.1.0"
`,
  );
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: 'toggly',
    RELEASE_MODE: 'auto_bump',
    BUMP_TYPE: 'patch',
  });
  assert.equal(outputs.version, '0.1.1');
  assert.match(fs.readFileSync(manifestPath, 'utf8'), /version = "0\.1\.1"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pom.xml project version read + auto_bump write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-test-'));
  const manifestPath = path.join(dir, 'pom.xml');
  fs.writeFileSync(
    manifestPath,
    `<?xml version="1.0"?>
<project>
  <groupId>io.toggly</groupId>
  <artifactId>toggly-parent</artifactId>
  <version>1.5.0</version>
  <packaging>pom</packaging>
</project>
`,
  );
  const outputs = runResolve({
    TMP_DIR: dir,
    MANIFEST_PATH: manifestPath,
    REGISTRY: 'none',
    PACKAGE_NAME: 'io.toggly:toggly-core',
    RELEASE_MODE: 'auto_bump',
    BUMP_TYPE: 'patch',
  });
  assert.equal(outputs.version, '1.5.1');
  assert.match(fs.readFileSync(manifestPath, 'utf8'), /<version>1\.5\.1<\/version>/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('isTransientNetworkError recognizes fetch failed and AbortError', () => {
  assert.equal(isTransientNetworkError(new TypeError('fetch failed')), true);
  const abort = new Error('The operation was aborted');
  abort.name = 'AbortError';
  assert.equal(isTransientNetworkError(abort), true);
  assert.equal(isTransientNetworkError(new Error('HTTP 400 Bad Request')), false);
});

test('parseRetryAfterMs supports seconds and HTTP-date', () => {
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs(''), null);
  const future = new Date(Date.now() + 5000).toUTCString();
  const delay = parseRetryAfterMs(future);
  assert.ok(delay != null && delay >= 4000 && delay <= 6000);
});

test('computeBackoffMs uses exponential base with optional Retry-After', () => {
  assert.equal(computeBackoffMs(1, 1000, null, () => 0), 1000);
  assert.equal(computeBackoffMs(2, 1000, null, () => 0), 2000);
  assert.equal(computeBackoffMs(3, 1000, null, () => 0), 4000);
  assert.equal(computeBackoffMs(1, 1000, 7500, () => 0), 7500);
});

test('fetchWithRetry recovers from transient TypeError: fetch failed', async () => {
  let calls = 0;
  const warnings = [];
  const sleeps = [];
  const result = await fetchWithRetry(
    'https://api.nuget.org/v3-flatcontainer/pkg/index.json',
    {},
    {
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          throw new TypeError('fetch failed');
        }
        return mockResponse({ status: 200, body: { versions: ['1.0.0'] } });
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
      logger: { warn: (msg) => warnings.push(msg) },
    },
  );
  assert.equal(calls, 2);
  assert.equal(result.status, 200);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 1000);
  assert.match(warnings[0], /retry 1\/4/);
  assert.match(warnings[0], /fetch failed/);
});

test('fetchWithRetry recovers from HTTP 429 and 503', async () => {
  let calls = 0;
  const warnings = [];
  const sleeps = [];
  const response = await fetchWithRetry(
    'https://api.nuget.org/v3-flatcontainer/pkg/index.json',
    {},
    {
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return mockResponse({ status: 429, headers: { 'Retry-After': '1' } });
        }
        if (calls === 2) {
          return mockResponse({ status: 503 });
        }
        return mockResponse({ status: 200, body: { ok: true } });
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
      logger: { warn: (msg) => warnings.push(msg) },
    },
  );
  assert.equal(calls, 3);
  assert.equal(response.status, 200);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.match(warnings[0], /HTTP 429/);
  assert.match(warnings[1], /HTTP 503/);
});

test('fetchJson returns null on HTTP 404 without retrying', async () => {
  let calls = 0;
  const warnings = [];
  const value = await fetchJson('https://api.nuget.org/v3-flatcontainer/missing/index.json', {
    fetchImpl: async () => {
      calls += 1;
      return mockResponse({ status: 404 });
    },
    sleep: async () => {
      throw new Error('should not sleep on 404');
    },
    logger: { warn: (msg) => warnings.push(msg) },
  });
  assert.equal(value, null);
  assert.equal(calls, 1);
  assert.equal(warnings.length, 0);
});

test('fetchWithRetry does not retry non-429 4xx', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      fetchWithRetry('https://example.test/pkg', {}, {
        fetchImpl: async () => {
          calls += 1;
          return mockResponse({ status: 400 });
        },
        sleep: async () => {
          throw new Error('should not sleep on 400');
        },
      }),
    (error) => {
      assert.ok(error instanceof RegistryLookupError);
      assert.match(error.message, /HTTP 400/);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test('fetchWithRetry exhausts retries and fails with RegistryLookupError', async () => {
  let calls = 0;
  const warnings = [];
  await assert.rejects(
    () =>
      fetchWithRetry('https://api.nuget.org/v3-flatcontainer/pkg/index.json', {}, {
        fetchImpl: async () => {
          calls += 1;
          throw new TypeError('fetch failed');
        },
        sleep: async () => {},
        random: () => 0,
        logger: { warn: (msg) => warnings.push(msg) },
      }),
    (error) => {
      assert.ok(error instanceof RegistryLookupError);
      assert.match(error.message, /fetch failed/);
      return true;
    },
  );
  assert.equal(calls, 4);
  assert.equal(warnings.length, 3);
  assert.match(warnings[2], /retry 3\/4/);
});

test('queryNpmLatest retries transient failures and skips E404', async () => {
  let calls = 0;
  const warnings = [];
  const version = await queryNpmLatest('@ops-ai/example', {
    exec: () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Command failed');
        err.stderr = 'npm ERR! network fetch failed';
        throw err;
      }
      return '1.2.3\n';
    },
    sleep: async () => {},
    random: () => 0,
    logger: { warn: (msg) => warnings.push(msg) },
  });
  assert.equal(version, '1.2.3');
  assert.equal(calls, 2);
  assert.match(warnings[0], /npm view retry 1\/4/);

  const missing = await queryNpmLatest('@ops-ai/missing', {
    exec: () => {
      const err = new Error('Command failed');
      err.stderr = 'npm ERR! code E404\nnpm ERR! 404 Not Found';
      throw err;
    },
    sleep: async () => {
      throw new Error('should not retry E404');
    },
  });
  assert.equal(missing, '');
});
