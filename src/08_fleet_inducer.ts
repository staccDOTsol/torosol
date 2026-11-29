#!/usr/bin/env bun
/**
 * 08_fleet_inducer.ts — 24/7 All-384-Config Orca Fee-Auth Arb-Gap Inducer & Protocol-Rake Engine.
 *
 * Uses ORCA_AUTH_KEYPAIR (~/.config/solana/id.json, feeAuthority + collectProtocolFeesAuthority on all 384
 * WhirlpoolsConfigs / ~130 active pools) + MANAGER_KEYPAIR (~/hooked.json, gas payer + fee recipient) to:
 *   1. Enforce max 25.00% (2500 bps) protocolFeeRate across every active non-keeper pool we control.
 *   2. Continuously track live on-chain sqrtPrice vs Jupiter v3 fair price + cross-pool triangular gaps
 *      across all liquid pools (>= $5 TVL, excluding toroSOL pools owned by 03_keeper_service.ts).
 *   3. Dynamically surf feeRate (ixSetFeeRate):
 *      - Unlock fee-locked arb gaps by dropping feeRate to ~55% of |gapBps| so Jupiter/Jito arbers swarm in.
 *      - Capture under-priced spread (e.g. 1-3bp pools with 15-80bp gaps) by lifting feeRate to ~55% of |gapBps|.
 *      - Pulse idle high-TVL pools (>= $20, fee > 5bp, 0 owed delta for >= 10m) down to 5bp for 2m to invite fills.
 *   4. Auto-harvest SOL/USDC (zero-waste) protocol fees straight into 331 working capital while strictly
 *      respecting MIN_SOL_RESERVE (>= 0.20 SOL gas guard so toroSOL keeper is never starved).
 *
 * Usage:
 *   bun run src/08_fleet_inducer.ts --once          (1 pass: upgrade proto rates + surf fees + harvest)
 *   bun run src/08_fleet_inducer.ts                 (24/7 daemon, 30s ticks)
 *   DRY_RUN=1 bun run src/08_fleet_inducer.ts --once
 */
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { log, simulateOrSendTx, sleep } from './tx'
import {
  deriveAta,
  ixCollectProtocolFeesV2,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
const ONCE = process.argv.includes('--once')
const FLEET_SCAN_FILE = path.join(STATE_DIR, 'live_fleet_scan.json')
const FLEET_STATE_FILE = path.join(STATE_DIR, 'fleet_inducer_state.json')
const TICK_MS = Number(process.env.FLEET_TICK_MS ?? '30000')
const HARVEST_TICK_MS = Number(process.env.FLEET_HARVEST_TICK_MS ?? '600000')
const MIN_SOL_FEE_GUARD = Number(process.env.FLEET_MIN_SOL_FEE_GUARD ?? '0.183') // strictly above keeper 0.180 SOL reserve (setFeeRate costs ~0.000006 SOL)
const MIN_SOL_GUARD = Number(process.env.FLEET_MIN_SOL_GUARD ?? '0.205') // larger buffer for proto upgrades / ATA harvests
const MIN_HARVEST_USD = Number(process.env.FLEET_MIN_HARVEST_USD ?? '0.15')
const PRIO_FEE = Number(process.env.PRIO_FEE ?? '3000')
const MAX_PROTO_RATE = 2500 // 25.00% max Orca Whirlpool protocol rake
const BSDD_SOL_USDC_POOL = 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ'
const BSDD_FLOOR_FEE = 300 // 3.00bp (3x old 1bp while clearing normal 4-10bp SOL/USDC arb ticks)

interface ScannedPool {
  pool: string
  config: string
  feeAuth: boolean
  collectAuth: boolean
  ts: number
  feeRate: number
  protoRate: number
  L: string
  mintA: string
  mintB: string
  vaultA: string
  vaultB: string
  uiA: number
  uiB: number
  decA: number
  decB: number
  tvlUsd: number
}

interface PoolTrack {
  lastOwedKey: string
  lastActivityMs: number
  lastFeeChangeMs: number
  pulseUntilMs: number
  baseFeeRate: number
  feeChanges: number
  harvests: number
}

interface FleetState {
  updatedAt: string
  protoUpgradesTotal: number
  feeChangesTotal: number
  harvestsTotal: number
  pools: Record<string, PoolTrack>
}

function loadFleetState(): FleetState {
  try {
    if (fs.existsSync(FLEET_STATE_FILE)) {
      return JSON.parse(fs.readFileSync(FLEET_STATE_FILE, 'utf8'))
    }
  } catch {}
  return { updatedAt: '', protoUpgradesTotal: 0, feeChangesTotal: 0, harvestsTotal: 0, pools: {} }
}

function saveFleetState(st: FleetState): void {
  st.updatedAt = new Date().toISOString()
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const tmp = `${FLEET_STATE_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2))
  fs.renameSync(tmp, FLEET_STATE_FILE)
}

async function fetchJupPrices(mints: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const uniq = Array.from(new Set(mints))
  for (let i = 0; i < uniq.length; i += 50) {
    try {
      const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${uniq.slice(i, i + 50).join(',')}`, {
        signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) continue
      const j = (await r.json()) as Record<string, { usdPrice?: number }>
      for (const [k, v] of Object.entries(j)) {
        if (v?.usdPrice && Number.isFinite(Number(v.usdPrice))) out[k] = Number(v.usdPrice)
      }
    } catch {}
  }
  return out
}

function clampFee(hundredthsBp: number, min = 100, max = 30_000): number {
  return Math.max(min, Math.min(max, Math.round(hundredthsBp)))
}

async function upgradeAllUnderMonetizedProtoRates(
  conn: Connection,
  pools: ScannedPool[],
  keeperPools: Set<string>,
  manager: ReturnType<typeof loadManagerKeypair>,
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>,
  st: FleetState,
): Promise<number> {
  const candidates = pools.filter((p) => p.feeAuth && !keeperPools.has(p.pool))
  if (candidates.length === 0) return 0

  // Verify live on-chain protocolFeeRate first (so we never send redundant txs)
  const keys = candidates.map((p) => new PublicKey(p.pool))
  const accs: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < keys.length; i += 100) {
    accs.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), 'confirmed')))
  }
  const needUpgrade: ScannedPool[] = []
  for (let i = 0; i < candidates.length; i++) {
    const acc = accs[i]
    if (!acc) continue
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity > 0n && wp.protocolFeeRate < MAX_PROTO_RATE) {
      needUpgrade.push(candidates[i]!)
    }
  }
  if (needUpgrade.length === 0) return 0

  const solBal = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  if (solBal < MIN_SOL_GUARD) {
    log(`[fleet-proto] skipping ${needUpgrade.length} upgrades: native SOL ${solBal.toFixed(4)} < ${MIN_SOL_GUARD}`)
    return 0
  }

  log(`[fleet-proto] upgrading ${needUpgrade.length} active pools to protocolFeeRate=${MAX_PROTO_RATE} (25.00% max rake)`)
  let upgraded = 0
  const BATCH = 9
  for (let i = 0; i < needUpgrade.length; i += BATCH) {
    const chunk = needUpgrade.slice(i, i + BATCH)
    const ixs = chunk.map((p) =>
      ixSetProtocolFeeRate({
        config: new PublicKey(p.config),
        whirlpool: new PublicKey(p.pool),
        feeAuthority: orcaAuth.publicKey,
        protocolFeeRate: MAX_PROTO_RATE,
      }),
    )
    try {
      await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
        cuLimit: 25_000 + chunk.length * 10_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: `fleet:proto25(${i + 1}..${i + chunk.length}/${needUpgrade.length})`,
      })
      upgraded += chunk.length
      if (!DRY_RUN) {
        st.protoUpgradesTotal += chunk.length
        saveFleetState(st)
      }
    } catch (e) {
      log(`[fleet-proto] batch error: ${(e as Error).message.slice(0, 160)}`)
    }
  }
  return upgraded
}

async function runFeeSurfTick(
  conn: Connection,
  watched: ScannedPool[],
  manager: ReturnType<typeof loadManagerKeypair>,
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>,
  st: FleetState,
  lastHarvestMs: number,
): Promise<{ feeChanges: number; harvested: number; newHarvestMs: number }> {
  const now = Date.now()
  const solBalLam = await conn.getBalance(manager.publicKey, 'confirmed')
  const solBal = solBalLam / LAMPORTS_PER_SOL

  // 1. Always run read-only batched RPC fetch + Jupiter external prices (never skip monitoring!)
  const keys = watched.map((p) => new PublicKey(p.pool))
  const [wpAccs, prices] = await Promise.all([
    conn.getMultipleAccountsInfo(keys, 'confirmed'),
    fetchJupPrices(watched.flatMap((p) => [p.mintA, p.mintB])),
  ])

  const live: Array<{
    meta: ScannedPool
    wp: ReturnType<typeof parseWhirlpool>
    poolPx: number
    jupPx: number
    gapBps: number | null
    isDirectJupGap: boolean
    owedUsd: number
  }> = []

  // Also compute internal USD anchor for cross-pool triangular arbitrage (when Jupiter lacks a price for one leg)
  const internalUsd = new Map<string, { px: number; tvl: number }>()
  for (let i = 0; i < watched.length; i++) {
    const acc = wpAccs[i]
    if (!acc) continue
    const meta = watched[i]!
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity === 0n) continue
    const poolPx = sqrtPriceX64ToPrice(wp.sqrtPrice, meta.decA, meta.decB)
    const pA = prices[meta.mintA] || 0
    const pB = prices[meta.mintB] || 0
    if (pA > 0 && pB === 0 && poolPx > 0) {
      const impB = pA / poolPx
      const cur = internalUsd.get(meta.mintB)
      if (!cur || meta.tvlUsd > cur.tvl) internalUsd.set(meta.mintB, { px: impB, tvl: meta.tvlUsd })
    } else if (pB > 0 && pA === 0 && poolPx > 0) {
      const impA = pB * poolPx
      const cur = internalUsd.get(meta.mintA)
      if (!cur || meta.tvlUsd > cur.tvl) internalUsd.set(meta.mintA, { px: impA, tvl: meta.tvlUsd })
    }
  }

  for (let i = 0; i < watched.length; i++) {
    const acc = wpAccs[i]
    if (!acc) continue
    const meta = watched[i]!
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity === 0n) continue
    const poolPx = sqrtPriceX64ToPrice(wp.sqrtPrice, meta.decA, meta.decB)
    const isDirectJupGap = Boolean(prices[meta.mintA] && prices[meta.mintB])
    const pA = prices[meta.mintA] || internalUsd.get(meta.mintA)?.px || 0
    const pB = prices[meta.mintB] || internalUsd.get(meta.mintB)?.px || 0
    const jupPx = pA > 0 && pB > 0 ? pA / pB : 0
    const gapBps = jupPx > 0 && poolPx > 0 ? ((poolPx - jupPx) / jupPx) * 10_000 : null
    const owedUsd =
      (Number(wp.protocolFeeOwedA) / 10 ** meta.decA) * (prices[meta.mintA] || 0) +
      (Number(wp.protocolFeeOwedB) / 10 ** meta.decB) * (prices[meta.mintB] || 0)
    live.push({ meta, wp, poolPx, jupPx, gapBps, isDirectJupGap, owedUsd })
  }

  // 2. Compute optimal dynamic feeRate actions across all watched pools!
  const feeUpdates: Array<{ meta: ScannedPool; curFee: number; targetFee: number; reason: string }> = []
  for (const item of live) {
    const { meta, wp, gapBps, isDirectJupGap } = item
    const curFee = wp.feeRate
    const owedKey = `${wp.protocolFeeOwedA}:${wp.protocolFeeOwedB}`
    const tr: PoolTrack = st.pools[meta.pool] ?? {
      lastOwedKey: owedKey,
      lastActivityMs: now,
      lastFeeChangeMs: 0,
      pulseUntilMs: 0,
      baseFeeRate: meta.pool === BSDD_SOL_USDC_POOL ? BSDD_FLOOR_FEE : curFee,
      feeChanges: 0,
      harvests: 0,
    }
    if (tr.lastOwedKey !== owedKey) {
      log(
        `[fleet-fill] ARB FILL on ${meta.pool.slice(0, 8)} (${meta.mintA.slice(0, 6)}/${meta.mintB.slice(0, 6)}) ` +
          `fee=${(curFee / 100).toFixed(2)}bp owed=$${item.owedUsd.toFixed(4)} (${tr.lastOwedKey} → ${owedKey})`,
      )
      tr.lastOwedKey = owedKey
      tr.lastActivityMs = now
      tr.pulseUntilMs = 0 // fill arrived! exit wakeup pulse
    }
    st.pools[meta.pool] = tr

    // Minimum 90s cooldown per pool between fee flips (prevents bot cache thrashing & keeps gas tiny)
    if (now - tr.lastFeeChangeMs < 90_000) continue

    const idleMs = now - tr.lastActivityMs
    let desiredFee = curFee
    let reason = ''

    // Special smart rule for BSdd SOL/USDC ($587 TVL, live Jupiter routed!):
    // Keep 3bp dynamic floor (clears 4-10bp SOL/USDC arb ticks!), surf UP to 25bp on gaps >= 7bp,
    // and drop to 2bp if idle >= 4 min with a real >= 3bp gap!
    if (meta.pool === BSDD_SOL_USDC_POOL) {
      const absGap = Math.abs(gapBps ?? 0)
      if (absGap >= 7) {
        desiredFee = clampFee(absGap * 55, BSDD_FLOOR_FEE, 2500)
        reason = `SOL/USDC gap=${absGap.toFixed(1)}bp → capture 55%`
      } else if (idleMs >= 4 * 60_000 && absGap >= 3 && curFee > 200) {
        desiredFee = 200
        reason = `SOL/USDC idle ${(idleMs / 60_000).toFixed(0)}m (gap=${absGap.toFixed(1)}bp) → 2bp invite`
      } else if (curFee > BSDD_FLOOR_FEE && absGap < 7) {
        desiredFee = BSDD_FLOOR_FEE
        reason = `SOL/USDC tighten to 3bp floor (gap=${absGap.toFixed(1)}bp)`
      } else if (curFee < 200) {
        desiredFee = BSDD_FLOOR_FEE
        reason = `SOL/USDC lift to 3bp floor`
      }
    } else if (gapBps !== null && Number.isFinite(gapBps) && Math.abs(gapBps) < 50_000) {
      const absGap = Math.abs(gapBps)
      const curBp = curFee / 100
      const maxCap = isDirectJupGap ? 10_000 : 3000 // never fee-lock cross-pool/unpriced legs above 30bp!
      if (idleMs >= 3 * 60_000 && absGap >= 8 && curFee > 200) {
        // Adaptive decay hunting: real gap exists, yet ZERO arb fills for >= 3m!
        // Step fee down by 35% every 3m until Jupiter/Jito bots bite and reveal the clearing fee!
        desiredFee = clampFee(Math.min(curFee * 0.65, absGap * 50), 200, maxCap)
        reason = `HUNT clearing fee (gap=${absGap.toFixed(1)}bp, idle ${(idleMs / 60_000).toFixed(0)}m): ${curBp.toFixed(1)}bp → ${(desiredFee / 100).toFixed(1)}bp`
      } else if (absGap >= 12 && curBp >= absGap - 4) {
        // Pool is FEE-LOCKED (fee >= gap): drop fee to 50% of gap so Jupiter/Jito arbers immediately arb it!
        desiredFee = clampFee(absGap * 50, 200, maxCap)
        reason = `UNLOCK arb gap=${absGap.toFixed(0)}bp (was fee-locked at ${curBp.toFixed(1)}bp)`
      } else if (absGap >= 15 && curBp < absGap * 0.25 && idleMs < 3 * 60_000) {
        // Pool is freshly active & under-charging on a wide gap: lift fee to 50% of gap (capped)!
        desiredFee = clampFee(absGap * 50, 300, maxCap)
        reason = `CAPTURE wide gap=${absGap.toFixed(0)}bp (was ${curBp.toFixed(1)}bp)`
      } else if (curFee > maxCap) {
        desiredFee = maxCap
        reason = `cap fee to ${(maxCap / 100).toFixed(0)}bp to avoid fee-locking cross-pool arbs`
      } else if (absGap < 10 && curBp > 30 && meta.tvlUsd >= 20) {
        desiredFee = 3000
        reason = `normalize fee to 30bp (gap=${absGap.toFixed(1)}bp)`
      }
    } else if (meta.tvlUsd >= 20) {
      // Unpriced-by-Jup high-TVL pools (e.g. LADDERS/SOL, LAUNCHIT/SOL, HOOK/SOL, FLY/SOL):
      // Pulse fee down to 5bp for 2 min after 10 min idle to invite arb bots, then restore 30bp!
      if (tr.pulseUntilMs > 0 && now >= tr.pulseUntilMs) {
        desiredFee = Math.min(3000, Math.max(1000, tr.baseFeeRate))
        tr.pulseUntilMs = 0
        reason = `end 2m arb-invite pulse → restore ${(desiredFee / 100).toFixed(0)}bp`
      } else if (tr.pulseUntilMs === 0 && curFee > 1000 && idleMs >= 10 * 60_000) {
        tr.baseFeeRate = curFee
        tr.pulseUntilMs = now + 2 * 60_000
        desiredFee = 500
        reason = `10m idle ($${meta.tvlUsd.toFixed(0)} TVL) → 2m 5bp arb-invite pulse`
      }
    }

    // Only transmit if change is meaningful (>= 1bp or >= 20% relative)
    if (desiredFee !== curFee && (Math.abs(desiredFee - curFee) >= 100 || Math.abs(desiredFee - curFee) / Math.max(1, curFee) >= 0.20)) {
      feeUpdates.push({ meta, curFee, targetFee: desiredFee, reason })
    }
  }

  let feeChanges = 0
  if (feeUpdates.length > 0 && solBal >= MIN_SOL_FEE_GUARD) {
    const BATCH = 9
    for (let i = 0; i < feeUpdates.length; i += BATCH) {
      const chunk = feeUpdates.slice(i, i + BATCH)
      for (const u of chunk) {
        log(
          `[fleet-surf] ${u.meta.pool.slice(0, 8)} (${u.meta.mintA.slice(0, 6)}/${u.meta.mintB.slice(0, 6)}, $${u.meta.tvlUsd.toFixed(0)}): ` +
            `${(u.curFee / 100).toFixed(2)}bp → ${(u.targetFee / 100).toFixed(2)}bp | ${u.reason}`,
        )
      }
      const ixs = chunk.map((u) =>
        ixSetFeeRate({
          config: new PublicKey(u.meta.config),
          whirlpool: new PublicKey(u.meta.pool),
          feeAuthority: orcaAuth.publicKey,
          feeRate: u.targetFee,
        }),
      )
      try {
        await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
          cuLimit: 20_000 + chunk.length * 10_000,
          cuPriceMicroLamports: PRIO_FEE,
          dryRun: DRY_RUN,
          label: `fleet:setFee(${chunk.length} pools)`,
        })
        feeChanges += chunk.length
        if (!DRY_RUN) {
          for (const u of chunk) {
            const tr = st.pools[u.meta.pool]!
            tr.lastFeeChangeMs = now
            tr.feeChanges += 1
          }
          st.feeChangesTotal += chunk.length
        }
      } catch (e) {
        log(`[fleet-surf] tx error: ${(e as Error).message.slice(0, 160)}`)
      }
    }
  } else if (feeUpdates.length > 0) {
    log(`[fleet-surf] deferring ${feeUpdates.length} fee updates: native SOL ${solBal.toFixed(4)} < ${MIN_SOL_FEE_GUARD}`)
  }

  // 3. Auto-harvest SOL/USDC protocol fees (zero-waste: only pools where BOTH mints are SOL/USDC or >= $0.50!)
  let harvested = 0
  let newHarvestMs = lastHarvestMs
  if (now - lastHarvestMs >= HARVEST_TICK_MS) {
    newHarvestMs = now
    const blueChips = new Set([WSOL_MINT.toBase58(), USDC_MINT.toBase58()])
    const ready = live.filter(
      (x) =>
        x.meta.collectAuth &&
        x.owedUsd >= MIN_HARVEST_USD &&
        blueChips.has(x.meta.mintA) &&
        blueChips.has(x.meta.mintB),
    )
    if (ready.length > 0 && solBal >= MIN_SOL_GUARD + 0.005) {
      // Fetch mint owners (SPL vs T22)
      const mintKeys = Array.from(new Set(ready.flatMap((x) => [x.meta.mintA, x.meta.mintB]))).map((m) => new PublicKey(m))
      const mintAccs = await conn.getMultipleAccountsInfo(mintKeys, 'confirmed')
      const mintProg = new Map<string, PublicKey>()
      for (let i = 0; i < mintKeys.length; i++) {
        mintProg.set(mintKeys[i]!.toBase58(), mintAccs[i]?.owner.equals(TOKEN_2022_PROGRAM) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM)
      }
      for (const x of ready) {
        const mA = new PublicKey(x.meta.mintA)
        const mB = new PublicKey(x.meta.mintB)
        const pA = mintProg.get(x.meta.mintA) ?? TOKEN_PROGRAM
        const pB = mintProg.get(x.meta.mintB) ?? TOKEN_PROGRAM
        const ataA = deriveAta(manager.publicKey, mA, pA)
        const ataB = deriveAta(manager.publicKey, mB, pB)
        const ixs: TransactionInstruction[] = [
          createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataA, manager.publicKey, mA, pA),
          createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataB, manager.publicKey, mB, pB),
          ixCollectProtocolFeesV2({
            config: new PublicKey(x.meta.config),
            whirlpool: new PublicKey(x.meta.pool),
            collectProtocolFeesAuthority: orcaAuth.publicKey,
            tokenMintA: mA,
            tokenMintB: mB,
            tokenVaultA: new PublicKey(x.meta.vaultA),
            tokenVaultB: new PublicKey(x.meta.vaultB),
            tokenDestinationA: ataA,
            tokenDestinationB: ataB,
            tokenProgramA: pA,
            tokenProgramB: pB,
          }),
        ]
        // Close WSOL ATA back into native SOL immediately so zero rent is stranded!
        if (mA.equals(WSOL_MINT)) {
          ixs.push(createCloseAccountInstruction(ataA, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        } else if (mB.equals(WSOL_MINT)) {
          ixs.push(createCloseAccountInstruction(ataB, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        }
        try {
          log(`[fleet-harvest] claiming ~$${x.owedUsd.toFixed(4)} protocol fees from ${x.meta.pool.slice(0, 8)} (SOL/USDC) → 331`)
          await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
            cuLimit: 120_000,
            cuPriceMicroLamports: PRIO_FEE,
            dryRun: DRY_RUN,
            label: `fleet:harvest(${x.meta.pool.slice(0, 8)})`,
          })
          harvested += 1
          if (!DRY_RUN) {
            st.harvestsTotal += 1
            if (st.pools[x.meta.pool]) st.pools[x.meta.pool]!.harvests += 1
          }
        } catch (e) {
          log(`[fleet-harvest] err on ${x.meta.pool.slice(0, 8)}: ${(e as Error).message.slice(0, 160)}`)
        }
      }
    }
  }

  saveFleetState(st)
  const totalOwed = live.reduce((s, x) => s + x.owedUsd, 0)
  log(
    `[fleet-tick] watched=${live.length} sol=${solBal.toFixed(4)} owed=$${totalOwed.toFixed(4)} ` +
      `feeChanges=${feeChanges} (tot=${st.feeChangesTotal}) protoUp=${st.protoUpgradesTotal} harvests=${st.harvestsTotal}`,
  )
  return { feeChanges, harvested, newHarvestMs }
}

async function main() {
  if (!fs.existsSync(FLEET_SCAN_FILE)) {
    throw new Error(`Missing ${FLEET_SCAN_FILE} — run fleet scan first`)
  }
  const scan = JSON.parse(fs.readFileSync(FLEET_SCAN_FILE, 'utf8')) as { pools: ScannedPool[] }
  const dep = loadDeployment()
  const keeperPools = new Set<string>(
    [dep?.whirlpool, dep?.usdcWhirlpool, '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up', '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3'].filter(
      Boolean,
    ) as string[],
  )
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const conn = new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: true,
  })
  const st = loadFleetState()

  const watched = scan.pools.filter((p) => p.feeAuth && !keeperPools.has(p.pool) && p.tvlUsd >= 5)
  log(
    `=== 08_fleet_inducer v1.1 (${DRY_RUN ? 'DRY-RUN' : 'LIVE'}) | auth=${orcaAuth.publicKey.toBase58().slice(0, 8)}.. ` +
      `| payer=${manager.publicKey.toBase58().slice(0, 8)}.. | active=${scan.pools.length} | watched(>=$5)=${watched.length} ===`,
  )

  // Phase A: Upgrade ALL active pools with protocolFeeRate < 25% -> 25% max rake!
  await upgradeAllUnderMonetizedProtoRates(conn, scan.pools, keeperPools, manager, orcaAuth, st)

  // Phase B + C: 24/7 dynamic fee-surfing arb-gap inducer + SOL/USDC protocol fee harvester!
  let lastHarvestMs = 0
  while (true) {
    try {
      const r = await runFeeSurfTick(conn, watched, manager, orcaAuth, st, lastHarvestMs)
      lastHarvestMs = r.newHarvestMs
    } catch (e) {
      log(`[fleet-err] ${(e as Error).message.slice(0, 200)}`)
    }
    if (ONCE) break
    await sleep(TICK_MS)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
