import { CHAIN } from './constants'

export const CARD_RISK_AMOUNT = 0.1
export const RISK_SLIPPAGE_BPS = 150
export const RISK_QUOTE_TTL_MS = 15_000

interface RouteLeg {
  inMint: string
  outMint: string
  amountIn: number
  netOutPostT22: number
  minOut: number
  routeProgram: string
  routeKind: string
  routeLabel?: string
}

export type RoundTripRisk =
  | { status: 'unavailable'; reason: string; at: number }
  | {
      status: 'quoted' | 'indicative'; at: number; input: number; baseSymbol: string
      explanation?: string
      quotedBuyMin: number; returnMin: number; conditionalLossPct: number; conditionalLoss: number
      slippageBps: number; firstRoute: string; secondRoute: string
    }

export const unavailableRisk = (reason: string): RoundTripRisk => ({
  status: 'unavailable', reason, at: Date.now(),
})

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const sameAmount = (actual: unknown, requested: number) =>
  positive(actual) && Math.abs(actual - requested) <= Math.max(0.0000000051, requested * 1e-12)

/** A successful HTTP quote is not necessarily executable: closure/read-only and hardcoded epoch fallback are explicit negatives. */
export function validateRiskLeg(payload: unknown, inMint: string, outMint: string, amount: number): RouteLeg {
  const data = payload as any
  if (!data || data.ok !== true) throw new Error('Live route quote unavailable')
  if (data.programClosed || data.readOnly || data.playableNow === false) throw new Error('Route closed or read-only')
  if (data.needsEpochCrank && data.riskSnapshotOnly !== true) throw new Error('Epoch sync needed; executable quote unavailable')
  if (data.quoteOnly !== true) throw new Error('No verified quote-only response')
  const q = data.quote
  if (!q || q.inMint !== inMint || q.outMint !== outMint || !sameAmount(q.amountIn, amount))
    throw new Error('Quote does not match the requested pair/amount')
  if (!positive(q.netOutPostT22) || !positive(q.minOut) || q.minOut > q.netOutPostT22)
    throw new Error('No positive fee-adjusted minimum output')
  if (typeof q.routeProgram !== 'string' || !q.routeProgram || q.routeProgram === CHAIN.TORO_PROTOCOL_PROGRAM ||
      JSON.stringify(q.routeHops ?? []).includes(CHAIN.TORO_PROTOCOL_PROGRAM))
    throw new Error('Route program unavailable or closed')
  return q as RouteLeg
}

type QuoteTransport = (inMint: string, outMint: string, amount: number) => Promise<unknown>
const publicQuote: QuoteTransport = async (inMint, outMint, amount) => {
  const qs = new URLSearchParams({ inMint, outMint, amount: String(amount), slippageBps: String(RISK_SLIPPAGE_BPS), quoteOnly: 'true' })
  const ctl = new AbortController()
  const timer = globalThis.setTimeout(() => ctl.abort(), 10_000)
  try {
    const res = await fetch('/api/prepare-route?' + qs, { signal: ctl.signal, cache: 'no-store' })
    if (!res.ok) throw new Error('Live route quote unavailable')
    return await res.json()
  } finally {
    globalThis.clearTimeout(timer)
  }
}

/**
 * Two independent, current quote-only reads. Reverse exactly the conservative
 * forward minimum, never the nominal NAV/spot, and apply a conservative 1e-8
 * unit reduction to account for the API's 8-decimal, rounded quote fields.
 * This is not an atomic transaction and cannot guarantee execution or loss.
 */
export async function quoteImmediateRoundTrip(
  baseMint: string, tokenMint: string, amount: number, baseSymbol: string,
  transport: QuoteTransport = publicQuote,
): Promise<RoundTripRisk> {
  if (!positive(amount) || amount < 1e-8 || !baseMint || !tokenMint || baseMint === tokenMint)
    return unavailableRisk('Choose a positive amount and a different token')
  try {
    const started = Date.now()
    const buyPayload = await transport(baseMint, tokenMint, amount)
    const buy = validateRiskLeg(buyPayload, baseMint, tokenMint, amount)
    const minBuy = Math.floor((buy.minOut - 1e-8) * 1e8) / 1e8
    if (!positive(minBuy)) throw new Error('Forward minimum too small to quote the exit')
    const sellPayload = await transport(tokenMint, baseMint, minBuy)
    const sell = validateRiskLeg(sellPayload, tokenMint, baseMint, minBuy)
    const snapshotOnly = (buyPayload as any)?.riskSnapshotOnly === true || (sellPayload as any)?.riskSnapshotOnly === true
    if (Date.now() - started > RISK_QUOTE_TTL_MS) throw new Error('Round-trip quotes stale; refresh')
    const minReturn = Math.max(0, Math.floor((sell.minOut - 1e-8) * 1e8) / 1e8)
    if (!positive(minReturn)) throw new Error('Exit minimum too small to quote')
    const loss = Math.max(0, amount - minReturn)
    return {
      status: snapshotOnly ? 'indicative' : 'quoted', at: started, input: amount, baseSymbol,
      explanation: snapshotOnly ? 'Current direct stake-pool fee snapshot. Mint minimum is not enforced on-chain; an exit may require epoch refresh or another route. Not an executable quote.' : undefined,
      quotedBuyMin: minBuy, returnMin: minReturn,
      conditionalLossPct: 100 * loss / amount, conditionalLoss: loss,
      slippageBps: RISK_SLIPPAGE_BPS, firstRoute: buy.routeLabel ?? buy.routeKind,
      secondRoute: sell.routeLabel ?? sell.routeKind,
    }
  } catch (err) {
    return unavailableRisk(err instanceof Error && err.name !== 'AbortError' ? err.message : 'Quote timed out')
  }
}

/** No-sign direct backing wrap/redeem fee-cap scenario, using live account data.
 * The source-to-deployed binary match and executable output bounds are not proven. */
async function quoteBackingScenario(mint: string, amount: number): Promise<RoundTripRisk> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 12_000)
  try {
    const r = await fetch('/api/prepare-wrap-trade', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({mint,amount,quoteOnly:true,riskOnly:true}), signal:ctl.signal, cache:'no-store' })
    const q = (await r.json())?.riskSnapshot
    if (!r.ok || q?.source !== 'mainnet-backing-and-code-derived-fee-scenario' || q.mint !== mint ||
      !positive(q.input) || !positive(q.returned) || q.returned > q.input || !positive(q.slot) ||
      ![CHAIN.TORO_PROTOCOL_V2_PROGRAM,CHAIN.WRAP_NAV_PINOCCHIO_PROGRAM].includes(q.program) ||
      typeof q.baseSymbol !== 'string' || typeof q.baseMint !== 'string' ||
      !Number.isFinite(q.loss) || q.loss < 0) return unavailableRisk('Direct backing risk unavailable')
    return {status:'indicative',at:Date.now(),input:q.input,baseSymbol:q.baseSymbol,quotedBuyMin:0,returnMin:q.returned,
      conditionalLoss:q.input-q.returned,conditionalLossPct:100*(q.input-q.returned)/q.input,slippageBps:0,
      firstRoute:'Direct underlying wrap',secondRoute:'Burn / redeem',
      explanation:`Code-derived fee-cap scenario, not an executable quote: wrap ${q.buyBps/100}%, redeem ${q.sellBps/100}%, underlying transfer fees ${q.underlyingTransferIn+q.underlyingTransferOut} ${q.baseSymbol}. ${q.baseMint !== CHAIN.WSOL_MINT ? 'Underlying units only; SOL conversion not included. ' : ''}Source-to-deployed binary match unverified.`}
  } catch {return unavailableRisk('Direct backing risk unavailable')}
  finally { clearTimeout(t) }
}

async function quoteRiskForCard(baseMint: string, tokenMint: string, amount: number, baseSymbol: string) {
  if (baseMint === CHAIN.WSOL_MINT && tokenMint !== CHAIN.TORO_MINT && tokenMint !== baseMint) {
    const backing = await quoteBackingScenario(tokenMint, amount)
    if (backing.status !== 'unavailable') return backing
  }
  return quoteImmediateRoundTrip(baseMint,tokenMint,amount,baseSymbol)
}

// A card grid must not fan out concurrent, duplicate quote calls.
const pending = new Map<string, Promise<RoundTripRisk>>()
const cached = new Map<string, RoundTripRisk>()
const jobs: Array<() => void> = []
let running = 0
function drain() {
  while (running < 2 && jobs.length) {
    running++
    jobs.shift()!()
  }
}
export function getSharedRoundTrip(baseMint: string, tokenMint: string, amount: number, baseSymbol: string) {
  const key = [baseMint, tokenMint, amount, baseSymbol].join('|')
  const recent = cached.get(key)
  if (recent && Date.now() - recent.at < RISK_QUOTE_TTL_MS) return Promise.resolve(recent)
  const active = pending.get(key)
  if (active) return active
  const task = new Promise<RoundTripRisk>((resolve) => {
    jobs.push(() => void quoteRiskForCard(baseMint, tokenMint, amount, baseSymbol)
      .then(result => {
        cached.set(key, result)
        if (cached.size > 150) cached.delete(cached.keys().next().value!)
        resolve(result)
      }).finally(() => { pending.delete(key); running--; drain() }))
  })
  pending.set(key, task)
  drain()
  return task
}
