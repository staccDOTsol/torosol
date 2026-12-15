import { Cpu, ExternalLink, Flame, Layers, Radio, ShieldCheck, Sparkles, Zap } from 'lucide-react'
import { shortAddr } from '../lib/constants'
import type { EmpireEnginesPayload } from '../lib/types'

interface EmpireEnginesPanelProps {
  engines: EmpireEnginesPayload | null | undefined
  operatorSol?: number
  liveNavSol?: number | null
}

export function EmpireEnginesPanel({ engines, operatorSol, liveNavSol }: EmpireEnginesPanelProps) {
  if (!engines) return null

  const k = engines.keeper
  const dz = engines.meteoraDeadzone
  const hj = engines.harvesterAndJackpots
  const df = engines.dropInFactory
  const ud = engines.unbrickAndDislocation

  const opSol = operatorSol !== undefined && operatorSol > 0 ? operatorSol : k.operatorSol
  const dzProfitSol = dz.totalNetProfitLamports / 1e9

  return (
    <section className="card engines-panel section-gap" aria-label="Autonomous Empire Engines">
      <div className="engines-head">
        <div className="engines-title-wrap">
          <div className="eyebrow" style={{ color: 'var(--cyan)' }}>
            <Cpu size={14} /> AUTONOMOUS EMPIRE ENGINES (WAVE 11-12)
          </div>
          <div className="engines-subtitle">
            5 live mainnet production engines running Solana Transaction v1 (0x81), 60/40 NAV-burn + SOL war-chest scaling, and zero-restart 60s Drop-In pool hot-loading.
          </div>
        </div>
        <div className="tag-row">
          <span className="micro-tag green">5 / 5 ENGINES LIVE</span>
          <span className="micro-tag cyan">SOLANA TX v1 (0x81)</span>
          <span className="micro-tag gold">
            {k.burnRatioPct}% BURN / {k.redeemRatioPct}% REDEEM
          </span>
          <span className="micro-tag green">WAR CHEST: {opSol.toFixed(2)} SOL</span>
        </div>
      </div>

      <div className="engines-grid">
        {/* 1. Keeper v2.71 */}
        <article className="engine-card accent-emerald">
          <div className="engine-card-head">
            <div className="engine-card-title">
              <Flame size={14} style={{ color: 'var(--emerald)' }} />
              <span>KEEPER {k.version} (60/40 + WAR CHEST)</span>
            </div>
            <span className="engine-pill live">LIVE 24/7</span>
          </div>
          <div className="engine-metric-big pos">
            {k.burnRatioPct}% BURN / {k.redeemRatioPct}% SOL REDEEM
          </div>
          <div className="engine-kv-list">
            <div className="engine-kv">
              <span>Active toroSOL Vaults</span>
              <strong>{k.activeToroRigs} live rigs</strong>
            </div>
            <div className="engine-kv">
              <span>Bidirectional Muleta</span>
              <strong className="cyan">
                {k.bidirectionalMuleta ? `Active (${k.reverseWavesSniped}+ rev sniped)` : 'Forward only'}
              </strong>
            </div>
            <div className="engine-kv">
              <span>War-Chest Guard</span>
              <strong className="pos">
                &gt;= {k.warChestFloorSol.toFixed(2)} SOL ({opSol.toFixed(2)} live)
              </strong>
            </div>
            <div className="engine-kv">
              <span>Band Auto-Dial</span>
              <strong className="gold">
                {k.bandMode} {liveNavSol ? `· ${liveNavSol.toFixed(4)} NAV` : ''}
              </strong>
            </div>
          </div>
        </article>

        {/* 2. Meteora Private Dead-Zone v1 Printer */}
        <article className="engine-card accent-cyan">
          <div className="engine-card-head">
            <div className="engine-card-title">
              <Radio size={14} style={{ color: 'var(--cyan)' }} />
              <span>METEORA PRIVATE DEAD-ZONE v1</span>
            </div>
            <span className="engine-pill cyan">{dz.status}</span>
          </div>
          <div className="engine-metric-big cyan">
            {dz.liveConfirmed} LIVE FILLS · +{dzProfitSol.toFixed(6)} SOL
          </div>
          <div className="engine-kv-list">
            <div className="engine-kv">
              <span>Wire &amp; OPSEC</span>
              <strong>{dz.txVersion} · 0-delta vault</strong>
            </div>
            {dz.pools.map((p) => (
              <div key={p.pool} className="engine-kv">
                <span>
                  <a
                    href={`https://solscan.io/account/${p.pool}`}
                    target="_blank"
                    rel="noreferrer"
                    className="engine-link"
                  >
                    {shortAddr(p.pool, 4)}
                  </a>{' '}
                  ({p.pair})
                </span>
                <strong className="pos">
                  {p.feeAbsorptionPct}% abs{p.spreadBps !== undefined ? ` · ${p.spreadBps.toFixed(1)}bp` : ''}
                </strong>
              </div>
            ))}
            <div className="engine-kv">
              <span>Surveillance ({dz.daemonName})</span>
              <strong>
                {dz.ticks} ticks · {dz.deadzoneHits} dead-zone hits
              </strong>
            </div>
          </div>
          {dz.recentSig && (
            <div className="engine-footer-row">
              <a
                href={`https://solscan.io/tx/${dz.recentSig}`}
                target="_blank"
                rel="noreferrer"
                className="engine-tx-link"
              >
                Latest v1 fill {shortAddr(dz.recentSig, 5)} <ExternalLink size={11} />
              </a>
            </div>
          )}
        </article>

        {/* 5. Unbrick & Dislocation Strike Engines */}
        <article className="engine-card accent-crimson">
          <div className="engine-card-head">
            <div className="engine-card-title">
              <Zap size={14} style={{ color: 'var(--crimson)' }} />
              <span>UNBRICK &amp; DISLOCATION STRIKES</span>
            </div>
            <span className="engine-pill gold">LIVE · v1</span>
          </div>
          <div className="engine-metric-big gold">
            +{ud.lstDislocationProfitLamports.toLocaleString('en-US')} lam + ${ud.unbrickedTvlUsd.toFixed(2)} UNBRICKED
          </div>
          <div className="engine-kv-list">
            <div className="engine-kv">
              <span>TransferHook Unbrick (src/29)</span>
              <strong className="pos">
                <a
                  href={`https://solscan.io/account/${ud.unbrickedPool}`}
                  target="_blank"
                  rel="noreferrer"
                  className="engine-link"
                >
                  {ud.unbrickedPair}
                </a>{' '}
                (${ud.unbrickedTvlUsd.toFixed(2)})
              </strong>
            </div>
            <div className="engine-kv">
              <span>Bandit Auto-Enrollment</span>
              <strong>
                {ud.unbrickedMintCount} mints cleared · {ud.banditPoolCount}-pool bandit
              </strong>
            </div>
            <div className="engine-kv">
              <span>3-Protocol LST-vs-NAV Arb (src/31)</span>
              <strong className="cyan">
                {shortAddr(ud.lstDislocationPool, 4)} · {ud.lstDislocationTxBytes.toLocaleString('en-US')} B v1
              </strong>
            </div>
            <div className="engine-kv">
              <span>Risk-Free Confirmed Profit</span>
              <strong className="pos">
                +{(ud.lstDislocationProfitLamports / 1e9).toFixed(6)} SOL ({ud.lstDislocationCu.toLocaleString('en-US')} CU)
              </strong>
            </div>
          </div>
          {ud.lstDislocationSig && (
            <div className="engine-footer-row">
              <a
                href={`https://solscan.io/tx/${ud.lstDislocationSig}`}
                target="_blank"
                rel="noreferrer"
                className="engine-tx-link"
              >
                Confirmed v1 arb {shortAddr(ud.lstDislocationSig, 5)} <ExternalLink size={11} />
              </a>
            </div>
          )}
        </article>

        {/* 3. Adversarial-Safe v1 Harvester & Empire Jackpots */}
        <article className="engine-card engine-card-wide accent-gold">
          <div className="engine-card-head">
            <div className="engine-card-title">
              <ShieldCheck size={14} style={{ color: 'var(--gold)' }} />
              <span>ADVERSARIAL-SAFE v1 HARVESTER &amp; EMPIRE JACKPOTS (src/26 + src/32..34)</span>
            </div>
            <span className="engine-pill gold">{hj.splitLabel}</span>
          </div>

          <div className="engine-jackpot-summary">
            <span>
              Harvested Live: <strong className="pos">+{engines.totalJackpotHarvestedSol.toFixed(3)} SOL</strong>
            </span>
            <span>
              {hj.altClosed >= hj.altTargetCount ? 'ALTs Closed:' : 'ALTs Reclaiming:'}{' '}
              <strong className="cyan">
                {hj.altClosed.toLocaleString('en-US')}/{hj.altTargetCount.toLocaleString('en-US')} (+
                {hj.altTargetSol.toFixed(2)} SOL)
              </strong>
            </span>
            <span>
              Beat #5 Burn-to-NAV:{' '}
              <strong className="gold">
                +{hj.burnToNavTotalBps.toFixed(1)} bps ({hj.burnToNavPendingSol.toFixed(2)} SOL queued)
              </strong>
            </span>
          </div>

          <div className="engine-receipts-list">
            {hj.receipts.map((rc) => (
              <div key={rc.label} className="engine-receipt-row">
                <div className="engine-receipt-main">
                  <div className="engine-receipt-top">
                    <strong>{rc.label}</strong>
                    {rc.badge && <span className="engine-mini-badge">{rc.badge}</span>}
                  </div>
                  <div className="engine-receipt-detail">{rc.detail}</div>
                </div>
                <div className="engine-receipt-right">
                  <strong className="pos">{rc.amount}</strong>
                  {rc.signature ? (
                    <a
                      href={`https://solscan.io/tx/${rc.signature}`}
                      target="_blank"
                      rel="noreferrer"
                      className="engine-tx-link"
                    >
                      {shortAddr(rc.signature, 4)} <ExternalLink size={10} />
                    </a>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </article>

        {/* 4. Drop-In Pool & 72h Rent-Recycling Factory */}
        <article className="engine-card engine-card-wide accent-emerald">
          <div className="engine-card-head">
            <div className="engine-card-title">
              <Layers size={14} style={{ color: 'var(--emerald)' }} />
              <span>DROP-IN POOL &amp; 72H RENT-RECYCLING FACTORY (src/30 + FLEET v2.6.12)</span>
            </div>
            <span className="engine-pill live">
              {df.liveCount} LIVE · {df.hotLoadIntervalSec}s HOT-LOAD
            </span>
          </div>

          <div className="engine-factory-bar">
            <span>
              <Sparkles size={11} style={{ color: 'var(--gold)' }} /> ${df.sunkRentUsd.toFixed(2)} sunk rent ($
              {df.dormantReactivateUsd.toFixed(2)} dormant reactivate)
            </span>
            <span>{df.pruneHours}h auto-prune rent-reclaim</span>
            <span>
              {df.soloLpPct}% solo LP + {df.protoRakePct}% proto rake
            </span>
          </div>

          <div className="engine-rigs-grid">
            {df.rigs.map((rig) => (
              <a
                key={rig.pool}
                href={`https://solscan.io/account/${rig.pool}`}
                target="_blank"
                rel="noreferrer"
                className={`engine-rig-chip ${rig.status === 'live' ? 'is-live' : ''}`}
                title={`${rig.pair} (${rig.feeBps}bp) - ${rig.pool}`}
              >
                <div className="engine-rig-top">
                  <span className="engine-rig-dot" />
                  <strong>{rig.pair}</strong>
                  <span className="engine-rig-fee">{rig.feeBps}bp</span>
                </div>
                <div className="engine-rig-sub">
                  <span>{shortAddr(rig.pool, 4)}</span>
                  <span className={rig.kind === 'toro_bridge' ? 'pos' : 'cyan'}>
                    {rig.kind === 'toro_bridge' ? 'T22 BURN' : '0% TRIPLE'}
                  </span>
                </div>
              </a>
            ))}
          </div>
        </article>
      </div>
    </section>
  )
}
