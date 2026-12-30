import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('./analysis-ruby.yml', import.meta.url), 'utf8');

function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `missing ${name} job`);
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

test('Ruby reporting jobs use toJSON(run_reporting) fail-open for string false', () => {
  const sonar = job('sonar');
  const dependencyCheck = job('dependency-check');
  const summary = job('summary');

  for (const reportingJob of [sonar, dependencyCheck]) {
    assert.match(reportingJob, /toJSON\(inputs\.run_reporting\) != 'false'/);
  }
  assert.match(
    summary,
    /allow-skipped: \$\{\{ toJSON\(inputs\.run_reporting\) == 'false' && 'sonar,dependency-check' \|\| github\.event_name == 'pull_request' && github\.event\.pull_request\.user\.login == 'dependabot\[bot\]' && 'sonar' \|\| 'none' \}\}/,
  );
  assert.match(sonar, /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  assert.doesNotMatch(dependencyCheck, /dependabot\[bot\]/);
});

test('OWASP job pre-warms bundler-audit advisory DB before parallel Gemfile.lock scans', () => {
  const dependencyCheck = job('dependency-check');

  assert.match(dependencyCheck, /Pre-warm bundler-audit advisory database/);
  assert.match(
    dependencyCheck,
    /\$\{RUNNER_TEMP\}\/_github_home\/\.local\/share\/ruby-advisory-db/,
  );
  assert.match(
    dependencyCheck,
    /git clone --depth 1 https:\/\/github\.com\/rubysec\/ruby-advisory-db\.git/,
  );
  // Ruby OWASP currently disables Bundle Audit; keep the advisory DB pre-warm
  // so re-enabling the analyzer does not regress into the parallel-clone race.
  assert.match(dependencyCheck, /--disableBundleAudit/);
  assert.match(dependencyCheck, /path: \$\{\{ env\.SDK_ROOT \}\}/);

  const prewarmIndex = dependencyCheck.indexOf('Pre-warm bundler-audit advisory database');
  const scanIndex = dependencyCheck.indexOf('Run OWASP Dependency Check');
  assert.ok(prewarmIndex !== -1 && scanIndex !== -1 && prewarmIndex < scanIndex);
});
