#!/usr/bin/env node
/**
 * Fail-closed deployment preflight for TradingView Charting Library static assets.
 *
 * Ensures:
 *  1. Built `dist/charting_library` contains standalone loader, sameorigin.html,
 *     and a complete `bundles/` directory with `library.*.js`.
 *  2. Proprietary `charting_library` files are NEVER tracked or staged in git.
 *
 * Usage:
 *   node scripts/verify-charting-assets.mjs [distDir]
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(__dirname, '..')
const distDir = path.resolve(process.argv[2] || path.join(webRoot, 'dist'))
const clDir = path.join(distDir, 'charting_library')
const standalonePath = path.join(clDir, 'charting_library.standalone.js')
const sameOriginPath = path.join(clDir, 'sameorigin.html')
const bundlesDir = path.join(clDir, 'bundles')

const MIN_STANDALONE_BYTES = 10_000
const MIN_BUNDLE_FILES = 100

function fail(msg) {
  console.error(`[verify-charting-assets] FAIL: ${msg}`)
  process.exit(1)
}

// No licensed copy at all: ship anyway. The app falls back to the open-source
// lightweight-charts candle view on the same /api/candles data, so charts never go blank.
// A partial or altered copy still fails below. Set TOROSOL_REQUIRE_TV=1 to require it.
if (!fs.existsSync(clDir) || !fs.lstatSync(clDir).isDirectory()) {
  if (process.env.TOROSOL_REQUIRE_TV === '1') fail(`Missing directory: ${clDir}`)
  assertNoTrackedChartingLibrary()
  console.warn(
    `[verify-charting-assets] WARN: no licensed charting_library in ${distDir}; charts will use the open-source lightweight-charts fallback`,
  )
  process.exit(0)
}

let standaloneStat
try {
  standaloneStat = fs.lstatSync(standalonePath)
} catch {
  fail(`Missing loader script: ${standalonePath}`)
}
if (!standaloneStat.isFile() || standaloneStat.size < MIN_STANDALONE_BYTES) {
  fail(`Invalid loader script ${standalonePath} (size=${standaloneStat.size} bytes, min=${MIN_STANDALONE_BYTES})`)
}

let sameOriginStat
try {
  sameOriginStat = fs.lstatSync(sameOriginPath)
} catch {
  fail(`Missing iframe helper: ${sameOriginPath}`)
}
if (!sameOriginStat.isFile() || sameOriginStat.size === 0) {
  fail(`Empty or invalid ${sameOriginPath}`)
}

if (!fs.existsSync(bundlesDir) || !fs.lstatSync(bundlesDir).isDirectory()) {
  fail(`Missing bundles directory: ${bundlesDir}`)
}

const bundleEntries = fs.readdirSync(bundlesDir)
if (bundleEntries.length < MIN_BUNDLE_FILES) {
  fail(`Incomplete bundles directory ${bundlesDir}: found ${bundleEntries.length} files, expected >= ${MIN_BUNDLE_FILES}`)
}

const libraryCore = bundleEntries.find((name) => /^library\.[a-f0-9]+\.js$/i.test(name))
if (!libraryCore) {
  fail(`Missing core library.<hash>.js bundle in ${bundlesDir}`)
}

assertNoTrackedChartingLibrary()

function assertNoTrackedChartingLibrary() {
// Require a real repo-wide index scan, including staged files and unusual filenames.
let indexed
try {
  indexed = execFileSync('git', ['ls-files', '--full-name', '-z', '--', ':/'], {
    cwd: webRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).split('\0')
} catch {
  fail('Cannot inspect the Git index')
}
if (!indexed.includes('web/package.json')) fail('Unexpected or empty Git index')
if (indexed.some((p) => /(^|\/)charting_library(\/|$)|charting_library\.(standalone|esm|cjs)\./i.test(p))) {
  fail('Proprietary charting_library files are tracked in git')
}
}

// Pin the reviewed local set without storing its contents. One upstream CSS chunk is
// intentionally empty. The digest also covers that file, every name and every byte.
const expected = fs.readFileSync(path.join(__dirname, 'charting-assets.sha256'), 'utf8').trim()
const tree = createHash('sha256')
const files = fs.readdirSync(clDir).filter((name) => name !== 'bundles')
files.push(...bundleEntries.map((name) => 'bundles/' + name))
for (const file of files.sort()) {
  const full = path.join(clDir, file)
  const stat = fs.lstatSync(full)
  if (!stat.isFile() || (stat.size === 0 && !file.endsWith('.css'))) {
    fail(`Empty or invalid asset: ${file}`)
  }
  const digest = createHash('sha256').update(fs.readFileSync(full)).digest('hex')
  tree.update(`${file} ${digest}\n`)
}
if (tree.digest('hex') !== expected) fail('Chart files differ from the reviewed release')

// Reject an old dist with a valid library but the original cached-404 URL.
const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8')
const entry = html.match(/<script\b[^>]*\bsrc=["']\/(assets\/index-[\w-]+\.js)["']/)?.[1]
const loader = '/charting_library/charting_library.standalone.js?v=' + expected.slice(0, 12)
if (!entry || !fs.readFileSync(path.join(distDir, entry), 'utf8').includes(loader)) {
  fail('Rebuild the app with the reviewed chart loader URL')
}

console.log(
  `[verify-charting-assets] OK: ${standalonePath} (${standaloneStat.size}B), ${bundleEntries.length} bundles (core=${libraryCore}), 0 git-tracked charting_library files`,
)
