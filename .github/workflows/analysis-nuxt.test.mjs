import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { failedRequiredJobs } from '../actions/verify-required-jobs/verify-required-jobs.mjs';

const workflow = readFileSync(new URL('./analysis-nuxt.yml', import.meta.url), 'utf8');
const packedHostRunner = readFileSync(
  new URL('../../Toggly.FeatureManagement.Nuxt/tests/hosts/run.mjs', import.meta.url),
  'utf8',
);

function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `missing ${name} job`);
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

function step(source, name) {
  const start = source.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `missing ${name} step`);
  const next = source.indexOf('\n      - name:', start + 1);
  return next === -1 ? source.slice(start) : source.slice(start, next);
}

test('Nuxt Sonar scans fail closed on missing credentials, scanner errors, and failed quality gates', () => {
  const sonar = job('sonar');
  assert.match(step(sonar, 'Validate SonarCloud credentials'), /test -n "\$\{SONAR_TOKEN\}"/);
  const serverCredentials = step(sonar, 'Validate SonarQube Server credentials');
  assert.match(serverCredentials, /id: validate-sonarqube-server-credentials/);
  assert.match(serverCredentials, /test -n "\$\{SONAR_SERVER_TOKEN\}" && test -n "\$\{SONAR_HOST_URL\}"/);

  for (const name of ['SonarCloud Scan', 'SonarQube Server Scan']) {
    const scan = step(sonar, name);
    assert.match(scan, /-Dsonar\.qualitygate\.wait=true/);
    assert.doesNotMatch(scan, /continue-on-error: true|\|\| true/);
    assert.match(scan, /-Dsonar\.issue\.ignore\.multicriteria=hookAwait/);
    assert.match(scan, /-Dsonar\.issue\.ignore\.multicriteria\.hookAwait\.ruleKey=typescript:S9382/);
    assert.match(scan, /-Dsonar\.issue\.ignore\.multicriteria\.hookAwait\.resourceKey=\*\*\/hooks\.ts/);
    assert.equal([...scan.matchAll(/-Dsonar\.issue\.ignore\.multicriteria\.[a-zA-Z0-9]+\.ruleKey=/g)].length, 1);
    assert.doesNotMatch(scan, /resourceKey=\*\*\/\*/);
  }

  assert.match(
    step(sonar, 'SonarQube Server Scan'),
    /if: \$\{\{ \(success\(\) \|\| failure\(\)\) && steps\.validate-sonarqube-server-credentials\.outcome == 'success' \}\}/,
  );
  const report = step(sonar, 'Report SonarQube Server quality gate');
  assert.match(report, /projectKey=toggly-sdks-nuxt/);
  assert.match(report, /Open issues:/);
});

function reportingIsSkipped(serializedRunReportingInput) {
  return serializedRunReportingInput === 'false';
}

test('Nuxt reporting jobs skip only when run_reporting is explicitly false', () => {
  const sonar = job('sonar');
  const dependencyCheck = job('dependency-check');
  const summary = job('summary');

  for (const reportingJob of [sonar, dependencyCheck]) {
    assert.match(reportingJob, /toJSON\(inputs\.run_reporting\) != 'false'/);
    assert.doesNotMatch(reportingJob, /github\.event_name != 'workflow_call'/);
  }
  assert.match(summary, /toJSON\(inputs\.run_reporting\) == 'false'/);
  assert.doesNotMatch(summary, /github\.event_name == 'workflow_call'/);

  for (const eventName of ['push', 'workflow_dispatch']) {
    assert.equal(reportingIsSkipped('false'), true, `${eventName} release call skips reporting`);
  }
  for (const eventName of ['pull_request', 'workflow_dispatch']) {
    assert.equal(reportingIsSkipped(''), false, `${eventName} direct analysis runs reporting`);
  }
});

test('packed host jobs stay on ubuntu-24.04 for Playwright consumer installs', () => {
  const packedHost = job('packed-host');
  assert.match(packedHost, /runs-on: ubuntu-24\.04/);
});

test('Nuxt analysis exercises Node 22/24/26 and current Nuxt 3/4 packed hosts', () => {
  const testJob = job('test');
  assert.match(testJob, /node-version: \['22', '24', '26'\]/);
  assert.doesNotMatch(testJob, /node-version: '20'/);

  const packedHost = job('packed-host');
  assert.match(packedHost, /node-version: \['22', '24', '26'\]/);
  assert.match(packedHost, /nuxt-version: \['3\.21\.11', '4\.6\.3', '4\.7\.1'\]/);
  assert.match(step(packedHost, 'Isolate Playwright browser cache'), /PLAYWRIGHT_BROWSERS_PATH=/);
  assert.match(
    step(packedHost, 'Isolate Playwright browser cache'),
    /ms-playwright-\$\{\{\s*matrix\.nuxt-version\s*\}\}-node\$\{\{\s*matrix\.node-version\s*\}\}/,
  );
  assert.doesNotMatch(packedHost, /4\.5\.2|3\.21\.1[^\d]/);

  const smoke = job('smoke-test');
  assert.match(smoke, /node-version: '22'/);
  assert.doesNotMatch(smoke, /node-version: '20'/);
});

test('packed host runner uses shared segments dist helper before packing', () => {
  assert.match(packedHostRunner, /ensureTogglySegmentsDist/);
  assert.doesNotMatch(
    packedHostRunner,
    /await run\('npm', \['run', 'build'\], segmentsRoot\)/,
  );
});

test('Nuxt summary requires Sonar and permits only explicit reporting skips', () => {
  const summary = job('summary');
  assert.match(summary, /required-jobs: test,smoke-test,packed-host,sonar,dependency-check/);
  assert.match(summary, /allow-skipped: \$\{\{ toJSON\(inputs\.run_reporting\) == 'false' && 'sonar,dependency-check' \|\| github\.event_name == 'pull_request' && github\.event\.pull_request\.user\.login == 'dependabot\[bot\]' && 'sonar' \|\| 'none' \}\}/);
  assert.match(job('sonar'), /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  assert.doesNotMatch(job('dependency-check'), /dependabot\[bot\]/);

  const needs = {
    test: { result: 'success' },
    'smoke-test': { result: 'success' },
    'packed-host': { result: 'success' },
    sonar: { result: 'failure' },
    'dependency-check': { result: 'success' },
  };
  const required = ['test', 'smoke-test', 'packed-host', 'sonar', 'dependency-check'];
  assert.deepEqual(failedRequiredJobs(needs, required), ['sonar']);
  needs.sonar.result = 'skipped';
  needs['dependency-check'].result = 'skipped';
  assert.deepEqual(failedRequiredJobs(needs, required), ['sonar', 'dependency-check']);
  assert.deepEqual(failedRequiredJobs(needs, required, ['sonar', 'dependency-check']), []);
});
