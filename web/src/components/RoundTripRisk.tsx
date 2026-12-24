import { useEffect, useRef, useState } from 'react'
import { CHAIN } from '../lib/constants'
import { CARD_RISK_AMOUNT, getSharedRoundTrip, RISK_QUOTE_TTL_MS, type RoundTripRisk as RiskQuote } from '../lib/roundTripRisk'
import './RoundTripRisk.css'

type Props = {
  mint: string
  baseMint?: string
  amount?: number
  baseSymbol?: string
  /** Optional fixed reason for undeployed/no-trade assets, never guessed. */
  disabledReason?: string
  compact?: boolean
}

export function RoundTripRisk({ mint, baseMint = CHAIN.WSOL_MINT, amount = CARD_RISK_AMOUNT, baseSymbol = 'SOL', disabledReason, compact = false }: Props) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [quote, setQuote] = useState<{ key: string; value: RiskQuote } | null>(null)
  const key = [baseMint, mint, amount, baseSymbol].join('|')
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver !== 'function') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)), { rootMargin: '80px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible || disabledReason || !Number.isFinite(amount) || amount <= 0 || mint === baseMint) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const run = async () => {
      setQuote(previous => previous?.key === key && Date.now() - previous.value.at < RISK_QUOTE_TTL_MS ? previous : null)
      const value = await getSharedRoundTrip(baseMint, mint, amount, baseSymbol)
      if (!alive) return
      setQuote({ key, value })
      // A stale successful quote must not stay on screen as current.
      timer = setTimeout(run, value.status === 'unavailable' ? 60_000 : Math.max(250, RISK_QUOTE_TTL_MS - (Date.now() - value.at) + 250))
    }
    timer = setTimeout(run, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [visible, key, mint, baseMint, baseSymbol, amount, disabledReason])

  const value = quote?.key === key && Date.now() - quote.value.at < RISK_QUOTE_TTL_MS ? quote.value : null
  const unavailable = disabledReason ?? (mint === baseMint ? 'Same token; no round trip' :
    !Number.isFinite(amount) || amount <= 0 ? 'Enter a positive amount' :
      value?.status === 'unavailable' ? value.reason : null)
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 8 })
  return (
    <span ref={ref} className={`roundtrip-risk ${compact ? 'compact' : ''}`} data-testid="roundtrip-risk" aria-live="polite">
      <strong>Max immediate round-trip risk</strong>
      {(value?.status === 'quoted' || value?.status === 'indicative') && !unavailable ? (
        <>
          <span className="risk-value">{value.conditionalLossPct.toFixed(2)}% · {fmt(value.conditionalLoss)} {value.baseSymbol} {value.status === 'indicative' ? 'scenario loss' : 'quoted max loss'}</span>
          <small>{fmt(value.input)} {value.baseSymbol} buy → sell: {value.status === 'indicative' ? 'scenario return' : 'quoted minima return'} {fmt(value.returnMin)} {value.baseSymbol}{value.slippageBps > 0 ? ' (1.5% tolerance/leg)' : ''}.</small>
          {value.explanation && <small>{value.explanation}</small>}
          <small>{value.status === 'indicative' ? 'Max executable loss unavailable. ' : 'Conditional on both quotes executing. '}Not an absolute cap; network/rent, price changes and protocol/underlying risks excluded.</small>
        </>
      ) : (
        <>
          <span className="risk-unavailable">Unavailable · {unavailable || (visible ? 'awaiting live buy + sell quotes' : 'live quote not yet loaded')}</span>
          {!compact && <small>No maximum loss established. Network/rent, price changes and protocol/underlying risks remain.</small>}
        </>
      )}
    </span>
  )
}
