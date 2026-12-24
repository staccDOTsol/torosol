import { useEffect, useState } from 'react'
import { CHAIN, shortAddr } from '../lib/constants'
import { buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
import './ReferralProgram.css'

type Board = { source: string; asOf: string; discovered: number; successful: number; receiptsRead: number; completeWindow: boolean; fromSlot: number | null; toSlot: number | null; fee: { sharePct: number; depositFeeBps: number } | null; rows: Array<{ account: string; wallet: string | null; deposits: number; depositLamports: string; signature: string }> }

export function ReferralProgram({ wallet, referrer, onConnect, currentFee }: { currentFee?: Board['fee']; wallet?: string | null; referrer?: string | null; onConnect?: () => void }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const r = await fetch('/api/referrals', { signal: abort.signal })
        if (r.status === 202) {
          if (!abort.signal.aborted) timer = window.setTimeout(load, 5000)
          return
        }
        if (!r.ok) throw new Error('referrals unavailable')
        const b = await r.json()
        if (b.source !== 'solana-mainnet:finalized:stake-pool:DepositSol' || !Array.isArray(b.rows)) throw new Error('invalid source')
        if (!abort.signal.aborted) { setBoard(b); setError(false); timer = window.setTimeout(load, 60_000) }
      } catch {
        if (!abort.signal.aborted) { setError(true); timer = window.setTimeout(load, 15000) }
      }
    }
    void load()
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [])
  const fee = currentFee ?? board?.fee
  const link = wallet ? buildAbsoluteShareUrl(buildTokenPath(CHAIN.TORO_MINT, { action: 'mint', ref: wallet })) : null
  return <section className="toro-referral" aria-label="toroSOL referral program">
    <div className="toro-referral-head">
      <div><strong>REFERRAL PROGRAM</strong><p>Share your personal toroSOL buy link.</p></div>
      {link ? <button className="toro-referral-btn" type="button" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true) } catch { setCopied(false) } }}>{copied ? 'Copied!' : 'Copy referral link'}</button> : <button className="toro-referral-btn" type="button" onClick={onConnect}>Connect to refer</button>}
    </div>
    {link && <input aria-label="Your referral link" value={link} readOnly onFocus={e => e.target.select()} />}
    {referrer && referrer !== wallet && <p>Referred by <a href={`https://solscan.io/account/${referrer}`} target="_blank" rel="noreferrer">{shortAddr(referrer)}</a>. Attribution requires the referrer’s existing toroSOL token account at execution.</p>}
    <p>{fee ? `Observed native mint fee: ${fee.depositFeeBps / 100}%; referral share: ${fee.sharePct}% of that fee.${fee.depositFeeBps === 0 ? ' No fee payout at the current zero mint fee.' : ''}` : 'Referral compensation is a share of the native mint fee; the current on-chain fee configuration is not yet verified.'}</p>
    <p>Referral wallet must already hold a toroSOL token account. No guaranteed payout.</p>
    <strong>REFERRAL LEADERBOARD</strong>
    {!board ? <p>{error ? 'Finalized mainnet referral receipts unavailable; retrying.' : 'Preparing first verified snapshot in the background…'}</p> : <>
      <p>Recent pool activity · as of {new Date(board.asOf).toLocaleString()} · {board.receiptsRead}/{board.successful} successful receipts read, {board.discovered} discovered · {board.completeWindow ? 'window read' : 'partial coverage'} · not lifetime earnings.</p>
      {board.rows.length === 0 ? <p>{board.receiptsRead ? 'No distinct referral accounts observed in the decoded window.' : 'No readable successful receipts in this window.'}</p> :
        <ol>{board.rows.slice(0, 5).map((r) => <li key={r.account}><a href={`https://solscan.io/account/${r.wallet ?? r.account}`} target="_blank" rel="noreferrer">{shortAddr(r.wallet ?? r.account)}</a>{!r.wallet && ' (token account)'} · {r.deposits} deposit{r.deposits === 1 ? '' : 's'} · {(Number(r.depositLamports) / 1e9).toLocaleString(undefined, { maximumFractionDigits: 6 })} SOL referred · <a href={`https://solscan.io/tx/${r.signature}`} target="_blank" rel="noreferrer">receipt</a></li>)}</ol>}
      <p>Ranked by attributed native deposits, not rewards earned. <a href="/api/referrals" target="_blank" rel="noreferrer">Source receipts/coverage</a></p>
    </>}
  </section>
}
