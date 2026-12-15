#!/usr/bin/env node
/**
 * Post-deploy check of the licensed chart loader (warns unless TOROSOL_REQUIRE_TV=1).
 * The TradingView Charting Library is licensed and gitignored; it must come from the
 * operator's own licensed local copy in web/public/charting_library (copied into dist by vite).
 * Usage: node scripts/check-live-chart.mjs [origin]
 */
const origin = (process.argv[2] || process.env.TOROSOL_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
const url = `${origin}/charting_library/charting_library.standalone.js?gate=${Date.now()}`
const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } }).catch((e) => ({ ok: false, status: String(e) }))
const body = res.ok ? await res.text() : ''
if (!res.ok || body.length < 10_000) {
  // The app renders the open-source lightweight-charts fallback when the licensed loader is absent,
  // so this is only fatal when the operator requires the TradingView build.
  const msg = `${url} -> ${res.status}, ${body.length} bytes. Charts use the open-source fallback.`
  if (process.env.TOROSOL_REQUIRE_TV === '1') {
    console.error(`[check-live-chart] FAIL: ${msg}`)
    process.exit(1)
  }
  console.warn(`[check-live-chart] WARN: ${msg}`)
  process.exit(0)
}
console.log(`[check-live-chart] OK: ${url} -> ${res.status}, ${body.length} bytes`)
