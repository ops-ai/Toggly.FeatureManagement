import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { splitJobList } from '../actions/verify-required-jobs/verify-required-jobs.mjs';

const workflow = readFileSync(new URL('./analysis-flutter.yml', import.meta.url), 'utf8');
const verifierPath = fileURLToPath(new URL('../actions/verify-required-jobs/verify-required-jobs.mjs', import.meta.url));
const requiredJobs = ['analyze', 'analyze-sdk-floor', 'sonar', 'build-platforms', 'smoke-test', 'dependency-check', 'analyze-providers', 'secure-storage-version-matrix', 'dependency-check-providers'];
const reportingJobs = ['sonar', 'dependency-check', 'dependency-check-providers'];
const outcomes = [
  ['analyze', 'ANALYZE_RESULT', 'Core tests and analysis'],
  ['analyze-sdk-floor', 'ANALYZE_FLOOR_RESULT', 'SDK floor probe (oldest resolvable Flutter)'],
  ['sonar', 'SONAR_RESULT', 'Core Sonar'],
  ['build-platforms', 'BUILD_RESULT', 'Core platform builds'], ['smoke-test', 'SMOKE_RESULT', 'Smoke test'],
  ['dependency-check', 'DEPENDENCY_CHECK_RESULT', 'Core OWASP'],
  ['analyze-providers', 'PROVIDERS_RESULT', 'Provider tests, analysis and requested Sonar'],
  ['secure-storage-version-matrix', 'SECURE_STORAGE_RESULT', 'Secure Storage plugin compatibility'],
  ['dependency-check-providers', 'PROVIDERS_DEPENDENCY_CHECK_RESULT', 'Provider OWASP'],
];

function job(name, source = workflow) {
  const start = source.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `missing ${name} job`);
  const next = source.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
}

function step(source, name) {
  const start = source.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `missing ${name} step`);
  const next = source.indexOf('\n      - name:', start + 1);
  return next === -1 ? source.slice(start) : source.slice(start, next);
}

function expression(source, key) {
  const match = source.match(new RegExp(`^\\s*${key}: \\$\\{\\{ (.*) \\}\\}$`, 'm'));
  assert.ok(match, `missing ${key} expression`);
  return match[1];
}

// Execute the actual workflow boolean subset, translating Actions identifiers
// with hyphens. Missing reporting inputs are distinct from boolean false.
function evaluate(source, context = {}) {
  return runInNewContext(source.replace(/\.([a-zA-Z_][\w]*-[\w-]+)/g, '["$1"]'), {
    inputs: { run_reporting: '', bootstrap_server_main: false, force_analysis: false },
    github: { event_name: 'pull_request', event: { pull_request: { user: { login: 'human' }, head: { repo: { fork: false } } } } },
    toJSON: JSON.stringify, always: () => true, success: () => true,
    failure: () => false, cancelled: () => false,
    ...context,
  });
}

function runScript(source) {
  const block = source.match(/        run: \|\n([\s\S]*)/);
  if (block) return block[1].split('\n').map(line => line.replace(/^          /, '')).join('\n');
  const inline = source.match(/        run: (.+)/);
  assert.ok(inline, 'missing executable run script');
  return inline[1];
}

function successfulNeeds() {
  return Object.fromEntries(requiredJobs.map(name => [name, { result: 'success' }]));
}

function summaryRequirements(context = {}) {
  const summary = job('summary');
  const required = splitJobList(summary.match(/required-jobs: (.+)/)[1]);
  assert.deepEqual(required, requiredJobs);
  return { required, allowed: splitJobList(evaluate(expression(summary, 'allow-skipped'), context)) };
}

function verify(needs, { required, allowed }) {
  return spawnSync(process.execPath, [verifierPath], {
    env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), REQUIRED_JOBS: required.join(','), ALLOW_SKIPPED: allowed.join(',') },
    encoding: 'utf8',
  });
}

function generateSummary(context) {
  const report = step(job('summary'), 'Generate summary');
  const env = Object.fromEntries([...outcomes.map(([, key]) => key), 'FORK_PR', 'DEPENDABOT_PR', 'RUN_REPORTING']
    .map(key => [key, String(evaluate(expression(report, key), context))]));
  const directory = mkdtempSync(join(tmpdir(), 'flutter-summary-'));
  const path = join(directory, 'summary with spaces.md');
  try {
    const execution = spawnSync('bash', ['-e', '-c', runScript(report)], {
      env: { GITHUB_STEP_SUMMARY: path, ...env }, encoding: 'utf8',
    });
    assert.equal(execution.status, 0, execution.stderr);
    return readFileSync(path, 'utf8');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('core and provider validators reject every missing credential without revealing values', () => {
  for (const jobName of ['sonar', 'analyze-providers']) {
    for (const [name, keys] of [
      ['Validate SonarCloud credentials', ['SONAR_TOKEN']],
      ['Validate SonarQube Server credentials', ['SONAR_SERVER_TOKEN', 'SONAR_HOST_URL']],
    ]) {
      const validator = step(job(jobName), name);
      assert.doesNotMatch(validator, /continue-on-error/);
      for (const key of keys) assert.match(validator, new RegExp(`secrets\\.${key}`));
      for (const missing of [null, ...keys, 'all']) {
        const env = Object.fromEntries(keys.map(key => [key, key === missing || missing === 'all' ? '' : 'synthetic-private-value']));
        const execution = spawnSync('bash', ['-e', '-c', runScript(validator)], { env, encoding: 'utf8' });
        assert.equal(execution.status, missing ? 1 : 0, `${jobName}/${name}: ${missing ?? 'all present'}`);
        assert.doesNotMatch(execution.stdout + execution.stderr, /synthetic-private-value/);
      }
    }
  }
});

function assertScanners(source = workflow) {
  for (const jobName of ['sonar', 'analyze-providers']) {
    const scannerJob = job(jobName, source);
    assert.doesNotMatch(scannerJob.split('    steps:')[0], /continue-on-error/);
    const core = jobName === 'sonar';
    for (const name of ['SonarCloud Scan', 'SonarQube Server Scan']) {
      const scan = step(scannerJob, name);
      assert.match(scan, /-Dsonar\.qualitygate\.wait=true/);
      assert.doesNotMatch(scan, /continue-on-error|\|\| true/);
      assert.match(scan, /^        uses: SonarSource\/sonarqube-scan-action@[^\s#]+(?:[ \t]*#.*)?$/m);
      for (const arg of [
        `projectBaseDir: Toggly.FeatureManagement.Flutter/${core ? 'toggly' : '${{ matrix.dir }}'}`,
        `-Dsonar.projectKey=${core ? 'toggly-sdks-flutter' : '${{ matrix.sonarKey }}'}`,
        '-Dsonar.projectVersion=${{ steps.sonar_version.outputs.version }}',
        '-Dsonar.sources=lib', '-Dsonar.tests=test', '-Dsonar.dart.lcov.reportPaths=coverage/lcov.info',
        `-Dsonar.exclusions=**/.*/**,**/example/**,${core ? '**/benchmark/**,' : ''}**/*.g.dart,**/*.freezed.dart`,
      ]) assert.ok(scan.includes(arg), `${jobName}/${name}: ${arg}`);
    }
    assert.match(step(scannerJob, 'SonarCloud Scan'), /-Dsonar.organization=ops-ai/);
    assert.ok(step(scannerJob, 'Resolve Sonar project version').includes(`manifest: Toggly.FeatureManagement.Flutter/${core ? 'toggly' : '${{ matrix.dir }}'}/pubspec.yaml`));
  }
  assert.match(step(job('sonar', source), 'SonarQube Server Scan'), /-Dsonar.dart.analyzer.options.override=false/);
  assert.match(step(job('sonar', source), 'SonarQube Server Scan'), /-Dsonar.dependencyCheck.reportPath=\.\.\/\.\.\/dependency-check-reports\/dependency-check-report.xml/);
  assert.match(step(job('analyze-providers', source), 'SonarQube Server Scan'), /-Dsonar.dart.analyzer.options.override=false/);
  assert.match(step(job('provider-server-main', source), 'SonarQube Server main analysis'), /-Dsonar.dart.analyzer.options.override=false/);
  const providers = job('analyze-providers', source).split('    steps:')[0];
  assert.equal((providers.match(/sonarKey:/g) ?? []).length, 4);
  for (const key of ['secure-storage', 'disk', 'sqlite', 'isar']) assert.ok(providers.includes(`sonarKey: toggly-sdks-flutter-${key}`));
}

test('core and all four provider scanners wait for fatal gates with existing classification', () => assertScanners());

test('Server diagnostics survive prior failures only after validation and without cancellation', () => {
  for (const jobName of ['sonar', 'analyze-providers']) {
    const source = job(jobName);
    assert.match(step(source, 'Validate SonarQube Server credentials'), /id: validate-sonarqube-server-credentials/);
    for (const [previous, valid, cancelled, want] of [
      ['success', true, false, true], ['failure', true, false, true],
      ['success', false, false, false], ['failure', false, false, false],
      ['cancelled', true, true, false], ['failure', true, true, false],
      ['success', true, true, false], ['failure', false, true, false],
    ]) {
      const context = {
        success: () => previous === 'success', failure: () => previous === 'failure', cancelled: () => cancelled,
        steps: { 'validate-sonarqube-server-credentials': { outcome: valid ? 'success' : 'failure' } },
      };
      assert.equal(evaluate(expression(step(source, 'Validate SonarQube Server credentials'), 'if'), context), !cancelled);
      assert.equal(evaluate(expression(step(source, 'SonarQube Server Scan'), 'if'), context), want);
      if (jobName === 'sonar') assert.equal(evaluate(expression(step(source, 'Download Dependency Check report (for SonarQube Server)'), 'if'), context), !cancelled);
    }
  }
});

test('forks and explicit reporting opt-out skip credentialed work while provider runtime still runs', () => {
  assert.doesNotMatch(workflow, /pull_request_target/);
  for (const [eventName, fork, input, runs, allowed] of [
    ['pull_request', false, '', true, 'none'], ['workflow_dispatch', false, '', true, 'none'],
    ['workflow_call', false, true, true, 'none'], ['workflow_call', false, '', true, 'none'],
    ['workflow_call', false, undefined, true, 'none'], ['workflow_call', false, 'false', true, 'none'],
    ['pull_request', true, '', false, 'sonar,dependency-check,dependency-check-providers'],
    ['workflow_call', false, false, false, 'sonar,dependency-check,dependency-check-providers'],
    ['workflow_dispatch', false, false, false, 'sonar,dependency-check,dependency-check-providers'],
    ['workflow_dispatch', true, '', true, 'none'],
  ]) {
    const context = { inputs: { run_reporting: input, bootstrap_server_main: false }, github: {
      event_name: eventName, event: eventName === 'pull_request' ? { pull_request: { user: { login: 'human' }, head: { repo: { fork } } } } : {},
    }, steps: { 'validate-sonarqube-server-credentials': { outcome: 'success' } } };
    for (const name of reportingJobs) assert.equal(evaluate(expression(job(name), 'if'), context), runs, name);
    for (const name of requiredJobs.filter(name => !reportingJobs.includes(name))) assert.equal(evaluate(expression(job(name), 'if'), context), true, name);
    for (const name of ['Validate SonarCloud credentials', 'SonarCloud Scan', 'Validate SonarQube Server credentials', 'SonarQube Server Scan']) {
      assert.equal(evaluate(expression(step(job('analyze-providers'), name), 'if'), context), runs, `${name}: ${eventName}/${fork}/${input}`);
    }
    // Diagnostic status functions must not bypass credentialed-work opt-out.
    for (const name of ['Validate SonarQube Server credentials', 'SonarQube Server Scan']) {
      assert.equal(evaluate(expression(step(job('analyze-providers'), name), 'if'), {
        ...context, success: () => false, failure: () => true,
      }), runs, `${name} after earlier failure: ${eventName}/${fork}/${input}`);
    }
    assert.equal(evaluate(expression(job('summary'), 'allow-skipped'), context), allowed);
  }
  for (const name of ['Apply monorepo pubspec overrides', 'Get dependencies', 'Run code generation (if needed)', 'Analyze code', 'Check formatting', 'Run tests with coverage', 'Upload coverage artifact']) {
    assert.doesNotMatch(step(job('analyze-providers'), name), /run_reporting|repo\.fork/);
  }
});

test('summary requires all nine jobs and rejects failure cancellation missing and unexpected skips', () => {
  const requirements = summaryRequirements();
  const dependencies = job('summary').match(/needs: \[([^\]]+)\]/)[1].split(',').map(name => name.trim());
  assert.deepEqual(new Set(dependencies), new Set(requiredJobs));
  for (const name of requiredJobs) {
    for (const result of ['success', 'failure', 'cancelled', 'skipped', 'unknown', undefined]) {
      const needs = successfulNeeds();
      if (result === undefined) delete needs[name];
      else needs[name].result = result;
      const execution = verify(needs, requirements);
      assert.equal(execution.status, result === 'success' ? 0 : 1, `${name}: ${result}`);
      if (result !== 'success') assert.ok(execution.stderr.includes(`${name}: ${result ?? 'missing'}`));
    }
  }
});

test('permitted reporting skips never tolerate failed reporting or skipped provider runtime', () => {
  for (const context of [
    { inputs: { run_reporting: false } },
    { github: { event_name: 'pull_request', event: { pull_request: { user: { login: 'human' }, head: { repo: { fork: true } } } } } },
  ]) {
    const requirements = summaryRequirements(context);
    const skipped = successfulNeeds();
    for (const name of reportingJobs) skipped[name].result = 'skipped';
    assert.equal(verify(skipped, requirements).status, 0);
    for (const name of requiredJobs) {
      for (const result of ['failure', 'cancelled', 'skipped', 'unknown', undefined]) {
        const needs = structuredClone(skipped);
        if (result === undefined) delete needs[name];
        else needs[name].result = result;
        assert.equal(verify(needs, requirements).status, reportingJobs.includes(name) && result === 'skipped' ? 0 : 1, `${name}: ${result}`);
      }
    }
  }
});

test('summary runs after verification failure and emits actual results without blanket success', () => {
  assert.equal(evaluate(expression(step(job('summary'), 'Generate summary'), 'if'), { success: () => false, failure: () => true }), true);
  for (const [changed] of outcomes) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      const needs = successfulNeeds();
      needs[changed].result = result;
      const output = generateSummary({ needs });
      for (const [name, , label] of outcomes) assert.ok(output.includes(`${label}: ${name === changed ? result : 'success'}`), `${name}: ${output}`);
      assert.doesNotMatch(output, /✅|workflow completed|checks passed|builds tested/i);
    }
  }
});

test('summary discloses unchecked core and all provider gates despite provider runtime success', () => {
  for (const [fork, input, reason] of [[true, '', /skipped for this fork PR/], [false, false, /Reporting was explicitly disabled/]]) {
    const needs = successfulNeeds();
    for (const name of reportingJobs) needs[name].result = 'skipped';
    const output = generateSummary({ needs, inputs: { run_reporting: input },
      github: { event_name: 'pull_request', event: { pull_request: { user: { login: 'human' }, head: { repo: { fork } } } } },
    });
    assert.match(output, reason);
    assert.match(output, /core and all four provider authenticated Sonar gates were not checked/);
    assert.match(output, /OWASP reporting was also skipped/);
    assert.match(output, /Provider tests, analysis and requested Sonar: success/);
    assert.match(output, /provider runtime success does not prove provider Sonar gates/i);
  }
});

test('Dependabot PRs skip only Sonar while provider runtime and OWASP still run', () => {
  const context = {
    github: {
      event_name: 'pull_request',
      event: { pull_request: { user: { login: 'dependabot[bot]' }, head: { repo: { fork: false } } } },
    },
    steps: { 'validate-sonarqube-server-credentials': { outcome: 'success' } },
  };
  assert.equal(evaluate(expression(job('sonar'), 'if'), context), false);
  assert.equal(evaluate(expression(job('dependency-check'), 'if'), context), true);
  assert.equal(evaluate(expression(job('dependency-check-providers'), 'if'), context), true);
  assert.equal(evaluate(expression(job('analyze-providers'), 'if'), context), true);
  for (const name of ['Validate SonarCloud credentials', 'SonarCloud Scan', 'Validate SonarQube Server credentials', 'SonarQube Server Scan']) {
    assert.equal(evaluate(expression(step(job('analyze-providers'), name), 'if'), context), false, name);
  }
  assert.equal(evaluate(expression(job('summary'), 'allow-skipped'), context), 'sonar');
  const requirements = summaryRequirements(context);
  const needs = successfulNeeds();
  needs.sonar.result = 'skipped';
  assert.equal(verify(needs, requirements).status, 0);
  needs['dependency-check'].result = 'skipped';
  assert.equal(verify(needs, requirements).status, 1);
  const output = generateSummary({
    needs: { ...successfulNeeds(), sonar: { result: 'skipped' } },
    ...context,
  });
  assert.match(output, /skipped for this Dependabot PR/);
  assert.match(output, /core and all four provider authenticated Sonar gates were not checked/);
  assert.match(output, /OWASP and other non-Sonar checks still ran/);
  assert.match(output, /provider runtime success does not prove provider Sonar gates/i);
});

test('gate regressions run in the existing analyze job and trigger both push and PR checks', () => {
  const header = workflow.split('jobs:')[0];
  assert.equal((header.match(/'\.github\/workflows\/analysis-flutter.test.mjs'/g) ?? []).length, 2);
  assert.equal((header.match(/'\.github\/dependabot\.yml'/g) ?? []).length, 2);
  assert.equal((header.match(/'\.github\/dependabot\.test\.mjs'/g) ?? []).length, 2);
  assert.match(step(job('analyze'), 'Setup Node for workflow tests'), /node-version: '24'/);
  const contract = step(job('analyze'), 'Test workflow gate behavior');
  assert.match(contract, /working-directory: \./);
  assert.match(
    contract,
    /run: node --test \.github\/workflows\/analysis-flutter\.test\.mjs \.github\/dependabot\.test\.mjs/,
  );
});

test('SDK floor probe pins oldest resolvable Flutter and secure-storage matrix covers latest 11.2.x', () => {
  const floor = job('analyze-sdk-floor');
  assert.match(floor, /flutter-version: \$\{\{ matrix\.flutter-version \}\}/);
  assert.match(floor, /flutter-version: \['3\.22\.0'\]/);
  assert.match(step(floor, 'Run tests'), /flutter test --test-randomize-ordering-seed random/);
  assert.match(step(floor, 'Analyze code'), /flutter analyze --no-fatal-infos --no-fatal-warnings/);
  const pluginMatrix = job('secure-storage-version-matrix');
  assert.match(pluginMatrix, /version: \['9\.0\.0', '9\.2\.4', '10\.3\.3', '11\.1\.1', '11\.2\.0'\]/);
});

function preservationHash(source) {
  // Only remote action refs on step-level YAML uses fields are mutable.
  // Preserve owner/repo/path, comments, inputs, shell text and all other bytes.
  const normalized = source.replace(/^(        uses: [a-zA-Z0-9][\w.-]*\/[\w.-]+(?:\/[\w.-]+)*@)[^\s#]+(?=[ \t]*(?:#.*)?$)/gm, '$1<action-ref>');
  return createHash('sha256').update(normalized).digest('hex');
}

function assertPreservedWorkflow(source = workflow) {
  // Independently derived from the original OPS-1773 base a0535a5, applying
  // only the remote-action-ref normalization above to the bounded job bodies.
  for (const [name, expected] of [
    ['provider-server-main', '06820a3c2f427a675ea6c43e3553c5742e8d6398602972be5f1ec46243269582'],
    ['build-platforms', '66f9888c50256af2ca7f12299f9e5aab4662265e7a8051b26c15a3e5bbfc0262'],
    ['smoke-test', '21b0dc93fa0c0c518f375aa9118ca25809d0f90d60a8d68a4c46759e6693bca5'],
    ['secure-storage-version-matrix', '5416fca071c85e1a0f0d491f9a990d0fbcced54e3b472f2462beda5e27e0b56c'],
  ]) assert.equal(preservationHash(job(name, source)), expected, name);
  assert.equal(preservationHash(job('analyze-providers', source).split('    steps:')[0]), 'b311bc204ecdf04cd037dddbfd049ef0adb8b07b715a475405e37dd65dbfc94e');
  assert.equal(preservationHash(job('analyze-providers', source).split('      - name: Resolve Sonar project version\n')[0]), '4da70713c14432f359e1e4ff0450ec7ae63b5ad299c2c5b9a42b6add3cfa98a2');
}

test('main baseline platform smoke and plugin major jobs preserve semantics across action ref updates', () => {
  assertPreservedWorkflow();
  for (const [eventName, bootstrap, expected] of [['push', false, true], ['workflow_dispatch', true, true], ['workflow_dispatch', false, false], ['pull_request', true, false], ['workflow_call', true, false]]) {
    assert.equal(evaluate(expression(job('provider-server-main'), 'if'), { inputs: { bootstrap_server_main: bootstrap, force_analysis: false }, github: { event_name: eventName } }), expected);
  }
  for (const context of [
    { inputs: { run_reporting: '', bootstrap_server_main: true, force_analysis: false } },
    { inputs: { run_reporting: '', bootstrap_server_main: false, force_analysis: false }, github: { event_name: 'push' } },
  ]) {
    for (const name of [...requiredJobs, 'summary']) assert.equal(evaluate(expression(job(name), 'if'), context), false, name);
  }
});

test('release force_analysis runs full analysis on push callers and skips the develop baseline', () => {
  const pushRelease = {
    inputs: { bootstrap_server_main: false, force_analysis: true, run_reporting: true },
    github: { event_name: 'push' },
  };
  assert.equal(evaluate(expression(job('provider-server-main'), 'if'), pushRelease), false);
  for (const name of ['analyze', 'dependency-check', 'dependency-check-providers', 'summary']) {
    assert.equal(evaluate(expression(job(name), 'if'), pushRelease), true, name);
  }
});

test('preservation and scanners accept routine references for the same remote actions', () => {
  let mutations = 0;
  for (const reference of ['v99.1.2', '1234567890abcdef1234567890abcdef12345678', 'releases/next']) {
    const updated = workflow.replace(/^(        uses: [a-zA-Z0-9][\w.-]*\/[\w.-]+(?:\/[\w.-]+)*@)[^\s#]+/gm, `$1${reference}`);
    if (updated !== workflow) mutations++;
    assertPreservedWorkflow(updated);
    assertScanners(updated);
  }
  assert.ok(mutations >= 2, 'at least two distinct ref updates must exercise normalization');
});

test('preservation rejects changed action identities and protected workflow semantics', () => {
  for (const [name, before, after] of [
    ['provider-server-main', 'uses: SonarSource/sonarqube-scan-action@', 'uses: OtherOwner/sonarqube-scan-action@'],
    ['provider-server-main', 'uses: SonarSource/sonarqube-scan-action@', 'uses: SonarSource/different-scan-action@'],
    ['provider-server-main', 'uses: actions/checkout@', 'uses: actions/checkout/different-path@'],
    ['provider-server-main', './.github/actions/sonar-project-version', './.github/actions/different-version'],
    ['provider-server-main', '-Dsonar.qualitygate.wait=true', '-Dsonar.qualitygate.wait=false'],
    ['provider-server-main', 'SONAR_TOKEN: ${{ secrets.SONAR_SERVER_TOKEN }}', 'SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}'],
    ['provider-server-main', 'SONAR_HOST_URL: ${{ secrets.SONAR_HOST_URL }}', 'SONAR_HOST_URL: https://unexpected.example'],
    ['provider-server-main', '-Dsonar.dart.lcov.reportPaths=coverage/lcov.info', '-Dsonar.dart.lcov.reportPaths=wrong/lcov.info'],
    ['provider-server-main', '-Dsonar.dart.analyzer.options.override=false', '-Dsonar.dart.analyzer.options.override=true'],
    ['provider-server-main', 'ref: develop', 'ref: main'],
    ['provider-server-main', '-Dsonar.scm.revision=${{ steps.baseline.outputs.sha }}', '-Dsonar.scm.revision=${{ github.sha }}'],
    ['provider-server-main', '-Dsonar.branch.name=main', '-Dsonar.branch.name=develop'],
    ['provider-server-main', "github.event_name == 'push'", "github.event_name == 'pull_request'"],
    ['provider-server-main', 'fetch-depth: 0', 'fetch-depth: 1'],
    ['provider-server-main', 'runs-on: ubuntu-latest', 'runs-on: windows-latest'],
    ['analyze-providers', 'flutter test --coverage', 'flutter test'],
    ['analyze-providers', 'cp pubspec_overrides.yaml.example pubspec_overrides.yaml', 'cp wrong.yaml pubspec_overrides.yaml'],
    ['analyze-providers', 'sonarKey: toggly-sdks-flutter-secure-storage', 'sonarKey: wrong-project'],
    ['secure-storage-version-matrix', "'11.1.1'", "'12.0.0'"],
  ]) {
    const original = job(name);
    assert.ok(original.includes(before), `${name}: missing mutation target ${before}`);
    const mutated = workflow.replace(original, original.replace(before, after));
    assert.throws(() => assertPreservedWorkflow(mutated), { code: 'ERR_ASSERTION' }, `${name}: ${before}`);
  }
  for (const name of ['sonar', 'analyze-providers']) {
    for (const [before, after] of [
      ['uses: SonarSource/sonarqube-scan-action@', 'uses: OtherOwner/sonarqube-scan-action@'],
      ['uses: SonarSource/sonarqube-scan-action@', 'uses: SonarSource/different-scan-action@'],
      ['uses: SonarSource/sonarqube-scan-action@', 'uses: SonarSource/sonarqube-scan-action/different-path@'],
      ['-Dsonar.qualitygate.wait=true', '-Dsonar.qualitygate.wait=false'],
      ['-Dsonar.dart.lcov.reportPaths=coverage/lcov.info', '-Dsonar.dart.lcov.reportPaths=wrong/lcov.info'],
    ]) {
      const original = job(name);
      assert.ok(original.includes(before), `${name}: missing mutation target ${before}`);
      const mutated = workflow.replace(original, original.replace(before, after));
      assert.throws(() => assertScanners(mutated), { code: 'ERR_ASSERTION' }, `${name}: ${before}`);
    }
  }
});

test('normalization retains shell text local action paths trailing comments and step inputs', () => {
  for (const [before, after] of [
    ['          uses: actions/checkout@v7', '          uses: actions/checkout@v8'],
    ['        uses: ./.github/actions/local@v1', '        uses: ./.github/actions/local@v2'],
    ['        uses: actions/checkout@v7 # required policy', '        uses: actions/checkout@v7 # weakened policy'],
    ['        uses: actions/checkout@v7\n        with:\n          ref: develop', '        uses: actions/checkout@v8\n        with:\n          ref: main'],
  ]) assert.notEqual(preservationHash(before), preservationHash(after));
});

test('core and provider runtime coverage artifacts overrides and trusted OWASP stay intact', () => {
  for (const name of ['analyze', 'analyze-providers']) {
    const source = job(name);
    assert.match(step(source, 'Analyze code'), /flutter analyze --no-fatal-infos --no-fatal-warnings/);
    assert.match(step(source, 'Run tests with coverage'), /flutter test --coverage --test-randomize-ordering-seed random/);
    assert.match(step(source, 'Run code generation (if needed)'), /flutter pub run build_runner build --delete-conflicting-outputs/);
    assert.match(step(source, 'Display coverage summary'), /coverage\/lcov.info/);
    assert.ok(step(source, 'Upload coverage artifact').includes(`name: flutter-coverage${name === 'analyze' ? '' : '-${{ matrix.dir }}'}`));
  }
  assert.match(step(job('analyze'), 'Verify dependencies'), /flutter pub get --enforce-lockfile/);
  assert.match(step(job('analyze-providers'), 'Apply monorepo pubspec overrides'), /cp pubspec_overrides.yaml.example pubspec_overrides.yaml\n.*cp example\/pubspec_overrides.yaml.example example\/pubspec_overrides.yaml/);
  for (const name of ['dependency-check', 'dependency-check-providers']) {
    const owasp = step(job(name), 'Run OWASP Dependency Check');
    for (const arg of ['--failOnCVSS 7', '--suppression .github/dependency-check-suppressions.xml', '--nvdApiKey ${{ secrets.NVD_API_KEY }}', '--enableExperimental', '--disableAssembly', '--disableRubygems', '--disableBundleAudit', '--disableNodeJS', '--disableNodeAudit', '--disablePyPkg', '--disablePyDist']) assert.ok(owasp.includes(arg), `${name}: ${arg}`);
    assert.match(step(job(name), 'Upload Dependency Check report'), /path: reports\//);
  }
});

test('Dependabot pub policy ignores own feature_flags_toggly path packages', () => {
  const dependabot = readFileSync(new URL('../dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabot, /package-ecosystem: pub[\s\S]*?dependency-name: "feature_flags_toggly\*"/);
});

test('Dependabot cargo policy targets the toggly-rust workspace root only', () => {
  const dependabot = readFileSync(new URL('../dependabot.yml', import.meta.url), 'utf8');
  assert.match(
    dependabot,
    /package-ecosystem: cargo\s*\n\s*directory: "\/toggly-rust"/,
  );
  assert.doesNotMatch(
    dependabot,
    /package-ecosystem: cargo\s*\n\s*directories:\s*\n\s*- "\*\*\/\*"/,
  );
});

test('Dependabot bundler policy ignores simplecov >= 1.4 for the Ruby 3.3 floor', () => {
  const dependabot = readFileSync(new URL('../dependabot.yml', import.meta.url), 'utf8');
  assert.match(
    dependabot,
    /package-ecosystem: bundler[\s\S]*?dependency-name: simplecov\s*\n\s*versions: \[\">=1\.4\.0\"\]/,
  );
});

test('Dependabot nuget policy ignores own Toggly.FeatureManagement packages', () => {
  const dependabot = readFileSync(new URL('../dependabot.yml', import.meta.url), 'utf8');
  assert.match(
    dependabot,
    /package-ecosystem: nuget[\s\S]*?dependency-name: "Toggly\.FeatureManagement\*"/,
  );
});
