import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../..');
const workflow = readFileSync(join(here, 'sdk-java-release.yml'), 'utf8');
const pom = readFileSync(join(repoRoot, 'Toggly.FeatureManagement.Java/pom.xml'), 'utf8');

/** Seconds; covers OPS-2111's ~1h45m Central lag with headroom under the 6h GHA job limit. */
const MIN_WAIT_MAX_TIME_SECONDS = 10800;

function centralPublishingConfig(source) {
  const pluginStart = source.indexOf('<artifactId>central-publishing-maven-plugin</artifactId>');
  assert.notEqual(pluginStart, -1, 'missing central-publishing-maven-plugin');
  const configStart = source.indexOf('<configuration>', pluginStart);
  assert.notEqual(configStart, -1, 'missing central-publishing-maven-plugin configuration');
  const configEnd = source.indexOf('</configuration>', configStart);
  assert.notEqual(configEnd, -1, 'unclosed central-publishing-maven-plugin configuration');
  return source.slice(configStart, configEnd);
}

test('Java release publish waits for Maven Central with a long enough poll budget', () => {
  assert.match(workflow, /mvn -B -Prelease clean deploy/);

  const config = centralPublishingConfig(pom);
  assert.match(config, /<autoPublish>\s*true\s*<\/autoPublish>/);
  assert.match(config, /<waitUntil>\s*published\s*<\/waitUntil>/);
  assert.doesNotMatch(config, /<waitUntil>\s*(uploaded|validated)\s*<\/waitUntil>/);

  const waitMax = config.match(/<waitMaxTime>\s*(\d+)\s*<\/waitMaxTime>/);
  assert.ok(waitMax, 'waitMaxTime must be set explicitly (plugin default is 1800s)');
  assert.ok(
    Number(waitMax[1]) >= MIN_WAIT_MAX_TIME_SECONDS,
    `waitMaxTime must be >= ${MIN_WAIT_MAX_TIME_SECONDS}s to cover slow Central publishes; got ${waitMax[1]}`,
  );
});
