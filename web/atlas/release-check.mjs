// Fails the deploy when the build could ship a blank or licensed chart, or an unbound candle route.
import { readdirSync, readFileSync } from 'node:fs'
const fail = (m) => { console.error(`release check: ${m}`); process.exitCode = 1 }
const dir = new URL('../dist/assets/', import.meta.url)
const js = readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n')
if (!js.includes('attributionLogo')) fail('Lightweight Charts is not in the bundle')
if (/charting_library|TradingView\.widget/.test(js)) fail('licensed charting library is still referenced')
if (readdirSync(new URL('../dist/', import.meta.url)).includes('charting_library')) fail('dist contains charting_library')
const cfg = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')
if (/atlas-candles-read/.test(cfg)) fail('the unshipped Atlas reader is still bound')
// Providers whose terms do not clear this display. Their hosts must not be in anything that ships.
const blocked = /geckoterminal|coingecko|dexscreener|llama\.fi|birdeye|datapi\.jup\.ag\/v2\/charts/i
if (blocked.test(js)) fail('the client names a restricted market data provider')
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(new URL(`${e.name}/`, d)) : [new URL(e.name, d)])
for (const f of [...walk(new URL('../functions/', import.meta.url)), ...walk(new URL('../src/', import.meta.url))]) {
  if (blocked.test(readFileSync(f, 'utf8'))) fail(`restricted market data provider in ${f.pathname.split('/web/')[1]}`)
}
if (!process.exitCode) console.log('release check: ok')
