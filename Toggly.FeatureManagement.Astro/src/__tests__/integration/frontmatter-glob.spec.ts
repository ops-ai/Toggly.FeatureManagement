/**
 * Real-filesystem coverage for the integration's glob-based frontmatter scan.
 * Existing integration.spec.ts mocks `glob`; this file exercises ignore patterns,
 * nested paths, and the resulting page-feature mapping end-to-end.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import togglyIntegration from '../../integration/index.js';

describe('frontmatter glob extraction (real filesystem)', () => {
  let root: string;
  let srcDir: string;
  let outDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'toggly-astro-glob-'));
    srcDir = path.join(root, 'src');
    outDir = path.join(root, 'dist');
    fs.mkdirSync(path.join(srcDir, 'pages', 'blog', 'nested'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'pages', 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'content', 'docs'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    fs.writeFileSync(
      path.join(srcDir, 'pages', 'index.astro'),
      `---\nx-feature: HomeFeature\n---\n<html></html>\n`,
    );
    fs.writeFileSync(
      path.join(srcDir, 'pages', 'about.md'),
      `---\nx-feature: AboutFeature\n---\n# About\n`,
    );
    fs.writeFileSync(
      path.join(srcDir, 'pages', 'blog', 'nested', 'post.mdx'),
      `---\nx-feature: NestedFeature\n---\n# Nested\n`,
    );
    fs.writeFileSync(
      path.join(srcDir, 'pages', 'plain.txt'),
      'not a page',
    );
    // Must be ignored by node_modules ignore patterns
    fs.writeFileSync(
      path.join(srcDir, 'pages', 'node_modules', 'pkg', 'secret.astro'),
      `---\nx-feature: ShouldIgnore\n---\n<html></html>\n`,
    );
    // Content collection file
    fs.writeFileSync(
      path.join(srcDir, 'content', 'docs', 'guide.md'),
      `---\nx-feature: GuideFeature\n---\n# Guide\n`,
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function runBuildHooks(base = '/') {
    const integration = togglyIntegration({ isDebug: false });
    const cfg = {
      srcDir: { pathname: pathToFileURL(srcDir + path.sep).pathname },
      base,
    };

    await (integration.hooks['astro:config:setup'] as any)({
      config: cfg,
      injectScript: () => {},
      updateConfig: () => {},
    });
    (integration.hooks['astro:config:done'] as any)({
      config: cfg,
      setAdapter: () => {},
    });
    await (integration.hooks['astro:build:start'] as any)();
    await (integration.hooks['astro:build:done'] as any)({
      dir: { pathname: pathToFileURL(outDir + path.sep).pathname },
    });

    return JSON.parse(
      fs.readFileSync(path.join(outDir, 'toggly-page-features.json'), 'utf8'),
    ) as Record<string, string>;
  }

  it('maps nested pages and content files while ignoring node_modules', async () => {
    const mapping = await runBuildHooks('/');

    // Root index.astro currently maps to "/index" (pre-existing convertFilePathToRoute
    // behavior: bare "index" matches the branch but the replace only strips "/index").
    expect(mapping).toEqual({
      '/index': 'HomeFeature',
      '/about': 'AboutFeature',
      '/blog/nested/post': 'NestedFeature',
      '/docs/guide': 'GuideFeature',
    });
    expect(mapping).not.toHaveProperty('/node_modules/pkg/secret');
    expect(Object.values(mapping)).not.toContain('ShouldIgnore');
  });

  it('applies base path to mapped routes', async () => {
    const mapping = await runBuildHooks('/docs');

    expect(mapping['/docs/index']).toBe('HomeFeature');
    expect(mapping['/docs/about']).toBe('AboutFeature');
    expect(mapping['/docs/blog/nested/post']).toBe('NestedFeature');
    expect(mapping['/docs/docs/guide']).toBe('GuideFeature');
  });
});
