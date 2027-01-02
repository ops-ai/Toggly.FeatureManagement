import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const release = read('./cli-build-release.yml');
const distribution = read('./cli-distribute.yml');
const channels = ['homebrew', 'scoop', 'winget', 'chocolatey', 'apt-rpm'];

function job(workflow, name) {
  const block = workflow.split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/)[0];
  assert.ok(block, `Missing job ${name}`);
  return block;
}

// Run the actual inline Bash steps offline, with a temporary runner output file.
function runStep(name, env, setup = '') {
  const block = job(distribution, name).split('        run: |\n')[1];
  const script = block.replace(/^ {10}/gm, '');
  const directory = mkdtempSync(join(tmpdir(), 'cli-distribute-'));
  const output = join(directory, 'output');
  try {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-c', setup + script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: output, ...env },
    });
    assert.ifError(result.error);
    return { ...result, output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

test('only a successful publish calls distribution with the exact release tag and scoped secrets', () => {
  const caller = job(release, 'distribute');
  assert.match(caller, /needs: \[validate, create-release\]/);
  assert.match(caller, /if: needs\.validate\.outputs\.action == 'publish' && needs\.create-release\.result == 'success'/);
  assert.match(caller, /uses: \.\/\.github\/workflows\/cli-distribute\.yml/);
  assert.match(caller, /contents: read/);
  assert.doesNotMatch(caller, /secrets: inherit/);
  const tag = 'cli-v${{ needs.validate.outputs.version }}';
  assert.ok(job(release, 'create-release').includes(`tag_name: ${tag}`));
  assert.ok(caller.includes(`tag: ${tag}`));
  assert.match(distribution, /workflow_call:\n    inputs:\n      tag:\n        required: true/);
  assert.match(distribution, /release:\n    types: \[published\]/);
  assert.match(distribution, /workflow_dispatch:\n    inputs:\n      tag:/);
  const resolve = job(distribution, 'resolve');
  assert.match(resolve, /if: inputs\.tag != '' \|\| github\.event_name == 'workflow_dispatch' \|\| startsWith\(github\.event\.release\.tag_name, 'cli-v'\)/);
  assert.ok(resolve.includes('INPUT_TAG: ${{ inputs.tag }}'));
});

test('explicit and release tags bypass latest lookup, and unsafe tags never become job outputs', () => {
  for (const env of [{ INPUT_TAG: 'cli-v0.5.0', EVENT_TAG: 'cli-v0.4.0' }, { EVENT_TAG: 'cli-v0.5.0' }]) {
    const result = runStep('resolve', env, 'gh() { return 1; }\n');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /tag=cli-v0\.5\.0\nversion=0\.5\.0\n/);
  }
  for (const tag of ['java-v0.5.0', 'cli-v0.5', 'cli-v0.5.0$(id)', 'cli-v0.5.0\nversion=1.2.3']) {
    const result = runStep('resolve', { INPUT_TAG: tag });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.output, /^tag=|^version=/m);
  }
});

test('manual fallback can find the latest published CLI beyond the first page', () => {
  const setup = `gh() {
    [[ "$1 $2" == 'api --paginate' ]] || return 1
    jq -r "$5" <<< '[{"tag_name":"java-v2","draft":false},{"tag_name":"cli-v0.7.0","draft":true}]'
    jq -r "$5" <<< '[{"tag_name":"cli-v0.6.0","draft":false},{"tag_name":"cli-v0.5.0","draft":false}]'
  }\n`;
  const result = runStep('resolve', { GITHUB_REPOSITORY: 'test/fixture' }, setup);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^tag=cli-v0\.6\.0$/m);
});

test('each channel fails the run independently and the summary distinguishes a skipped publication', () => {
  const summary = job(distribution, 'summary');
  assert.match(summary, /if: always\(\)/);
  for (const channel of channels) {
    const block = job(distribution, channel);
    assert.match(block, /^    needs: resolve$/m);
    assert.doesNotMatch(block, /continue-on-error/);
    assert.ok(block.includes('publish: ${{ steps.secrets.outputs.present }}'));
    assert.ok(summary.includes(channel));
  }
  const jobs = {
    resolve: { result: 'success', outputs: { tag: 'cli-v0.5.0' } },
    winget: { result: 'failure', outputs: { publish: 'true' } },
    chocolatey: { result: 'success', outputs: { publish: 'false' } },
    homebrew: { result: 'success', outputs: { publish: 'true' } },
    scoop: { result: 'failure', outputs: { publish: 'false' } },
    'apt-rpm': { result: 'cancelled', outputs: {} },
  };
  const result = runStep('summary', { JOBS: JSON.stringify(jobs) });
  assert.equal(result.status, 0, result.stderr);
  for (const [name, { result: status }] of Object.entries(jobs)) {
    if (name === 'resolve') continue;
    const expected = name === 'chocolatey' ? 'publish skipped (credential missing)' : status;
    assert.ok(result.output.includes(`| ${name} | ${expected} |`), result.output);
  }
});

test('WinGet links to the canonical CLI documentation', () => {
  const locale = read('../../Toggly.CLI/packaging/winget/Opsai.TogglyCLI.locale.en-US.yaml.tmpl');
  const docs = 'https://docs.toggly.io/sdks/cli/';
  assert.ok(locale.includes(`PublisherSupportUrl: ${docs}\n`));
  assert.ok(locale.includes(`PackageUrl: ${docs}\n`));
  assert.ok(locale.includes(`Documentation: ${docs}\n`));
});

test('Chocolatey retries require a specific tag and skip every other channel', () => {
  assert.match(distribution.split('  workflow_dispatch:')[1], /chocolatey_only:\n[^\n]+\n        type: boolean\n        default: false/);
  for (const channel of channels) {
    const conditions = job(distribution, channel).match(/^    if: .*$/gm) ?? [];
    assert.deepEqual(conditions, channel === 'chocolatey' ? [] : ['    if: ${{ !inputs.chocolatey_only }}'], channel);
  }
  assert.ok(job(distribution, 'resolve').includes('CHOCOLATEY_ONLY: ${{ inputs.chocolatey_only }}'));
  const missing = runStep('resolve', { CHOCOLATEY_ONLY: 'true' }, 'gh() { exit 99; }\n');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /explicit.*tag/);
  assert.equal(missing.output, '');
  const retry = runStep('resolve', { CHOCOLATEY_ONLY: 'true', INPUT_TAG: 'cli-v0.5.0' });
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.output, 'tag=cli-v0.5.0\nversion=0.5.0\n');
});

test('Chocolatey metadata and description use the mirrored CDN icon', () => {
  const spec = read('../../Toggly.CLI/packaging/chocolatey/toggly-cli.nuspec.tmpl');
  const icon = 'https://cdn.jsdelivr.net/gh/ops-ai/toggly-cli-dist@main/assets/package-icon.png';
  assert.ok(spec.includes(`<iconUrl>${icon}</iconUrl>`));
  assert.ok(spec.includes(`![Toggly](${icon})`));
});

test('WinGet uses matching 1.28.0 schemas and keeps the token off the command line', () => {
  for (const [suffix, type] of [['', 'version'], ['.installer', 'installer'], ['.locale.en-US', 'defaultLocale']]) {
    const template = read(`../../Toggly.CLI/packaging/winget/Opsai.TogglyCLI${suffix}.yaml.tmpl`);
    assert.ok(template.includes(`$schema=https://aka.ms/winget-manifest.${type}.1.28.0.schema.json`));
    assert.ok(template.includes(`ManifestType: ${type}\nManifestVersion: 1.28.0\n`));
  }
  const winget = job(distribution, 'winget');
  assert.ok(winget.includes('WINGET_CREATE_GITHUB_TOKEN: ${{ secrets.WINGET_TOKEN }}'));
  assert.ok(winget.includes('GH_TOKEN: ${{ secrets.WINGET_TOKEN }}'));
  assert.ok(winget.includes('Toggly.CLI/packaging/scripts/winget-prepare-submit.sh'));
  assert.match(winget, /if: steps\.secrets\.outputs\.present == 'true' && steps\.prepare\.outputs\.skip_submit != 'true'/);
  assert.match(winget, /wingetcreate\.exe submit \$manifestDir$/m);
  assert.match(winget, /aka\.ms\/wingetcreate\/latest/);
  assert.doesNotMatch(winget, /--token/);
});

test('winget-prepare-submit skips when published or open, and force-syncs the fork', () => {
  const script = read('../../Toggly.CLI/packaging/scripts/winget-prepare-submit.sh');
  assert.match(script, /gh repo sync "\$FORK" --source "\$UPSTREAM" --force/);
  assert.match(script, /gh search prs/);
  assert.match(script, /skip_submit true/);

  const scriptPath = new URL('../../Toggly.CLI/packaging/scripts/winget-prepare-submit.sh', import.meta.url).pathname;
  const stubDir = mkdtempSync(join(tmpdir(), 'winget-gh-'));
  const stubGh = join(stubDir, 'gh');
  const stubOut = join(stubDir, 'output');

  function runPrepare(ghBody) {
    writeFileSync(stubGh, `#!/usr/bin/env bash\nset -euo pipefail\n${ghBody}\n`, { mode: 0o755 });
    writeFileSync(stubOut, '');
    return spawnSync('bash', [scriptPath, '0.6.0'], {
      encoding: 'utf8',
      env: {
        PATH: `${stubDir}:${process.env.PATH}`,
        GH_TOKEN: 'test-token',
        GITHUB_OUTPUT: stubOut,
      },
    });
  }

  try {
    const published = runPrepare(`
case "$*" in
  "api repos/microsoft/winget-pkgs/contents/manifests/o/Opsai/TogglyCLI/0.6.0 --silent") exit 0 ;;
  *) echo "unexpected gh \$*" >&2; exit 99 ;;
esac`);
    assert.equal(published.status, 0, published.stderr);
    assert.match(published.stdout, /skipping submit/);
    assert.match(readFileSync(stubOut, 'utf8'), /^skip_submit=true$/m);

    const openPr = runPrepare(`
case "\$*" in
  "api repos/microsoft/winget-pkgs/contents/manifests/o/Opsai/TogglyCLI/0.6.0 --silent") exit 1 ;;
  "search prs --repo microsoft/winget-pkgs --state open --limit 10 Opsai.TogglyCLI 0.6.0 --json number --jq length") echo 1 ;;
  *) echo "unexpected gh \$*" >&2; exit 99 ;;
esac`);
    assert.equal(openPr.status, 0, openPr.stderr + openPr.stdout);
    assert.match(openPr.stdout, /open winget-pkgs PR/);
    assert.match(readFileSync(stubOut, 'utf8'), /^skip_submit=true$/m);

    const synced = runPrepare(`
case "\$*" in
  "api repos/microsoft/winget-pkgs/contents/manifests/o/Opsai/TogglyCLI/0.6.0 --silent") exit 1 ;;
  "search prs --repo microsoft/winget-pkgs --state open --limit 10 Opsai.TogglyCLI 0.6.0 --json number --jq length") echo 0 ;;
  "api user --jq .login") echo scattered-code ;;
  "repo view scattered-code/winget-pkgs") exit 0 ;;
  "repo sync scattered-code/winget-pkgs --source microsoft/winget-pkgs --force") exit 0 ;;
  *) echo "unexpected gh \$*" >&2; exit 99 ;;
esac`);
    assert.equal(synced.status, 0, synced.stderr + synced.stdout);
    assert.match(synced.stdout, /fork synced; ready to submit/);
    assert.match(readFileSync(stubOut, 'utf8'), /^skip_submit=false$/m);

    const failedSync = runPrepare(`
case "\$*" in
  "api repos/microsoft/winget-pkgs/contents/manifests/o/Opsai/TogglyCLI/0.6.0 --silent") exit 1 ;;
  "search prs --repo microsoft/winget-pkgs --state open --limit 10 Opsai.TogglyCLI 0.6.0 --json number --jq length") echo 0 ;;
  "api user --jq .login") echo scattered-code ;;
  "repo view scattered-code/winget-pkgs") exit 0 ;;
  "repo sync scattered-code/winget-pkgs --source microsoft/winget-pkgs --force") exit 1 ;;
  *) echo "unexpected gh \$*" >&2; exit 99 ;;
esac`);
    assert.equal(failedSync.status, 1);
    assert.match(failedSync.stderr, /Failed to sync scattered-code\/winget-pkgs/);
    assert.match(failedSync.stderr, /classic PAT with public_repo/);
    assert.equal(readFileSync(stubOut, 'utf8'), '');

    const noFork = runPrepare(`
case "\$*" in
  "api repos/microsoft/winget-pkgs/contents/manifests/o/Opsai/TogglyCLI/0.6.0 --silent") exit 1 ;;
  "search prs --repo microsoft/winget-pkgs --state open --limit 10 Opsai.TogglyCLI 0.6.0 --json number --jq length") echo 0 ;;
  "api user --jq .login") echo scattered-code ;;
  "repo view scattered-code/winget-pkgs") exit 1 ;;
  *) echo "unexpected gh \$*" >&2; exit 99 ;;
esac`);
    assert.equal(noFork.status, 0, noFork.stderr + noFork.stdout);
    assert.match(noFork.stdout, /no fork .* yet/);
    assert.match(readFileSync(stubOut, 'utf8'), /^skip_submit=false$/m);
  } finally {
    rmSync(stubDir, { recursive: true });
  }
});
