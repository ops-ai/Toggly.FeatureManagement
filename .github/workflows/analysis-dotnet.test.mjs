import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadDotnetInventory, repoRoot, validateSources } from '../package-registry/dotnet-inventory.mjs';
import { readCommonVersion } from '../package-registry/dotnet-version.mjs';

const workflow = readFileSync(new URL('./analysis-dotnet.yml', import.meta.url), 'utf8');

function step(name) {
  const start = workflow.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `missing ${name} step`);
  const end = workflow.indexOf('\n      - ', start + 1);
  return workflow.slice(start, end === -1 ? undefined : end);
}

function runScript(name) {
  const lines = step(name).split('\n');
  const start = lines.indexOf('        run: |');
  if (start === -1) {
    const inline = lines.find(line => line.startsWith('        run: '));
    assert.ok(inline, `missing ${name} run script`);
    return inline.slice('        run: '.length).replaceAll(/\$\{\{[^}]+\}\}/g, 'fixture');
  }
  return lines.slice(start + 1)
    .filter(line => line === '' || line.startsWith('          '))
    .map(line => line.slice(10))
    .join('\n')
    .replaceAll(/\$\{\{[^}]+\}\}/g, 'fixture');
}

function scan(overrides = {}, withCredentialGuard = false, scanSteps = ['Begin SonarQube Server Scan']) {
  const directory = mkdtempSync(join(tmpdir(), 'dotnet-sonar-gate-'));
  const log = join(directory, 'scan.log');
  writeFileSync(log, '');
  writeFileSync(join(directory, 'dotnet'), `#!/usr/bin/env bash
printf 'CALL\\n' >> "$SCAN_LOG"
printf '%s\\n' "$@" >> "$SCAN_LOG"
if [[ "$SCAN_FAIL" = 1 ]]; then exit 42; fi
if [[ "$1" = sonarscanner && "$2" = end ]]; then exit "\${SCAN_END_EXIT:-0}"; fi
`, { mode: 0o755 });
  writeFileSync(join(directory, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  try {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', (withCredentialGuard ? `${runScript('Validate Sonar credentials')}\n${runScript('Begin SonarCloud Scan')}\n` : '') + scanSteps.map(runScript).join('\n')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        SCAN_LOG: log,
        SCAN_FAIL: '0',
        SCAN_END_EXIT: '0',
        GITHUB_EVENT_NAME: 'pull_request',
        PR_NUMBER: '702',
        PR_SOURCE_BRANCH: 'catalog-updates',
        PR_BASE_BRANCH: 'develop',
        PR_HEAD_SHA: 'example-pr-head',
        SONAR_TOKEN: 'cloud-test-token',
        SONAR_SERVER_TOKEN: 'test-token',
        SONAR_HOST_URL: 'https://sonar.example.test',
        GITHUB_WORKSPACE: '/tmp/sdk-fixture',
        ...overrides,
      },
    });
    const calls = readFileSync(log, 'utf8').split('CALL\n').filter(Boolean).map(value => value.trim().split('\n'));
    return { result, calls };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('Cloud begin requests a waited quality gate for PR, dispatch and call analyses', () => {
  for (const eventName of ['pull_request', 'workflow_dispatch', 'workflow_call']) {
    const { result, calls } = scan({ GITHUB_EVENT_NAME: eventName }, false, ['Begin SonarCloud Scan']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['sonarscanner', 'begin']);
    assert.ok(calls[0].includes('/d:sonar.host.url=https://sonarcloud.io'));
    assert.ok(calls[0].includes('/d:sonar.qualitygate.wait=true'), `${eventName} did not request a waited Cloud gate`);
  }
});

test('Cloud end succeeds on a passed gate and propagates scanner or gate failure before Server begins', () => {
  const end = step('End SonarCloud Scan');
  assert.match(end, /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  assert.doesNotMatch(end, /continue-on-error:|if: always\(\)|\|\| true/);
  for (const exitCode of [0, 1, 42]) {
    const { result, calls } = scan({ SCAN_END_EXIT: String(exitCode) }, false, ['End SonarCloud Scan', 'Begin SonarQube Server Scan']);
    assert.equal(result.status, exitCode, result.stderr);
    assert.deepEqual(calls[0], ['sonarscanner', 'end', '/d:sonar.token=cloud-test-token']);
    assert.equal(calls.length, exitCode === 0 ? 2 : 1);
  }
});

test('required summary rejects failed analyze even when dependency reporting is intentionally skipped', () => {
  const summary = workflow.slice(workflow.indexOf('  summary:'));
  const verifier = summary.slice(summary.indexOf('      - name: Verify required jobs passed'));
  assert.match(verifier, /uses: \.\/\.github\/actions\/verify-required-jobs/);
  const requiredJobs = verifier.match(/required-jobs: (.+)/)?.[1];
  assert.ok(requiredJobs);
  const action = readFileSync(new URL('../actions/verify-required-jobs/action.yml', import.meta.url), 'utf8');
  const script = action.match(/      run: (.+)/)?.[1];
  assert.ok(script);
  for (const reporting of [true, false]) {
    for (const analyze of ['success', 'failure']) {
      const needs = {
        analyze: { result: analyze },
        'dependency-check': { result: reporting ? 'success' : 'skipped' },
        'build-cli': { result: 'success' },
        'pack-packages': { result: 'success' },
        'embedded-consumer': { result: 'success' },
        'smoke-test': { result: 'success' },
        'blazor-runtime': { result: 'success' },
      };
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_ACTION_PATH: join(repoRoot, '.github/actions/verify-required-jobs'),
          NEEDS_JSON: JSON.stringify(needs),
          REQUIRED_JOBS: requiredJobs,
          ALLOW_SKIPPED: reporting ? 'none' : 'dependency-check',
        },
      });
      assert.equal(result.status, analyze === 'success' ? 0 : 1, result.stderr);
      if (analyze === 'failure') assert.match(result.stderr, /analyze: failure/);
    }
  }
});

test('analyze checks out the PR head and supplies each PR field to Server begin', () => {
  const checkout = step('Checkout code');
  assert.match(checkout, /ref: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);

  const begin = step('Begin SonarQube Server Scan');
  for (const [variable, expression] of [
    ['PR_NUMBER', 'github.event.pull_request.number'],
    ['PR_SOURCE_BRANCH', 'github.event.pull_request.head.ref'],
    ['PR_BASE_BRANCH', 'github.event.pull_request.base.ref'],
    ['PR_HEAD_SHA', 'github.event.pull_request.head.sha'],
  ]) {
    assert.ok(begin.includes(`${variable}: \${{ ${expression} }}`), `${variable} must come from PR metadata`);
  }

  const { result, calls } = scan();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls.length, 1);
  for (const argument of [
    '/d:sonar.pullrequest.key=702',
    '/d:sonar.pullrequest.branch=catalog-updates',
    '/d:sonar.pullrequest.base=develop',
    '/d:sonar.scm.revision=example-pr-head',
    '/d:sonar.qualitygate.wait=true',
  ]) {
    assert.ok(calls[0].includes(argument), `missing scanner argument: ${argument}`);
  }
});

test('missing PR metadata fails before starting a Server scan', () => {
  for (const field of ['PR_NUMBER', 'PR_SOURCE_BRANCH', 'PR_BASE_BRANCH', 'PR_HEAD_SHA']) {
    const { result, calls } = scan({ [field]: '' });
    assert.notEqual(result.status, 0, `${field} was accepted`);
    assert.equal(calls.length, 0, `${field} started a scan`);
  }
});

test('dispatch and call analyses wait for their branch gate without empty PR properties', () => {
  for (const eventName of ['workflow_dispatch', 'workflow_call']) {
    const { result, calls } = scan({ GITHUB_EVENT_NAME: eventName, PR_NUMBER: '', PR_SOURCE_BRANCH: '', PR_BASE_BRANCH: '', PR_HEAD_SHA: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('/d:sonar.qualitygate.wait=true'));
    assert.ok(calls[0].every(argument => !argument.startsWith('/d:sonar.pullrequest.') && !argument.startsWith('/d:sonar.scm.revision=')));
  }
});

test('repeated Server scanner failure fails the job', () => {
  const { result, calls } = scan({ SCAN_FAIL: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(calls.length, 6);
  const end = step('End SonarQube Server Scan');
  assert.match(end, /dotnet sonarscanner end /);
  assert.match(end, /for attempt in 1 2 3 4 5 6/);
  assert.doesNotMatch(end, /continue-on-error: true|\|\| true/);
});

test('Server end retries a transient scanner failure then fails closed', () => {
  const { result, calls } = scan({ SCAN_END_EXIT: '1' }, false, ['End SonarQube Server Scan']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[0].slice(0, 3), ['sonarscanner', 'end', '/d:sonar.token=test-token']);

  const passed = scan({ SCAN_END_EXIT: '0' }, false, ['End SonarQube Server Scan']);
  assert.equal(passed.result.status, 0, passed.result.stderr);
  assert.equal(passed.calls.length, 1);
});

test('.NET analysis scans and covers the CLI executable', () => {
  const sourceInclusion = /sonar\.inclusions=.*Toggly\.CLI\/\*\*/g;

  assert.equal([...workflow.matchAll(sourceInclusion)].length, 2);
  assert.match(
    workflow,
    /dotnet test Toggly\.CLI\.Tests\/Toggly\.CLI\.Tests\.csproj[\s\S]*--collect:"XPlat Code Coverage"/,
  );
  assert.match(
    workflow,
    /Build every additional \.NET family inside the server scanner[\s\S]*dotnet build Toggly\.CLI\.Tests\/Toggly\.CLI\.Tests\.csproj -c Release/,
  );
  assert.match(
    workflow,
    /name: Verify \.NET analysis workflow contract\s+run: node --test \.github\/workflows\/analysis-dotnet\.test\.mjs/,
  );
});

test('coverage merge preserves full Cobertura and imports only non-C# generic coverage', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dotnet-coverage-merge-'));
  const log = join(directory, 'reports.log');
  writeFileSync(log, '');
  writeFileSync(join(directory, 'reportgenerator'), `#!/usr/bin/env bash
printf 'CALL\\n' >> "$REPORT_LOG"
printf '%s\\n' "$@" >> "$REPORT_LOG"
`, { mode: 0o755 });
  try {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', runScript('Merge coverage reports')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, REPORT_LOG: log },
    });
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(log, 'utf8').split('CALL\n').filter(Boolean).map(value => value.trim().split('\n'));
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.ok(call.includes('-reports:**/TestResults/**/coverage.opencover.xml'));
      assert.ok(call.includes('-targetdir:coverage-report'));
      assert.ok(call.includes('-assemblyfilters:-*Tests*'));
    }
    assert.ok(calls[0].includes('-reporttypes:Cobertura'));
    assert.ok(calls[0].every(argument => !argument.startsWith('-filefilters:')));
    assert.ok(calls[1].includes('-reporttypes:SonarQube'));
    assert.ok(calls[1].includes('-filefilters:-*.cs'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const name of ['Begin SonarCloud Scan', 'Begin SonarQube Server Scan']) {
    assert.match(step(name), /sonar\.cs\.opencover\.reportsPaths=.*TestResults\/\*\*\/coverage\.opencover\.xml/);
    assert.match(step(name), /sonar\.javascript\.lcov\.reportPaths=/);
    assert.match(step(name), /sonar\.coverageReportPaths=.*coverage-report\/SonarQube\.xml/);
  }
});

test('both scanners and summary use one validated common package version', () => {
  const versionStep = step('Read common .NET package version');
  assert.match(versionStep, /id: analysis_version/);
  assert.equal(workflow.split('- name: Read common .NET package version').length - 1, 1);
  assert.doesNotMatch(workflow, /gittools\/actions\/gitversion|steps\.gitversion/);
  const directory = mkdtempSync(join(tmpdir(), 'dotnet-analysis-output-'));
  try {
    const output = join(directory, 'output');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', runScript('Read common .NET package version')], {
      encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    const packages = validateSources(loadDotnetInventory());
    const commonVersion = readCommonVersion(join(repoRoot, packages[0].manifest));
    assert.equal(readFileSync(output, 'utf8'), `version=${commonVersion}\n`);
    const fixture = join(directory, 'fixture');
    const registry = join(fixture, '.github/package-registry');
    mkdirSync(registry, { recursive: true });
    for (const file of ['dotnet-ci.mjs', 'dotnet-inventory.mjs', 'dotnet-version.mjs', 'verify-nuget-metadata.mjs']) {
      copyFileSync(new URL(`../package-registry/${file}`, import.meta.url), join(registry, file));
    }
    mkdirSync(join(fixture, 'Fixture'));
    writeFileSync(join(registry, 'nuget-packages.json'), JSON.stringify({
      sdkRoot: 'Fixture', changelog: 'Fixture/CHANGELOG.md',
      packages: [{ id: 'Fixture', project: 'Fixture.csproj' }],
    }));
    writeFileSync(join(fixture, 'Fixture/Fixture.csproj'), '<Project />');
    writeFileSync(join(fixture, 'Fixture/CHANGELOG.md'), '# Fixture');
    const manifest = join(fixture, 'Fixture/Directory.Build.props');
    for (const version of ['3.12.7', '3.12.7-rc.1', '3.12.7+build.01', '3.12.7-rc.1+build.01']) {
      writeFileSync(manifest, `<Project><Version>${version}</Version></Project>`);
      rmSync(output);
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', runScript('Read common .NET package version')], {
        cwd: fixture, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readCommonVersion(manifest), version);
      assert.equal(readFileSync(output, 'utf8'), `version=${readCommonVersion(manifest)}\n`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const name of ['Begin SonarCloud Scan', 'Begin SonarQube Server Scan']) {
    assert.match(step(name), /\/v:"\$\{\{ steps\.analysis_version\.outputs\.version \}\}"/);
  }
  assert.match(step('Test Summary'), /Version:\*\* \$\{\{ steps\.analysis_version\.outputs\.version \}\}/);
});

test('credential preflight fails without leaking values or starting either scanner', () => {
  const guard = step('Validate Sonar credentials');
  assert.match(guard, /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  assert.doesNotMatch(guard, /continue-on-error:/);
  assert.ok(workflow.indexOf('- name: Validate Sonar credentials') < workflow.indexOf('- name: Begin SonarCloud Scan'));
  for (const field of ['SONAR_TOKEN', 'SONAR_SERVER_TOKEN', 'SONAR_HOST_URL']) {
    assert.ok(guard.includes(`${field}: \${{ secrets.${field} }}`));
    const { result, calls } = scan({ [field]: '' }, true);
    assert.notEqual(result.status, 0, `${field} was accepted`);
    assert.equal(calls.length, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), field);
  }
  const { result, calls } = scan({ GITHUB_EVENT_NAME: 'workflow_call' }, true);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls.length, 2);
  assert.equal(result.stdout, '');
});

test('core test failures prevent scanner uploads and Server analysis', () => {
  const core = step('Run core tests');
  assert.doesNotMatch(core, /continue-on-error:|if:|\|\| true/);
  for (const name of ['End SonarCloud Scan', 'Begin SonarQube Server Scan', 'End SonarQube Server Scan']) {
    assert.ok(workflow.indexOf(`- name: ${name}`) > workflow.indexOf('- name: Run core tests'));
    assert.doesNotMatch(step(name), /continue-on-error:|if: always\(\)|\|\| true/);
    assert.match(step(name), /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  }
});

test('reporting false skips only dependency reporting and allows that exact summary skip', () => {
  const analyze = workflow.slice(workflow.indexOf('  analyze:'), workflow.indexOf('  dependency-check:'));
  assert.doesNotMatch(analyze, /if:.*run_reporting/);
  const dependency = workflow.slice(workflow.indexOf('  dependency-check:'), workflow.indexOf('  build-cli:'));
  assert.match(dependency, /if: \$\{\{ toJSON\(inputs\.run_reporting\) != 'false' \}\}/);
  assert.doesNotMatch(dependency, /dependabot\[bot\]/);
  assert.match(workflow.slice(workflow.indexOf('  summary:')), /allow-skipped: \$\{\{ toJSON\(inputs\.run_reporting\) == 'false' && 'dependency-check' \|\| 'none' \}\}/);
  for (const name of [
    'Validate Sonar credentials',
    'Begin SonarCloud Scan',
    'End SonarCloud Scan',
    'Begin SonarQube Server Scan',
    'End SonarQube Server Scan',
    'Report SonarQube Server quality gate',
  ]) {
    assert.match(step(name), /github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'/);
  }
  const { result, calls } = scan({ GITHUB_EVENT_NAME: 'workflow_call', SONAR_TOKEN: '' }, true);
  assert.notEqual(result.status, 0);
  assert.equal(calls.length, 0);
  assert.equal(result.stderr.trim(), 'SONAR_TOKEN');
});

test('required jobs install GA .NET 11 and exercise net11.0 in the TFM matrix', () => {
  const analyze = workflow.slice(workflow.indexOf('  analyze:'), workflow.indexOf('  dependency-check:'));
  const pack = workflow.slice(workflow.indexOf('  pack-packages:'), workflow.indexOf('  embedded-consumer:'));
  const embedded = workflow.slice(workflow.indexOf('  embedded-consumer:'), workflow.indexOf('  smoke-test:'));
  const blazor = workflow.slice(workflow.indexOf('  blazor-runtime:'), workflow.indexOf('  summary:'));

  for (const [name, job] of [
    ['analyze', analyze],
    ['pack-packages', pack],
  ]) {
    assert.match(job, /11\.0\.x/, `${name} must install .NET 11 GA`);
    assert.doesNotMatch(job, /dotnet-quality:\s*'preview'/, `${name} must not use preview quality`);
    assert.doesNotMatch(job, /ExcludeNet11Preview/, `${name} must not strip net11`);
  }

  assert.match(analyze, /frameworks=\(.*net11\.0\)/);
  assert.match(embedded, /framework: \[net8\.0, net9\.0, net10\.0, net11\.0\]/);
  assert.match(blazor, /framework: net11\.0/);
  assert.doesNotMatch(workflow, /test-net11-preview:|client-net11-preview:|blazor-runtime-net11-preview:/);
  assert.doesNotMatch(workflow, /dotnet-quality:\s*'preview'/);

  const summary = workflow.slice(workflow.indexOf('  summary:'));
  assert.match(summary, /required-jobs: analyze,dependency-check,build-cli,pack-packages,embedded-consumer,smoke-test,blazor-runtime/);

  const props = readFileSync(new URL('../../Toggly.FeatureManagement.NET/Directory.Build.props', import.meta.url), 'utf8');
  assert.doesNotMatch(props, /TogglyNet11Tfm|ExcludeNet11Preview|IncludeNet11Preview/);
});

function jobBlock(text, id, nextId) {
  const start = text.indexOf(`\n  ${id}:\n`);
  assert.notEqual(start, -1, `missing job ${id}`);
  const end = text.indexOf(`\n  ${nextId}:\n`, start + 1);
  assert.notEqual(end, -1, `missing job ${nextId} after ${id}`);
  return text.slice(start, end);
}

function sdkChannels(job) {
  const match = job.match(/dotnet-version:\s*\|\n((?:[ \t]+\d+\.\d+\.x\n)+)/);
  assert.ok(match, 'missing multiline SDK list');
  return match[1].trim().split(/\s+/);
}

test('release validate installs the ASP.NET Core runtimes the solution tests execute', () => {
  const release = readFileSync(new URL('./sdk-dotnet-release.yml', import.meta.url), 'utf8');
  const validate = jobBlock(release, 'validate', 'gates');
  const analyze = jobBlock(workflow, 'analyze', 'dependency-check');
  // ubuntu-latest is 26.04 and has no Microsoft.AspNetCore.App 3.1 or 5.0.
  // Parity.Tests still runs those TFMs via `dotnet test` on the solution.
  assert.match(validate, /runs-on: ubuntu-22\.04/);
  const installed = sdkChannels(validate);
  for (const channel of sdkChannels(analyze)) {
    assert.ok(installed.includes(channel), `validate missing analysis SDK ${channel}`);
  }
  assert.ok(installed.includes('3.1.x'));
  assert.ok(installed.includes('5.0.x'));
  assert.match(jobBlock(release, 'gates', 'sign'), /uses: \.\/\.github\/workflows\/analysis-dotnet\.yml/);
  assert.match(jobBlock(release, 'sign', 'publish'), /needs: \[validate, gates\]/);
  assert.match(jobBlock(release, 'sign', 'publish'), /runs-on: ubuntu-latest/);
  assert.match(jobBlock(release, 'publish', 'release'), /runs-on: ubuntu-latest/);
});

test('legacy parity TFMs use an xunit adapter that actually loads and empty runs fail', () => {
  const project = readFileSync(new URL('../../Toggly.FeatureManagement.NET/Toggly.FeatureManagement.Parity.Tests/Toggly.FeatureManagement.Parity.Tests.csproj', import.meta.url), 'utf8');
  const legacy = project.slice(
    project.indexOf("== 'netcoreapp3.1'"),
    project.indexOf("!= 'netcoreapp3.1'"),
  );
  assert.match(legacy, /xunit\.runner\.visualstudio" Version="2\.4\.5"/);
  assert.match(legacy, /Include="xunit" Version="2\.4\.2"/);
  assert.doesNotMatch(legacy, /Version="2\.8\.2"/);
  const ci = readFileSync(new URL('../package-registry/dotnet-ci.mjs', import.meta.url), 'utf8');
  assert.match(ci, /Toggly\.FeatureManagement\.sln[\s\S]*RunConfiguration\.TreatNoTestsAsError=true/);
  assert.match(step('Run filter-parity and variant-allocator corpus tests'), /RunConfiguration\.TreatNoTestsAsError=true/);
});
