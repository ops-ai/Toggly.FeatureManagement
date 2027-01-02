/**
 * Pack the Svelte SDK, install the tarball into an isolated temp project, and
 * verify Node can resolve both ESM (import) and CJS (require) entry points.
 * Also runs a real flag-evaluation against a stub definitions API.
 *
 * The published entry loads compiled Svelte components, so evaluation consumers
 * install jsdom and install a minimal DOM before importing the package.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const packageName = '@ops-ai/svelte-feature-flags-toggly'

const run = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited ${code}`)),
    )
  })

const runCapture = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0
        ? resolve({ stdout, stderr })
        : reject(new Error(`${command} exited ${code}\n${stderr || stdout}`)),
    )
  })

async function assertExists(filePath, label) {
  try {
    await access(filePath)
  } catch {
    throw new Error(`Missing ${label}: ${filePath}`)
  }
}

async function assertExportTargetsExist(manifest, packageRoot) {
  const targets = [
    manifest.main,
    manifest.module,
    manifest.types,
    manifest.exports?.['.']?.import,
    manifest.exports?.['.']?.require,
    manifest.exports?.['.']?.types,
  ].filter(Boolean)

  for (const relative of targets) {
    await assertExists(join(packageRoot, relative), `export target ${relative}`)
  }
}

function startDefinitionsStub() {
  const flags = { FlagOn: true, FlagOff: false }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname.includes('/evaluated-signed/')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ defs: flags }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseURI: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((error) => (error ? closeReject(error) : closeResolve()))
          }),
      })
    })
  })
}

const jsdomBootstrap = `
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
const { window } = dom
for (const name of [
  'Element', 'HTMLElement', 'Node', 'Text', 'DocumentFragment', 'Comment', 'Document',
  'MutationObserver', 'CustomEvent', 'Event', 'DOMParser', 'CSSStyleSheet',
  'HTMLDivElement', 'HTMLSpanElement',
]) {
  if (typeof window[name] !== 'undefined') globalThis[name] = window[name]
}
globalThis.window = window
globalThis.document = window.document
globalThis.localStorage = window.localStorage
globalThis.getComputedStyle = window.getComputedStyle.bind(window)
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true })
`

async function main() {
  const temporary = await mkdtemp(join(tmpdir(), 'toggly-svelte-packed-'))
  let stub

  try {
    await run('npm', ['run', 'build'], root)

    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    await assertExportTargetsExist(manifest, root)
    await assertExists(
      join(root, 'dist', 'svelte-feature-flags-toggly.es.js'),
      'ESM build artifact',
    )
    await assertExists(
      join(root, 'dist', 'svelte-feature-flags-toggly.cjs'),
      'CJS build artifact',
    )

    await run('npm', ['pack', '--pack-destination', temporary], root)
    const archive = (await readdir(temporary)).find((entry) => entry.endsWith('.tgz'))
    if (!archive) throw new Error('npm pack did not produce a Svelte SDK archive')

    const packedManifest = JSON.parse(
      (await runCapture('tar', ['-xOf', join(temporary, archive), 'package/package.json'], temporary))
        .stdout,
    )
    assert.equal(packedManifest.exports?.['.']?.import, './dist/svelte-feature-flags-toggly.es.js')
    assert.equal(packedManifest.exports?.['.']?.require, './dist/svelte-feature-flags-toggly.cjs')
    assert.equal(packedManifest.module, './dist/svelte-feature-flags-toggly.es.js')
    assert.equal(packedManifest.main, './dist/svelte-feature-flags-toggly.cjs')

    const packedListing = (await runCapture('tar', ['-tzf', join(temporary, archive)], temporary))
      .stdout
    for (const required of [
      'package/dist/svelte-feature-flags-toggly.es.js',
      'package/dist/svelte-feature-flags-toggly.cjs',
      'package/dist/types/index.d.ts',
    ]) {
      assert.ok(
        packedListing.split('\n').includes(required),
        `packed tarball missing ${required}`,
      )
    }

    const host = join(temporary, 'host')
    await mkdir(host, { recursive: true })
    await writeFile(
      join(host, 'package.json'),
      JSON.stringify(
        {
          name: 'toggly-svelte-packed-host',
          private: true,
          type: 'module',
        },
        null,
        2,
      ),
    )

    const peerSvelte =
      typeof manifest.peerDependencies?.svelte === 'string'
        ? `svelte@${manifest.peerDependencies.svelte}`
        : 'svelte@^5.0.0'

    await run(
      'npm',
      [
        'install',
        '--no-save',
        '--no-package-lock',
        '--no-audit',
        '--no-fund',
        join(temporary, archive),
        peerSvelte,
        'jsdom@^28',
      ],
      host,
    )

    // Resolve-only probes: prove Node finds the packed entry paths (the published bug).
    const resolveProbe = `
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const esm = import.meta.resolve('${packageName}')
const cjs = require.resolve('${packageName}')
assert.match(esm, /svelte-feature-flags-toggly\\.es\\.js$/)
assert.match(cjs, /svelte-feature-flags-toggly\\.cjs$/)
console.log('ESM resolve OK:', esm)
console.log('CJS resolve OK:', cjs)
`
    await writeFile(join(host, 'resolve.mjs'), resolveProbe)
    await run(process.execPath, ['resolve.mjs'], host)

    stub = await startDefinitionsStub()

    const evaluationBody = `
import assert from 'node:assert/strict'
${jsdomBootstrap}
const { Toggly } = await import('${packageName}')
assert.equal(typeof Toggly, 'function')

const service = new Toggly({
  appKey: 'packed-app',
  environment: 'Production',
  baseURI: ${JSON.stringify(stub.baseURI)},
  enableTelemetry: false,
  enableLiveUpdates: false,
  persistCache: false,
  verifySignatures: false,
  featureFlagsRefreshInterval: 0,
})

try {
  assert.equal(await service.isFeatureOn('FlagOn'), true)
  assert.equal(await service.isFeatureOff('FlagOff'), true)
  assert.equal(await service.isFeatureOn('UnknownFlag'), false)
  console.log('ESM packed evaluation OK')
} finally {
  service.dispose()
}
`

    const cjsEvaluation = `
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
const { window } = dom
for (const name of [
  'Element', 'HTMLElement', 'Node', 'Text', 'DocumentFragment', 'Comment', 'Document',
  'MutationObserver', 'CustomEvent', 'Event', 'DOMParser', 'CSSStyleSheet',
  'HTMLDivElement', 'HTMLSpanElement',
]) {
  if (typeof window[name] !== 'undefined') globalThis[name] = window[name]
}
globalThis.window = window
globalThis.document = window.document
globalThis.localStorage = window.localStorage
globalThis.getComputedStyle = window.getComputedStyle.bind(window)
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true })

const { Toggly } = require('${packageName}')
assert.equal(typeof Toggly, 'function')

const service = new Toggly({
  appKey: 'packed-app',
  environment: 'Production',
  baseURI: ${JSON.stringify(stub.baseURI)},
  enableTelemetry: false,
  enableLiveUpdates: false,
  persistCache: false,
  verifySignatures: false,
  featureFlagsRefreshInterval: 0,
})

;(async () => {
  try {
    assert.equal(await service.isFeatureOn('FlagOn'), true)
    assert.equal(await service.isFeatureOff('FlagOff'), true)
    assert.equal(await service.isFeatureOn('UnknownFlag'), false)
    console.log('CJS packed evaluation OK')
  } finally {
    service.dispose()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
`

    await writeFile(join(host, 'consumer.mjs'), evaluationBody)
    await writeFile(join(host, 'consumer.cjs'), cjsEvaluation)

    await run(process.execPath, ['consumer.mjs'], host)
    await run(process.execPath, ['consumer.cjs'], host)

    console.log(`OK: ${packageName} packed ESM/CJS entries resolve and evaluate flags`)
  } finally {
    if (stub) await stub.close().catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
