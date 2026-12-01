#!/usr/bin/env bun
/**
 * 57_kingmake_auto_seeder.ts — Fail-Closed CLI Driver for Automatic DN Kingmaker Pool Seeding
 * + 0-Custody ManagedPair (60/40 Burn/Auto-LP) Flywheel Bootstrap (ZERO Static Launch Tables!).
 *
 * Defaults to DRY_RUN=1 (simulates every tx with sigVerify: true, mutates zero state files).
 * Pass `DRY_RUN=0 bun run src/57_kingmake_auto_seeder.ts --execute` to deploy live on mainnet.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/57_kingmake_auto_seeder.ts
 *   DRY_RUN=1 bun run src/57_kingmake_auto_seeder.ts --mint 8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq --bootstrap-managed-pairs
 *   DRY_RUN=0 bun run src/57_kingmake_auto_seeder.ts --execute --bootstrap-managed-pairs
 */

import { Connection, PublicKey } from '@solana/web3.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  PROJECT_ROOT,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { log } from './tx'
import { parseWhirlpool, sqrtPriceX64ToPrice } from './whirlpool'
import {
  DEFAULT_GLOBAL_CAP_USD,
  DEFAULT_PER_LAUNCH_BUDGET_USD,
  HARD_MIN_FLOOR_SOL,
  MAX_PER_LAUNCH_BUDGET_USD,
  MIN_PER_LAUNCH_BUDGET_USD,
  autoKingmakeNewLaunches,
  bootstrapMissingManagedPairs,
} from './lib/auto_kingmaker_seeder'

function loadDotEnv() {
  const envPath = path.join(PROJECT_ROOT, '.env')
  if (!fs.existsSync(envPath)) return
  for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const k = trimmed.slice(0, eq).trim()
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (!process.env[k]) process.env[k] = v
  }
}

export interface AutoSeederCliOpts {
  execute: boolean
  onlyMint?: string
  budgetUsd: number
  globalCapUsd: number
  floorSol: number
  bootstrapManagedPairs: boolean
}

/**
 * Strict fail-closed CLI parser (#916 Fix #1):
 * - Whitelists exact known flags only (rejects unknown flags & unexpected positional args).
 * - Requires BOTH `--execute` AND `DRY_RUN=0` for live execution (throws on `--execute` without `DRY_RUN=0`).
 * - Validates `--mint` via `new PublicKey(...)` and enforces `Number.isFinite` + strict bounds on all numbers.
 */
export function parseAutoSeederCli(
  argv: string[] = process.argv.slice(2),
  envDryRun: string | undefined = process.env.DRY_RUN,
): AutoSeederCliOpts {
  let hasExecute = false
  let hasDryRun = false
  let bootstrapManagedPairs = false
  let onlyMint: string | undefined
  let budgetUsd = DEFAULT_PER_LAUNCH_BUDGET_USD
  let globalCapUsd = DEFAULT_GLOBAL_CAP_USD
  let floorSol = HARD_MIN_FLOOR_SOL

  const parseStrictNum = (flag: string, raw: string | undefined): number => {
    if (!raw || raw.trim() === '' || raw.startsWith('--')) {
      throw new Error(`CLI BLOCK: missing numeric value for ${flag}`)
    }
    const n = Number(raw)
    if (!Number.isFinite(n)) {
      throw new Error(`CLI BLOCK: non-finite value for ${flag}: ${raw}`)
    }
    return n
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--execute') {
      hasExecute = true
    } else if (arg === '--dry-run' || arg === '--plan') {
      hasDryRun = true
    } else if (arg === '--bootstrap-managed-pairs') {
      bootstrapManagedPairs = true
    } else if (arg === '--mint') {
      const val = argv[++i]
      if (!val || val.startsWith('--')) throw new Error('CLI BLOCK: missing pubkey value for --mint')
      try {
        onlyMint = new PublicKey(val).toBase58()
      } catch {
        throw new Error(`CLI BLOCK: invalid Solana pubkey for --mint: ${val}`)
      }
    } else if (arg === '--budget-usd') {
      budgetUsd = parseStrictNum('--budget-usd', argv[++i])
    } else if (arg === '--global-cap-usd') {
      globalCapUsd = parseStrictNum('--global-cap-usd', argv[++i])
    } else if (arg === '--floor-sol') {
      floorSol = parseStrictNum('--floor-sol', argv[++i])
    } else {
      throw new Error(`CLI BLOCK: unrecognized flag or positional argument: ${arg}`)
    }
  }

  if (hasExecute && hasDryRun) {
    throw new Error('CLI BLOCK: cannot pass both --execute and --dry-run/--plan')
  }
  if (hasExecute && envDryRun !== '0') {
    throw new Error('CLI BLOCK: --execute requires explicit DRY_RUN=0 in environment!')
  }
  if (budgetUsd < MIN_PER_LAUNCH_BUDGET_USD || budgetUsd > MAX_PER_LAUNCH_BUDGET_USD) {
    throw new Error(
      `CLI BLOCK: --budget-usd=${budgetUsd} out of safe bounds [${MIN_PER_LAUNCH_BUDGET_USD}, ${MAX_PER_LAUNCH_BUDGET_USD}]`,
    )
  }
  if (globalCapUsd < 0 || globalCapUsd > 1000) {
    throw new Error(`CLI BLOCK: --global-cap-usd=${globalCapUsd} out of safe bounds [0, 1000]`)
  }
  if (floorSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(`CLI BLOCK: --floor-sol=${floorSol} violates hard minimum ${HARD_MIN_FLOOR_SOL} SOL`)
  }

  return {
    execute: hasExecute && envDryRun === '0',
    onlyMint,
    budgetUsd,
    globalCapUsd,
    floorSol,
    bootstrapManagedPairs,
  }
}

async function fetchLiveSolUsd(conn: Connection): Promise<number> {
  try {
    const acc = await conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed')
    if (acc && acc.data.length >= 245) {
      const wp = parseWhirlpool(Buffer.from(acc.data))
      const px = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
      if (px > 10 && px < 2000) return px
    }
  } catch {}
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const res = await fetch(
    `${quotePath}?inputMint=${WSOL_MINT.toBase58()}&outputMint=${USDC_MINT.toBase58()}&amount=1000000000&slippageBps=50`,
    { headers, signal: AbortSignal.timeout(10_000) },
  )
  const json = (await res.json()) as any
  return Number(json.outAmount ?? 0) / 1e6
}

async function main() {
  loadDotEnv()
  const cli = parseAutoSeederCli()
  const conn = new Connection(RPC_URL, { commitment: 'confirmed', disableRetryOnRateLimit: true })
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const solUsdPrice = await fetchLiveSolUsd(conn)

  log(
    `=== 57_kingmake_auto_seeder [${cli.execute ? 'LIVE EXECUTE' : 'DRY-RUN SIM'}] ` +
      `SOL=$${solUsdPrice.toFixed(2)} | budget=$${cli.budgetUsd}/launch | globalCap=$${cli.globalCapUsd} | floor=${cli.floorSol} SOL` +
      `${cli.onlyMint ? ` | mint=${cli.onlyMint}` : ' | mode=ALL_DISCOVERED'}` +
      `${cli.bootstrapManagedPairs ? ' | +bootstrapManagedPairs' : ''} ===`,
  )

  const summary = await autoKingmakeNewLaunches({
    conn,
    manager,
    orcaAuth,
    execute: cli.execute,
    solUsdPrice,
    onlyMint: cli.onlyMint,
    perLaunchBudgetUsd: cli.budgetUsd,
    globalCapUsd: cli.globalCapUsd,
    floorSol: cli.floorSol,
  })

  let managedPairSummary: Awaited<ReturnType<typeof bootstrapMissingManagedPairs>> | null = null
  if (cli.bootstrapManagedPairs) {
    managedPairSummary = await bootstrapMissingManagedPairs({
      conn,
      manager,
      orcaAuth,
      execute: cli.execute,
      solUsdPrice,
      onlyMint: cli.onlyMint,
      floorSol: cli.floorSol,
    })
  }

  if (cli.execute) {
    const jupChecks: Record<string, unknown> = {}
    const headers: Record<string, string> = { accept: 'application/json' }
    if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
    const base = JUPITER_URL.replace(/\/+$/, '')
    const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
    for (const r of summary.results) {
      if (r.status !== 'seeded') continue
      for (const [label, inM, outM, amt] of [
        [`SOL->${r.symbol}`, WSOL_MINT.toBase58(), r.mint, '10000000'],
        [`${r.symbol}->SOL`, r.mint, WSOL_MINT.toBase58(), '10000000'],
      ] as const) {
        try {
          const resp = await fetch(
            `${quotePath}?inputMint=${inM}&outputMint=${outM}&amount=${amt}&slippageBps=100`,
            { headers, signal: AbortSignal.timeout(8_000) },
          )
          const q = (await resp.json()) as any
          jupChecks[label] = {
            ok: BigInt(q.outAmount ?? '0') > 0n,
            outAmount: q.outAmount,
            routeLabels: (q.routePlan ?? []).map((s: any) => s.swapInfo?.label ?? 'unknown'),
          }
        } catch (e) {
          jupChecks[label] = { ok: false, note: e instanceof Error ? e.message : String(e) }
        }
      }
    }
    const receiptPath = path.join(STATE_DIR, 'auto_kingmaker_last_receipt.json')
    fs.writeFileSync(
      receiptPath,
      JSON.stringify({ ...summary, managedPairBootstrap: managedPairSummary, jupChecks }, null, 2) + '\n',
      'utf-8',
    )
    log(`[57 DONE LIVE] receipt=${receiptPath}`)
  }

  console.log(JSON.stringify({ ...summary, managedPairBootstrap: managedPairSummary }, null, 2))
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('FATAL [57_kingmake_auto_seeder]:', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
