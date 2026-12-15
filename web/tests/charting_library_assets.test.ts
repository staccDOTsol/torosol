import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import worker, { type Env } from '../src/worker'

const VERIFY_SCRIPT = join(import.meta.dir, '..', 'scripts', 'verify-charting-assets.mjs')

describe('TradingView Charting Library asset routing and fail-closed deploy preflight', () => {
  it('serves /charting_library/* with 7-day Cache-Control on 200 and Cache-Control: no-store on 404 (never SPA HTML)', async () => {
    const mockCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext

    const envPresent = {
      ASSETS: {
        fetch: async (req: Request) => {
          const p = new URL(req.url).pathname
          if (p === '/charting_library/charting_library.standalone.js') {
            return new Response('window.TradingView={widget:function(){}};', {
              status: 200,
              headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
            })
          }
          return new Response('', { status: 404, headers: { 'Cache-Control': 'public, max-age=604800' } })
        },
      },
    } as unknown as Env

    const okRes = await worker.fetch(
      new Request('https://torosol.fun/charting_library/charting_library.standalone.js?v=abc&retry=1'),
      envPresent,
      mockCtx,
    )
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('Content-Type')).toContain('javascript')
    expect(okRes.headers.get('Cache-Control')).toBe('public, max-age=604800')
    expect(await okRes.text()).toContain('TradingView')

    const missRes = await worker.fetch(
      new Request('https://torosol.fun/charting_library/missing.js'),
      envPresent,
      mockCtx,
    )
    expect(missRes.status).toBe(404)
    expect(missRes.headers.get('Cache-Control')).toBe('no-store')
    expect(missRes.headers.get('Content-Type') || '').not.toContain('text/html')
  })

  it('checks the built entry, the exact asset set and the full Git index', () => {
    // Fabricate a release in a temporary directory. No vendor files or real index writes.
    const tmp = mkdtempSync(join(tmpdir(), 'torosol-cl-check-'))
    try {
      const script = join(tmp, 'scripts', 'verify-charting-assets.mjs')
      mkdirSync(join(tmp, 'scripts'))
      copyFileSync(VERIFY_SCRIPT, script)
      const git = join(tmp, 'git')
      const gitStub = (command: string) => writeFileSync(
        git,
        '#!/bin/sh\n[ "$*" = "ls-files --full-name -z -- :/" ] || exit 42\n' + command + '\n',
        { mode: 0o755 },
      )
      const run = (extra: Record<string, string> = {}) => spawnSync('node', [script, tmp], {
        encoding: 'utf8', env: { ...process.env, PATH: tmp + ':' + process.env.PATH, ...extra },
      })
      const reject = (reason: string, extra: Record<string, string> = {}) => {
        const result = run(extra)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(reason)
        expect(result.stdout).not.toContain('OK:')
      }
      // A missing licensed copy is fatal only when required; otherwise the open-source fallback ships.
      reject('Missing directory', { TOROSOL_REQUIRE_TV: '1' })
      gitStub("printf 'web/package.json\\000'")
      const fallback = run()
      expect(fallback.status).toBe(0)
      expect(fallback.stderr).toContain('open-source lightweight-charts fallback')
      const clDir = join(tmp, 'charting_library')
      mkdirSync(join(clDir, 'bundles'), { recursive: true })
      const files = new Map([
        ['charting_library.standalone.js', 'x'.repeat(20_000)],
        ['sameorigin.html', '<html></html>'],
      ])
      for (const [name, body] of files) writeFileSync(join(clDir, name), body)
      reject('Incomplete bundles directory')

      const core = 'bundles/library.deadbeef.js'
      files.set(core, 'core')
      files.set('bundles/empty.css', '') // allowed only if part of the approved fingerprint
      for (let i = 0; i < 100; i++) files.set('bundles/' + i + '.js', 'chunk')
      const hash = createHash('sha256')
      for (const name of [...files.keys()].sort()) {
        const body = files.get(name)!
        writeFileSync(join(clDir, name), body)
        hash.update(name + ' ' + createHash('sha256').update(body).digest('hex') + '\n')
      }
      const release = hash.digest('hex')
      writeFileSync(join(tmp, 'scripts', 'charting-assets.sha256'), release)
      mkdirSync(join(tmp, 'assets'))
      writeFileSync(join(tmp, 'index.html'), '<script type="module" src="/assets/index-test.js"></script>')
      const entry = join(tmp, 'assets', 'index-test.js')
      const url = '/charting_library/charting_library.standalone.js'
      writeFileSync(entry, url)
      gitStub('exit 1')
      reject('Cannot inspect the Git index')
      gitStub('exit 0')
      reject('Unexpected or empty Git index')
      gitStub("printf 'web/package.json\\000other/charting_library/core.js\\000'")
      reject('tracked in git')
      gitStub("printf 'web/package.json\\000web/tests/charting_library_assets.test.ts\\000'")
      reject('Rebuild the app')
      writeFileSync(entry, url + '?v=' + release.slice(0, 12))
      const valid = run()
      expect(valid.status).toBe(0)
      expect(valid.stdout).toContain('[verify-charting-assets] OK:')

      for (const name of [core, 'bundles/42.js']) {
        const file = join(clDir, name)
        writeFileSync(file, '')
        reject('Empty or invalid asset')
        rmSync(file)
        mkdirSync(file)
        reject('Empty or invalid asset')
        rmSync(file, { recursive: true })
        writeFileSync(file, files.get(name)!)
      }
      writeFileSync(join(clDir, 'bundles/42.js'), 'other')
      reject('differ from the reviewed release')
      rmSync(join(clDir, 'bundles/42.js'))
      reject('differ from the reviewed release')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('runs the chart verifier during a Wrangler build', () => {
    const config = readFileSync(join(import.meta.dir, '..', 'wrangler.toml'), 'utf8')
    expect(config).toContain('command = "node scripts/verify-charting-assets.mjs"')
  })
})
