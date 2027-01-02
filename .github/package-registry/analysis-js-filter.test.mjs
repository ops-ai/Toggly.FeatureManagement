import test from 'node:test';
import assert from 'node:assert/strict';
import { filterAnalysisJs } from './analysis-js-filter.mjs';

test('all includes default required jobs and full matrix', () => {
  const r = filterAnalysisJs('all');
  assert.equal(r.filter, 'all');
  assert.ok(r.testMatrix.length >= 10);
  assert.ok(r.requiredJobs.includes('test'));
  assert.ok(r.requiredJobs.includes('solidstart-host'));
  assert.ok(r.requiredJobs.includes('test-astro-hosts'));
  assert.ok(r.requiredJobs.includes('test-gatsby-hosts'));
  assert.equal(r.runTestAstroHosts, true);
  assert.equal(r.runTestGatsbyHosts, true);
  assert.equal(r.needSharedDeps, true);
  assert.equal(r.testMatrix.filter((row) => row.sdk === 'Gatsby').length, 3);
});

test('SolidJS-only skips shared deps artifact', () => {
  const r = filterAnalysisJs('SolidJS');
  assert.equal(r.needSharedDeps, false);
  assert.equal(r.runTest, true);
});

test('Gatsby-only restores shared declarations for its linked Segments dependency', () => {
  const result = filterAnalysisJs('Gatsby');
  assert.equal(result.needSharedDeps, true);
  assert.deepEqual(result.testMatrix, [
    {
      sdk: 'Gatsby',
      path: 'Toggly.FeatureManagement.Gatsby',
      'test-cmd': 'npm run test:coverage',
      'node-version': '22.x',
      'has-lint': false,
      'skip-coverage-upload': true,
    },
    {
      sdk: 'Gatsby',
      path: 'Toggly.FeatureManagement.Gatsby',
      'test-cmd': 'npm run test:coverage',
      'node-version': '24.x',
      'has-lint': false,
    },
    {
      sdk: 'Gatsby',
      path: 'Toggly.FeatureManagement.Gatsby',
      'test-cmd': 'npm run test:coverage',
      'node-version': '26.x',
      'has-lint': false,
      'skip-coverage-upload': true,
    },
  ]);
  assert.equal(result.requiredJobs, 'sonar,dependency-check,test,test-gatsby-hosts');
  assert.equal(result.runTest, true);
  assert.equal(result.runTestGatsbyHosts, true);
  assert.equal(result.runSolidstartHost, false);
  assert.equal(result.runTestCurrentBrowserHosts, false);
  assert.equal(result.runTestDocusaurusHost, false);
  assert.equal(result.runTestAstroHosts, false);
});

test('Gatsby mixed with standalone SDKs still requires shared declarations', () => {
  const result = filterAnalysisJs('Client-Core,Gatsby,SolidJS');
  assert.equal(result.needSharedDeps, true);
  assert.deepEqual(
    [...new Set(result.testMatrix.map(({ sdk }) => sdk))],
    ['Client-Core', 'SolidJS', 'Gatsby'],
  );
  assert.deepEqual(
    result.testMatrix.filter((row) => row.sdk === 'SolidJS').map((row) => row['node-version']),
    ['22.x', '24.x', '26.x'],
  );
  assert.equal(result.testMatrix.filter((row) => row.sdk === 'Gatsby').length, 3);
  const jobs = new Set(result.requiredJobs.split(','));
  assert.ok(jobs.has('test'));
  assert.ok(jobs.has('solidstart-host'));
  assert.ok(jobs.has('test-gatsby-hosts'));
  assert.equal(result.runSolidstartHost, true);
  assert.equal(result.runTestGatsbyHosts, true);
  assert.equal(result.runTestCurrentBrowserHosts, false);
});

test('standalone SDKs without Gatsby do not require shared artifacts', () => {
  const result = filterAnalysisJs('Client-Core,SolidJS,SvelteKit');
  assert.equal(result.needSharedDeps, false);
  assert.deepEqual(
    [...new Set(result.testMatrix.map(({ sdk }) => sdk))],
    ['Client-Core', 'SolidJS', 'SvelteKit'],
  );
  assert.equal(result.requiredJobs, 'sonar,dependency-check,test,solidstart-host,test-current-browser-hosts');
  assert.equal(result.runSolidstartHost, true);
  assert.equal(result.runTestCurrentBrowserHosts, true);
});

test('SolidJS unit matrix covers Node 22/24/26 floors and latest', () => {
  const result = filterAnalysisJs('SolidJS');
  assert.deepEqual(
    result.testMatrix.map((row) => row['node-version']),
    ['22.x', '24.x', '26.x'],
  );
  assert.ok(result.testMatrix.every((row) => row.sdk === 'SolidJS'));
  assert.ok(result.testMatrix.every((row) => row['test-cmd'] === 'npm run test:coverage'));
});

test('Vue filter limits matrix and requires browser hosts', () => {
  const r = filterAnalysisJs('Vue');
  assert.deepEqual(r.testMatrix, [{
    sdk: 'Vue',
    path: 'Toggly.FeatureManagement.Vue/vue-feature-flags-toggly',
    'test-cmd': 'npm test -- --coverage && npm run test:host',
    'node-version': '24.x',
    'has-lint': false,
  }]);
  assert.equal(r.runTest, true);
  assert.equal(r.runTestCurrentBrowserHosts, true);
  assert.equal(r.runSolidstartHost, false);
  assert.equal(r.runTestNodeServer, false);
  assert.ok(r.requiredJobs.split(',').includes('test'));
  assert.ok(r.requiredJobs.split(',').includes('test-current-browser-hosts'));
  assert.ok(!r.requiredJobs.split(',').includes('solidstart-host'));
});

test('Svelte unit matrix pins Node 24.x (hosts cover 22/24/26)', () => {
  const r = filterAnalysisJs('Svelte');
  assert.deepEqual(r.testMatrix, [{
    sdk: 'Svelte',
    path: 'Toggly.FeatureManagement.Svelte/svelte-feature-flags-toggly',
    'test-cmd': 'npx vitest run --coverage && npm run test:packed && npm run test:host',
    'node-version': '24.x',
    'has-lint': false,
  }]);
  assert.equal(r.runTestCurrentBrowserHosts, true);
});

test('Astro unit matrix pins Node 24.x (packed hosts cover 5/6/7 on Node 22/24/26)', () => {
  const r = filterAnalysisJs('Astro');
  assert.deepEqual(r.testMatrix, [{
    sdk: 'Astro',
    path: 'Toggly.FeatureManagement.Astro',
    'test-cmd': 'npm test -- --coverage',
    'node-version': '24.x',
    'has-lint': false,
  }]);
  assert.equal(r.runTestAstroHosts, true);
});

test('SolidJS requires solidstart-host', () => {
  const r = filterAnalysisJs('SolidJS');
  assert.equal(r.runSolidstartHost, true);
  assert.ok(r.requiredJobs.includes('solidstart-host'));
});

test('node-server special filter', () => {
  const r = filterAnalysisJs('node-server');
  assert.equal(r.runTest, false);
  assert.equal(r.runTestNodeServer, true);
  assert.equal(r.runSmokeTestNodeServer, true);
});

test('unknown SDK throws', () => {
  assert.throws(() => filterAnalysisJs('Nope'), /Unknown analysis SDK/);
});

test('Client-Telemetry runs coverage and packed consumers without shared dependency artifacts', () => {
  const result = filterAnalysisJs('Client-Telemetry');
  assert.equal(result.needSharedDeps, false);
  assert.deepEqual(result.testMatrix, [{ sdk: 'Client-Telemetry', path: 'toggly-client-telemetry', 'test-cmd': 'npm run test:coverage && npm run test:packed', 'has-lint': false }]);
  assert.ok(result.requiredJobs.split(',').includes('test'));
  assert.equal(result.runSolidstartHost, false);
  assert.equal(result.runTestCurrentBrowserHosts, false);
  assert.equal(result.runTestAstroHosts, false);
  assert.ok(!result.requiredJobs.split(',').includes('solidstart-host'));
  assert.ok(!result.requiredJobs.split(',').includes('test-current-browser-hosts'));
});

test('Client-Core runs coverage and its packed browser host from the standalone package', () => {
  const result = filterAnalysisJs('Client-Core');
  assert.equal(result.needSharedDeps, false);
  assert.deepEqual(result.testMatrix, [{
    sdk: 'Client-Core',
    path: 'toggly-docusaurus-edge-sdk/libs/core',
    'test-cmd': 'npm run test:coverage && npm run test:packed',
    'node-version': '24.x',
    'has-lint': false,
  }]);
  assert.ok(result.requiredJobs.split(',').includes('test'));
});

test('Evaluator runs its own coverage in the analysis matrix', () => {
  const result = filterAnalysisJs('Evaluator');
  assert.deepEqual(result.testMatrix, [{
    sdk: 'Evaluator',
    path: 'toggly-eval',
    'test-cmd': 'npm run test:coverage',
    'has-lint': false,
  }]);
  assert.equal(result.needSharedDeps, false);
  assert.ok(result.requiredJobs.split(',').includes('test'));
});

test('Local Gates runs its coverage and packed consumer without shared dependencies', () => {
  const result = filterAnalysisJs('Local-Gates');
  assert.deepEqual(result.testMatrix, [{
    sdk: 'Local-Gates',
    path: 'toggly-local-gates',
    'test-cmd': 'npm run test:coverage',
    'has-lint': false,
  }]);
  assert.equal(result.needSharedDeps, false);
  assert.ok(result.requiredJobs.split(',').includes('test'));
  assert.ok(result.requiredJobs.split(',').includes('sonar'));
});

test('Evaluator with a shared-dependency SDK still builds shared artifacts', () => {
  const result = filterAnalysisJs('Evaluator,Vue');
  assert.equal(result.needSharedDeps, true);
  assert.deepEqual(result.testMatrix.map(({ sdk }) => sdk), ['Evaluator', 'Vue']);
});

test('JavaScript requires coverage and the packed browser telemetry host on Node 22/24/26', () => {
  const result = filterAnalysisJs('JavaScript');
  assert.deepEqual(result.testMatrix, ['22.x', '24.x', '26.x'].map((nodeVersion) => ({
    sdk: 'JavaScript',
    path: 'Toggly.FeatureManagement.Javascript/feature_flags_toggly',
    'test-cmd': 'npm test -- --coverage && npm run test:browser-host',
    'node-version': nodeVersion,
    'has-lint': false,
  })));
  assert.ok(result.requiredJobs.split(',').includes('test'));
});

test('Angular requires unit coverage and packed hosts on Node 22/24/26', () => {
  const result = filterAnalysisJs('Angular');
  assert.deepEqual(result.testMatrix, ['22.x', '24.x', '26.x'].map((nodeVersion) => ({
    sdk: 'Angular',
    path: 'Toggly.FeatureManagement.Angular',
    'test-cmd':
      "npm test -- ngx-feature-flags-toggly --watch=false --browsers=ChromeHeadless --code-coverage --exclude='**/smoke*.spec.ts'",
    'node-version': nodeVersion,
    'has-lint': false,
  })));
  assert.equal(result.needSharedDeps, true);
  assert.ok(result.requiredJobs.split(',').includes('test'));
});

test('React requires unit and packed consumer coverage on Node 22/24/26', () => {
  const result = filterAnalysisJs('React');
  assert.deepEqual(result.testMatrix, ['22.x', '24.x', '26.x'].map((nodeVersion) => ({
    sdk: 'React',
    path: 'Toggly.FeatureManagement.React',
    'test-cmd': 'npm test',
    'node-version': nodeVersion,
    'has-lint': false,
  })));
  assert.ok(result.requiredJobs.split(',').includes('test'));
  assert.equal(result.needSharedDeps, true);
});

test('GA4 Hook runs coverage and its packed public consumer', () => {
  const result = filterAnalysisJs('GA4-Hook');
  assert.deepEqual(result.testMatrix, [{
    sdk: 'GA4-Hook',
    path: 'toggly-ga4-hook',
    'test-cmd': 'npm test -- --coverage && npm run test:packed',
    'has-lint': false,
  }]);
  assert.ok(result.requiredJobs.split(',').includes('test'));
});
