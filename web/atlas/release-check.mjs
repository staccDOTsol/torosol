// Fails the deploy when the build could ship a blank or licensed chart, or an unbound candle route.
import { readdirSync, readFileSync } from 'node:fs'
const fail = (m) => { console.error(`release check: ${m}`); process.exitCode = 1 }
const dir = new URL('../dist/assets/', import.meta.url)
const js = readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n')
if (!js.includes('attributionLogo')) fail('Lightweight Charts is not in the bundle')
if (/charting_library|TradingView\.widget/.test(js)) fail('licensed charting library is still referenced')
if (readdirSync(new URL('../dist/', import.meta.url)).includes('charting_library')) fail('dist contains charting_library')
const cfg = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')
if (!/\[\[services\]\]\s+binding = "ATLAS"\s+service = "atlas-candles-read"/.test(cfg)) fail('ATLAS service binding is missing')
if (!process.exitCode) console.log('release check: ok')
