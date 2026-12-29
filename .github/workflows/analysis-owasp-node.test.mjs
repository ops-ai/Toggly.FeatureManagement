import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

// Fail-closed CI (OPS-1258): Dependency-Check's Node Audit analyzer talks
// to npm's legacy v1 audit API. That endpoint 429s, returns 410, or rejects
// current lockfiles ("Invalid payload"). Fail-close on that analyzer makes
// every JS OWASP job flake. Disable Node Audit; NVD + RetireJS still run.
// Fixture/packaging trees stay excluded so RetireJS does not scan them.
//
// Documented CPE false-positive (and one risk-accepted SDK-tooling) suppressions
// live in .github/dependency-check-suppressions.xml. Real npm GHSAs must still
// be fixed by version bumps — do not add blanket or ad-hoc suppression paths.

const workflowsDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(workflowsDir, '../..');
const allowedSuppression = '--suppression .github/dependency-check-suppressions.xml';
const suppressionsPath = join(repoRoot, '.github/dependency-check-suppressions.xml');

function readWorkflow(name) {
  return readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
}

function dependencyCheckRuns(workflow) {
  return (workflow.match(/uses:\s*dependency-check\/Dependency-Check_Action@/g) ?? []).length;
}

const owaspWorkflows = readdirSync(workflowsDir)
  .filter((name) => /^analysis-.*\.yml$/.test(name))
  .filter((name) => /uses:\s*dependency-check\/Dependency-Check_Action@/.test(readWorkflow(name)))
  .sort();

assert.ok(owaspWorkflows.length > 0, 'expected analysis workflows that run OWASP Dependency-Check');

const jsOwaspWorkflows = owaspWorkflows.filter((name) => !/--disableNodeJS\b/.test(readWorkflow(name)));

assert.ok(jsOwaspWorkflows.length > 0, 'expected JS-family OWASP analysis workflows');

for (const name of owaspWorkflows) {
  test(`${name} disables the legacy Node Audit analyzer`, () => {
    assert.match(
      readWorkflow(name),
      /--disableNodeAudit\b/,
      `${name} must pass --disableNodeAudit; npm's v1 audit API is not a reliable fail-close gate`,
    );
  });

  test(`${name} fails the OWASP job on HIGH/CRITICAL CVEs and uses the documented suppression file`, () => {
    const workflow = readWorkflow(name);
    const dcRuns = dependencyCheckRuns(workflow);
    assert.ok(dcRuns > 0, `${name} must declare at least one Dependency-Check_Action use`);

    const failFlags = workflow.match(/--failOnCVSS 7\b/g) ?? [];
    assert.equal(
      failFlags.length,
      dcRuns,
      `${name} must pass --failOnCVSS 7 on every Dependency-Check run (default 11 lets CRITICAL pass)`,
    );

    const suppressionFlags = workflow.match(/--suppression\s+\S+/g) ?? [];
    assert.equal(
      suppressionFlags.length,
      dcRuns,
      `${name} must pass exactly one --suppression on every Dependency-Check run`,
    );
    for (const flag of suppressionFlags) {
      assert.equal(
        flag,
        allowedSuppression,
        `${name} may only use ${allowedSuppression}; found ${flag}`,
      );
    }

    // Forbid other/blanket suppression paths or extra ad-hoc suppression files.
    assert.doesNotMatch(
      workflow,
      /--suppression\s+(?!\.github\/dependency-check-suppressions\.xml)\S+/,
      `${name} must not add blanket or alternate OWASP suppressions`,
    );
  });
}

test('documented OWASP suppressions file exists with notes on every suppress entry', () => {
  assert.ok(
    existsSync(suppressionsPath),
    `expected suppressions at ${suppressionsPath}`,
  );
  const xml = readFileSync(suppressionsPath, 'utf8');
  assert.match(xml, /<suppressions\b/, 'suppressions root element required');
  const suppressBlocks = xml.match(/<suppress\b[\s\S]*?<\/suppress>/g) ?? [];
  assert.ok(suppressBlocks.length > 0, 'expected at least one <suppress> entry');
  for (const [index, block] of suppressBlocks.entries()) {
    assert.match(
      block,
      /<notes\b[\s\S]*?<\/notes>/,
      `suppress entry #${index + 1} must include <notes> explaining the FP or accepted risk`,
    );
  }
});

const requiredExcludes = [
  "--exclude '**/host-fixtures/**'",
  "--exclude '**/node_modules/**'",
  "--exclude '**/packaging/**'",
];

for (const name of jsOwaspWorkflows) {
  test(`${name} excludes fixture and packaging trees from OWASP`, () => {
    const workflow = readWorkflow(name);
    for (const flag of requiredExcludes) {
      assert.ok(
        workflow.includes(flag),
        `${name} must pass ${flag} so RetireJS/NVD do not scan non-product lockfiles`,
      );
    }
  });
}

test('analysis-nuxt.yml excludes frozen Node 18 host lock from OWASP', () => {
  const workflow = readWorkflow('analysis-nuxt.yml');
  assert.ok(
    workflow.includes("--exclude '**/tests/hosts/locks/3.16.2/**'"),
    'Nuxt OWASP must skip the frozen Node 18 compatibility lock fixture',
  );
});
