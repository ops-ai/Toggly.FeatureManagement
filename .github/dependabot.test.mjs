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
  const dir = mkdtempSync(join(tmpdir(), 'dependabot-schema-'));
  const schemaPath = join(dir, 'dependabot-2.0.json');
  const scriptPath = join(dir, 'validate.py');
  const fetch = spawnSync(
    'curl',
    ['-fsSL', 'https://json.schemastore.org/dependabot-2.0.json', '-o', schemaPath],
    { encoding: 'utf8' },
  );
  assert.equal(fetch.status, 0, fetch.stderr || fetch.stdout || 'schema fetch failed');

  writeFileSync(
    scriptPath,
    `
import json, sys
from pathlib import Path

try:
    import yaml
    from jsonschema import Draft202012Validator
except ImportError as exc:
    print(f"SKIP missing dependency: {exc}")
    sys.exit(0)

schema = json.loads(Path(sys.argv[1]).read_text())
doc = yaml.safe_load(Path(sys.argv[2]).read_text())
Draft202012Validator.check_schema(schema)
errors = sorted(Draft202012Validator(schema).iter_errors(doc), key=lambda e: list(e.path))
if errors:
    for err in errors:
        print(f"{list(err.path)}: {err.message}")
    sys.exit(1)
print("ok")
`,
  );

  const pip = spawnSync(
    'python3',
    ['-m', 'pip', 'install', '--user', '-q', 'PyYAML', 'jsonschema'],
    { encoding: 'utf8' },
  );
  assert.equal(pip.status, 0, pip.stderr || pip.stdout || 'pip install failed');

  const validate = spawnSync('python3', [scriptPath, schemaPath, dependabotPath], {
    encoding: 'utf8',
  });
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  assert.match(validate.stdout, /ok|SKIP missing dependency/);
});
