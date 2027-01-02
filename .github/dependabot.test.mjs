import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dependabotPath = fileURLToPath(new URL('./dependabot.yml', import.meta.url));
const dependabot = readFileSync(dependabotPath, 'utf8');

function ecosystemBlock(name) {
  const match = dependabot.match(
    new RegExp(`- package-ecosystem: ${name}\\n([\\s\\S]*?)(?=\\n  - package-ecosystem:|$)`),
  );
  assert.ok(match, `missing package-ecosystem: ${name}`);
  return match[0];
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options });
}

test('Dependabot pub policy keeps feature_flags_toggly* ignore from #1039', () => {
  assert.match(ecosystemBlock('pub'), /dependency-name: "feature_flags_toggly\*"/);
});

test('Dependabot cargo policy points at /toggly-rust workspace root', () => {
  const cargo = ecosystemBlock('cargo');
  assert.match(cargo, /directory: "\/toggly-rust"/);
  assert.doesNotMatch(cargo, /directories:/);
});

test('Dependabot bundler policy ignores simplecov >= 1.4 (Ruby 3.3 floor)', () => {
  assert.match(
    ecosystemBlock('bundler'),
    /dependency-name: simplecov\s*\n\s*versions: \[\">=1\.4\.0\"\]/,
  );
});

test('Dependabot nuget policy ignores Toggly.FeatureManagement* PackageReferences', () => {
  assert.match(
    ecosystemBlock('nuget'),
    /dependency-name: "Toggly\.FeatureManagement\*"/,
  );
});

test('dependabot.yml validates against the Dependabot 2.0 JSON Schema', () => {
  // Stay on Node (already set up in CI) instead of piping into Ubuntu's
  // externally managed system Python / optional python3-venv packages.
  const dir = mkdtempSync(join(tmpdir(), 'dependabot-schema-'));
  const schemaPath = join(dir, 'dependabot-2.0.json');
  const dataPath = join(dir, 'dependabot.json');

  const fetch = run('curl', [
    '-fsSL',
    'https://json.schemastore.org/dependabot-2.0.json',
    '-o',
    schemaPath,
  ]);
  assert.equal(fetch.status, 0, fetch.stderr || fetch.stdout || 'schema fetch failed');

  const convert = run(
    'npx',
    ['--yes', 'js-yaml@4.1.0', dependabotPath],
    { cwd: dir },
  );
  assert.equal(convert.status, 0, convert.stderr || convert.stdout || 'yaml convert failed');
  writeFileSync(dataPath, convert.stdout);

  // SchemaStore schemas may include vendor extensions (e.g. x-intellij-*);
  // disable AJV strict mode so those keywords do not fail validation.
  const validate = run(
    'npx',
    [
      '--yes',
      'ajv-cli@5.0.0',
      'validate',
      '-s',
      schemaPath,
      '-d',
      dataPath,
      '--spec=draft7',
      '--strict=false',
    ],
    { cwd: dir },
  );
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  assert.match(validate.stdout + validate.stderr, /valid/i);
});
