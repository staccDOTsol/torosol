import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, ExternalLink, Flame, ShieldCheck, Sparkles } from 'lucide-react'
import { computeBurnNavImpact, prepareBurnClientFallback } from '../lib/burnClient'
import { shortAddr } from '../lib/constants'
import type { ArenaState, PrepareBurnResponse, WalletHookState } from '../lib/types'

interface BurnToNavPanelProps {
  wallet: WalletHookState
  state: ArenaState | null
  onOpenWalletPicker: () => void
  onBurnConfirmed: (args: {
    signature: string
    burnToro: number
    navBefore: number
    navAfter: number
    deltaPct: number
    actor: string
  }) => void
}

export function BurnToNavPanel({
  wallet,
  state,
  onOpenWalletPicker,
  onBurnConfirmed,
}: BurnToNavPanelProps) {
  const [amountStr, setAmountStr] = useState('0.1')
  const [includeCrank, setIncludeCrank] = useState(true)
  const [prep, setPrep] = useState<PrepareBurnResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [txSig, setTxSig] = useState<string | null>(null)

  const tvlSol = state?.backing.tvlSol ?? 6.417
  const poolTokenSupply = state?.backing.poolTokenSupply ?? 5.0117
  const mintSupply = state?.backing.mintSupply ?? poolTokenSupply
  const solUsd = state?.prices.solUsd ?? 72.15
  const userToroBal = wallet.toroBalance

  useEffect(() => {
    setPrep(null)
    setErr(null)
    setTxSig(null)
  }, [amountStr, includeCrank, wallet.connected?.address])

  const parsedAmt = Number(amountStr)
  const validAmt = Number.isFinite(parsedAmt) && parsedAmt > 0 ? parsedAmt : 0

  const impact = useMemo(
    () =>
      computeBurnNavImpact({
        burnToro: validAmt,
        tvlSol,
        poolTokenSupply,
        mintSupply,
        solUsd,
      }),
    [validAmt, tvlSol, poolTokenSupply, mintSupply, solUsd],
  )

  const insufficientBalance =
    wallet.connected !== null && userToroBal !== null && validAmt > userToroBal + 1e-9

  const applyPreset = (preset: '0.05' | '0.1' | '0.5' | 'MAX') => {
    if (preset === 'MAX') {
      if (userToroBal !== null && userToroBal > 0) {
        // Leave 0 dust or burn full spendable toroSOL (capped at 99.5% of supply)
        const safeMax = Math.min(userToroBal, mintSupply * 0.995)
        setAmountStr(safeMax.toFixed(6).replace(/\.?0+$/, ''))
      } else {
        setAmountStr('0.5')
      }
      return
    }
    setAmountStr(preset)
  }

  const handleSimulate = async () => {
    if (!wallet.connected) {
      onOpenWalletPicker()
      return
    }
    if (validAmt <= 0) {
      setErr('Enter a positive toroSOL amount to burn')
      return
    }
    if (insufficientBalance) {
      setErr(
        `Insufficient toroSOL balance (have ${(userToroBal ?? 0).toFixed(6)}, requested ${validAmt.toFixed(6)})`,
      )
      return
    }

    setBusy(true)
    setErr(null)
    setTxSig(null)

    try {
      const res = await fetch('/api/prepare-burn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: wallet.connected.address,
          toroAmount: validAmt,
          includeCrank,
        }),
      })
      if (res.ok) {
        const data = (await res.json()) as PrepareBurnResponse
        setPrep(data)
        return
      }
      const errBody = await res.json().catch(() => ({}))
      // If server endpoint is missing (404/405 in static host), use client-side Solana tx fallback
      if (res.status === 404 || res.status === 405) {
        const fallback = await prepareBurnClientFallback({
          payer: wallet.connected.address,
          toroAmount: validAmt,
          includeCrank,
          tvlSol,
          poolTokenSupply,
          mintSupply,
          solUsd,
        })
        setPrep(fallback)
        return
      }
      throw new Error((errBody as any).error || `Simulation failed (HTTP ${res.status})`)
    } catch (e: any) {
      setErr(e?.message || 'Burn simulation failed')
    } finally {
      setBusy(false)
    }
  }

  const handleSignAndBurn = async () => {
    if (!prep || !wallet.connected) return
    setBusy(true)
    setErr(null)
    try {
      const sig = await wallet.signAndBroadcast(prep.unsignedTxBase64)
      setTxSig(sig)
      setPrep(null)
      onBurnConfirmed({
        signature: sig,
        burnToro: prep.impact.burnToro,
        navBefore: prep.impact.navBefore,
        navAfter: prep.impact.navAfter,
        deltaPct: prep.impact.deltaPct,
        actor: wallet.connected.address,
      })
    } catch (e: any) {
      setErr(e?.message || 'Wallet signing or broadcast failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="input-box burn-input">
        <div className="input-top">
          <span>PERMANENTLY BURN toroSOL TO LIFT NAV FLOOR</span>
          <span>
            {wallet.connected
              ? `BAL: ${userToroBal !== null ? userToroBal.toFixed(4) : '...'} toroSOL`
              : 'CONNECT TO LOAD BAL'}
          </span>
        </div>
        <div className="amount-row">
          <input
            className="amount-input"
            type="number"
            min="0.0001"
            step="0.05"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            aria-label="toroSOL amount to burn to NAV"
          />
          <span className="token-pill toro">toroSOL</span>
        </div>
        <div className="preset-row">
          {(['0.05', '0.1', '0.5', 'MAX'] as const).map((p) => (
            <button key={p} type="button" className="preset-btn" onClick={() => applyPreset(p)}>
              {p === 'MAX' ? 'MAX' : `${p}`}
            </button>
          ))}
        </div>
      </div>

      {/* Real-Time On-Chain Impact Preview */}
      <div className="burn-impact-box">
        <div className="burn-impact-header">
          <span style={{ color: 'var(--gold)', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Flame size={13} /> ON-CHAIN NAV IMPACT PREVIEW
          </span>
          <span className="micro-tag green">100% PERMANENT LIFT</span>
        </div>

        <div className="burn-floor-arrow">
          <span style={{ color: 'var(--muted)' }}>{impact.navBefore.toFixed(6)}</span>
          <ArrowRight size={14} style={{ color: 'var(--gold)' }} />
          <span className="pos">{impact.navAfter.toFixed(6)} SOL</span>
        </div>

        <div className="quote-row">
          <span style={{ color: 'var(--muted)' }}>+Δ SOL / toroSOL</span>
          <strong className="gold">+{impact.deltaSolPerToro.toFixed(6)} SOL</strong>
        </div>
        <div className="quote-row">
          <span style={{ color: 'var(--muted)' }}>+Δ% FLOOR BOOST</span>
          <strong className="pos">
            +{impact.deltaPct.toFixed(3)}% (+{impact.deltaBps.toFixed(1)} bps · +{impact.floorDeltaPp.toFixed(3)} pp)
          </strong>
        </div>
        <div className="quote-row">
          <span style={{ color: 'var(--muted)' }}>SUPPLY BURNED</span>
          <span>
            {impact.burnToro.toFixed(4)} toroSOL (<strong>-{impact.supplyBurnedPct.toFixed(2)}%</strong> · ~$
            {impact.valueDonatedUsd.toFixed(2)})
          </span>
        </div>
        <div className="quote-row">
          <span style={{ color: 'var(--muted)' }}>BENEFICIARIES</span>
          <span className="cyan">100% Permanent Lift for All Holders</span>
        </div>
      </div>

      <label className="burn-toggle-row">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--text)' }}>
          <input
            type="checkbox"
            checked={includeCrank}
            onChange={(e) => setIncludeCrank(e.target.checked)}
            style={{ accentColor: '#ffb800' }}
          />
          Atomic Sanctum Crank (UpdateValidatorList + UpdateStakePool)
        </span>
        <span className="micro-tag gold">1 TX</span>
      </label>

      {prep && (
        <div className={`sim-box ${prep.simulation.ok ? 'ok' : 'bad'}`}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            {prep.simulation.ok
              ? `BURN SIMULATION PASSED (${prep.simulation.unitsConsumed.toLocaleString()} CU)`
              : `SIMULATION FAILED: ${JSON.stringify(prep.simulation.err)}`}
          </div>
          <div>
            Burn {prep.impact.burnToro.toFixed(4)} toroSOL from ATA {shortAddr(prep.userAta, 5)} → NAV{' '}
            <strong className="pos">{prep.impact.navAfter.toFixed(6)} SOL</strong> (+{prep.impact.deltaPct.toFixed(3)}%)
          </div>
        </div>
      )}

      {err && <div className="sim-box bad">{err}</div>}

      {txSig && (
        <div className="sim-box ok">
          <Sparkles size={13} style={{ display: 'inline', marginRight: 5, color: 'var(--gold)' }} />
          NAV Floor Permanently Raised!{' '}
          <a
            href={`https://solscan.io/tx/${txSig}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--emerald)', fontWeight: 700 }}
          >
            View TX {shortAddr(txSig, 6)} <ExternalLink size={11} style={{ display: 'inline' }} />
          </a>
        </div>
      )}

      {prep && prep.simulation.ok ? (
        <button type="button" className="cta-primary cta-crimson" disabled={busy} onClick={() => void handleSignAndBurn()}>
          <Flame size={17} />
          {busy ? 'AWAITING WALLET SIGNATURE...' : `SIGN & BURN ${prep.impact.burnToro.toFixed(4)} toroSOL TO NAV`}
        </button>
      ) : (
        <button
          type="button"
          className="cta-primary cta-crimson"
          disabled={busy || validAmt <= 0}
          onClick={() => void handleSimulate()}
        >
          {wallet.connected ? <ShieldCheck size={17} /> : <Flame size={17} />}
          {busy
            ? 'SIMULATING ATOMIC BURN + CRANK...'
            : wallet.connected
              ? `SIMULATE BURN ${validAmt.toFixed(3)} toroSOL → +${impact.deltaPct.toFixed(2)}% FLOOR`
              : 'CONNECT WALLET TO BURN TO NAV'}
        </button>
      )}
    </>
  )
}
