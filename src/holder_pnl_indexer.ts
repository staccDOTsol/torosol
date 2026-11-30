import fs from 'node:fs'
import path from 'node:path'
import { PublicKey } from '@solana/web3.js'
import {
  DEPLOYMENT_FILE,
  PROJECT_ROOT,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
} from './config'

// ---------------------------------------------------------------------------
// Constants (Read-Only Mainnet Addresses — ZERO secrets / ZERO txs)
// ---------------------------------------------------------------------------

export const TORO_MINT = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'
export const STAKE_POOL = '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp'
export const RESERVE_STAKE = 'FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS'
export const OPERATOR_WALLET = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'
export const OPERATOR_ATA = 'DruV37zLUcsTdDmPzMWZSw2jXKBrogcTo9BYCc2TQgLj'
export const ORCA_AUTHORITY = '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2'

export const OPERATOR_OWNERS: readonly string[] = [OPERATOR_WALLET, ORCA_AUTHORITY]

/** Canonical 8 Kingmaker Orca Whirlpool pools + labels (also merged dynamically from state files) */
const CANONICAL_ORCA_VAULT_MAP: Record<string, { label: string; vaultToro: string }> = {
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up': {
    label: 'Orca SOL/toroSOL (30bp Flagship)',
    vaultToro: 'HMvbEAshRqbnjTRQnjNwo3Xf24zMUTNfRECnZGaHrQek',
  },
  '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3': {
    label: 'Orca USDC/toroSOL (30bp)',
    vaultToro: '8yugw2tdktAEz4Mxa69KX4fV6qJV1SdQXwzmjDKHoyis',
  },
  ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A: {
    label: 'Orca SOL/toroSOL (2bp Funnel)',
    vaultToro: 'ENHhNQQLdmWTZPtUqJxsXNEdK3FEXubj2ZK631eu9Qie',
  },
  '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi': {
    label: 'Orca SOL/toroSOL (600bp FOMO)',
    vaultToro: '78TGZ337247nLQ4HXFSuUgJBVuscsu78o6CqPWgqCq91',
  },
  '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1': {
    label: 'Orca JitoSOL/toroSOL (10bp)',
    vaultToro: 'J5gfDWaX2GWGwPtkRRPMSBWqxiMKvYJaupyeZDhe4aXY',
  },
  '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu': {
    label: 'Orca mSOL/toroSOL (75bp)',
    vaultToro: '74kvaipDagQyNDmvkHYGgigd1MsVK6jFhQ2QKkPH8nJ5',
  },
  Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM: {
    label: 'Orca USDT/toroSOL (4bp)',
    vaultToro: '3hZKEicBkNvgQfZSQUzy18ZaqQtCdwLVA8qX3opfmu8H',
  },
  G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u: {
    label: 'Orca INF/toroSOL (15bp)',
    vaultToro: 'Di1GmhMSNRwtG4iHigrcwVzh4cQyVXYhF3j6cks1UV4c',
  },
}

const DEFAULT_OUTPUT_JSON = path.join(STATE_DIR, 'holder_leaderboard.json')
const DEFAULT_SEED_TS = path.join(PROJECT_ROOT, 'web', 'functions', 'api', '_holderLedgerSeed.ts')
const DEFAULT_KEEPER_LOG = path.join(STATE_DIR, 'keeper.log')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')

const DUST_TORO = 1e-6
const DELTA_EPS = 1e-9
const MIN_APR_HOLD_DAYS = 0.25 // 6 hours minimum before annualizing APR/APY
const MAX_FINITE_APY_PCT = 999_999_999 // cap astronomical compound projections cleanly

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type HolderRole = 'human' | 'operator' | 'vault'
export type HolderStatus = 'holding' | 'partial' | 'exited'
export type AprStatus = 'ok' | 'early'

export interface NavCheckpoint {
  ts: number
  nav: number
  source: 'genesis' | 'onchain' | 'keeper_log' | 'live'
}

export interface CachedBalanceEvent {
  sig: string
  blockTime: number
  deltaToro: number
}

export interface AtaCacheEntry {
  ata: string
  owner: string
  lastSig: string | null
  okSigCount: number
  totalSigCount: number
  events: CachedBalanceEvent[]
  isClosedAta?: boolean
}

export interface HolderCostBasisRecord {
  owner: string
  ata: string
  role: HolderRole
  label?: string
  firstEntryTs: number
  lastActivityTs: number
  weightedEntryTs: number
  totalInToro: number
  totalOutToro: number
  costBasisSol: number
  avgEntryNavSol: number
  exitProceedsSol: number
  avgExitNavSol: number | null
  txCount: number
  inCount: number
  outCount: number
  snapshotToro: number
  currentToro: number
  currentValueSol: number
  status: HolderStatus
  realizedPnlSol: number
  unrealizedPnlSol: number
  totalPnlSol: number
  totalReturnPct: number
  holdDays: number
  simpleAprPct: number | null
  compoundApyPct: number | null
  aprStatus: AprStatus
  isClosedAta?: boolean
}

export interface AtomicArberRecord {
  owner: string
  ata: string
  okSigCount: number
  totalSigCount: number
  firstSeenTs: number | null
  lastSeenTs: number | null
}

export interface HolderLeaderboardOutput {
  schemaVersion: string
  generatedAt: string
  generatedAtUnixSec: number
  firstMintUnixSec: number
  firstMintIso: string
  firstMintSignature: string
  liveNavSol: number
  totalTvlSol: number
  poolTokenSupply: number
  navCurveCheckpoints: NavCheckpoint[]
  allOrcaVaultOwners: string[]
  orcaVaultLabels: Record<string, string>
  operatorOwners: string[]
  summary: {
    totalTrackedWallets: number
    humanActiveCount: number
    humanPartialCount: number
    humanExitedCount: number
    humanTotalCount: number
    vaultCount: number
    operatorCount: number
    atomicArberCount: number
    closedAtaCount: number
    humanCurrentToroSum: number
    humanCostBasisSolSum: number
    humanCurrentValueSolSum: number
    humanRealizedPnlSolSum: number
    humanUnrealizedPnlSolSum: number
    humanTotalPnlSolSum: number
  }
  holders: HolderCostBasisRecord[]
  vaults: HolderCostBasisRecord[]
  operators: HolderCostBasisRecord[]
  atomicArbers: AtomicArberRecord[]
  cache: {
    lastMintScanSig: string | null
    lastStakePoolScanSig: string | null
    discoveredClosedAtas: Record<string, { ata: string; owner: string }>
    ataCache: Record<string, AtaCacheEntry>
  }
}

export interface BuildHolderLeaderboardOptions {
  rpcUrl?: string
  backupRpcUrl?: string
  keeperLogPath?: string
  outputJsonPath?: string
  seedTsPath?: string
  writeFiles?: boolean
  forceFullRescan?: boolean
  quiet?: boolean
}

// ---------------------------------------------------------------------------
// Resilient Read-Only JSON-RPC Client (supports v0 & v1 Solana txs + batching)
// ---------------------------------------------------------------------------

interface RpcSignatureInfo {
  signature: string
  slot: number
  err: unknown | null
  blockTime?: number | null
}

class ReadOnlyRpcClient {
  private readonly endpoints: string[]

  constructor(primaryUrl?: string, backupUrl?: string) {
    const raw = [
      primaryUrl,
      process.env.HELIUS_RPC_URL,
      process.env.RPC_URL,
      backupUrl,
      process.env.BACKUP_RPC_URL,
    ].filter((u): u is string => Boolean(u && u.trim().length > 0))
    if (raw.length === 0) {
      throw new Error('No RPC URL configured (set HELIUS_RPC_URL or RPC_URL in torosol/.env)')
    }
    this.endpoints = Array.from(new Set(raw))
  }

  private async sleep(ms: number) {
    await new Promise((r) => setTimeout(r, ms))
  }

  async call<T = any>(method: string, params: unknown[] = []): Promise<T> {
    let lastErr: Error | null = null
    for (let epIdx = 0; epIdx < this.endpoints.length; epIdx++) {
      const url = this.endpoints[epIdx]!
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            signal: AbortSignal.timeout(20_000),
          })
          if (resp.status === 429 || resp.status >= 500) {
            await this.sleep(300 * 2 ** attempt)
            continue
          }
          if (!resp.ok) {
            throw new Error(`RPC HTTP ${resp.status}`)
          }
          const json = (await resp.json()) as { result?: T; error?: { code?: number; message?: string } }
          if (json.error) {
            const msg = json.error.message || `RPC error ${json.error.code}`
            if (json.error.code === 429 || msg.toLowerCase().includes('rate')) {
              await this.sleep(400 * 2 ** attempt)
              continue
            }
            throw new Error(msg)
          }
          return json.result as T
        } catch (err: any) {
          lastErr = err instanceof Error ? err : new Error(String(err))
          if (attempt < 3) await this.sleep(250 * 2 ** attempt)
        }
      }
    }
    throw lastErr ?? new Error(`RPC call failed for ${method}`)
  }

  async batch<T = any>(calls: Array<{ method: string; params: unknown[] }>): Promise<Array<T | null>> {
    if (calls.length === 0) return []
    const url = this.endpoints[0]!
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(calls.map((c, idx) => ({ jsonrpc: '2.0', id: idx, ...c }))),
          signal: AbortSignal.timeout(30_000),
        })
        if (resp.status === 429 || resp.status >= 500) {
          await this.sleep(400 * 2 ** attempt)
          continue
        }
        if (!resp.ok) {
          throw new Error(`RPC batch HTTP ${resp.status}`)
        }
        const json = (await resp.json()) as unknown
        if (!Array.isArray(json)) {
          await this.sleep(400 * 2 ** attempt)
          continue
        }
        const out = new Array<T | null>(calls.length).fill(null)
        let missingCount = 0
        for (const item of json as Array<{ id?: number; result?: T; error?: any }>) {
          if (typeof item?.id === 'number' && item.id >= 0 && item.id < calls.length) {
            if (item.error) missingCount++
            else out[item.id] = (item.result ?? null) as T | null
          }
        }
        // Retry individually any errored entries in the batch
        if (missingCount > 0 && missingCount < calls.length) {
          for (let i = 0; i < calls.length; i++) {
            const matched = (json as Array<{ id?: number; error?: any }>).find((x) => x?.id === i)
            if (matched?.error) {
              out[i] = await this.call<T>(calls[i]!.method, calls[i]!.params).catch(() => null)
            }
          }
        } else if (missingCount === calls.length && attempt < 3) {
          await this.sleep(400 * 2 ** attempt)
          continue
        }
        return out
      } catch {
        if (attempt < 3) await this.sleep(350 * 2 ** attempt)
      }
    }
    // Fallback to sequential/small-concurrency individual calls
    const fallbackOut: Array<T | null> = []
    for (const c of calls) {
      fallbackOut.push(await this.call<T>(c.method, c.params).catch(() => null))
    }
    return fallbackOut
  }

  async getAllSignatures(
    address: string,
    opts?: { until?: string; maxPages?: number },
  ): Promise<RpcSignatureInfo[]> {
    const out: RpcSignatureInfo[] = []
    let before: string | undefined
    const maxPages = opts?.maxPages ?? 40
    for (let page = 0; page < maxPages; page++) {
      const cfg: Record<string, unknown> = { limit: 1000, commitment: 'confirmed' }
      if (before) cfg.before = before
      if (opts?.until) cfg.until = opts.until
      const batch = await this.call<RpcSignatureInfo[]>('getSignaturesForAddress', [address, cfg])
      if (!batch || batch.length === 0) break
      out.push(...batch)
      before = batch[batch.length - 1]!.signature
      if (batch.length < 1000) break
    }
    return out
  }

  async getTransactionsBatched(signatures: string[], batchSize = 20, concurrency = 3): Promise<Map<string, any>> {
    const resultMap = new Map<string, any>()
    if (signatures.length === 0) return resultMap
    const chunks: string[][] = []
    for (let i = 0; i < signatures.length; i += batchSize) {
      chunks.push(signatures.slice(i, i + batchSize))
    }
    for (let i = 0; i < chunks.length; i += concurrency) {
      const slice = chunks.slice(i, i + concurrency)
      const batchResults = await Promise.all(
        slice.map((sigs) =>
          this.batch<any>(
            sigs.map((sig) => ({
              method: 'getTransaction',
              params: [
                sig,
                { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
              ],
            })),
          ).then((txs) => ({ sigs, txs })),
        ),
      )
      for (const { sigs, txs } of batchResults) {
        for (let k = 0; k < sigs.length; k++) {
          resultMap.set(sigs[k]!, txs[k] ?? null)
        }
      }
    }
    return resultMap
  }
}

// ---------------------------------------------------------------------------
// Helpers: Vault Registry, StakePool Parser, NAV Curve
// ---------------------------------------------------------------------------

function loadAllOrcaVaultRegistry(): {
  vaultOwners: string[]
  vaultLabels: Record<string, string>
  vaultToroAtas: Set<string>
} {
  const labelMap: Record<string, string> = {}
  const vaultAtas = new Set<string>()

  for (const [pool, info] of Object.entries(CANONICAL_ORCA_VAULT_MAP)) {
    labelMap[pool] = info.label
    vaultAtas.add(info.vaultToro)
  }

  // Merge deployment.json
  try {
    if (fs.existsSync(DEPLOYMENT_FILE)) {
      const dep = JSON.parse(fs.readFileSync(DEPLOYMENT_FILE, 'utf-8')) as Record<string, any>
      if (dep.whirlpool && !labelMap[dep.whirlpool]) {
        labelMap[dep.whirlpool] = 'Orca SOL/toroSOL (Flagship)'
      }
      if (dep.usdcWhirlpool && !labelMap[dep.usdcWhirlpool]) {
        labelMap[dep.usdcWhirlpool] = 'Orca USDC/toroSOL'
      }
      if (dep.tokenVaultB && dep.tokenMintB === TORO_MINT) vaultAtas.add(dep.tokenVaultB)
      if (dep.tokenVaultA && dep.tokenMintA === TORO_MINT) vaultAtas.add(dep.tokenVaultA)
    }
  } catch {
    // non-fatal
  }

  // Merge kingmaker_rigs.json (all deployed side rigs)
  try {
    if (fs.existsSync(KINGMAKER_RIGS_FILE)) {
      const kr = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as {
        flagshipProtectedPool?: string
        rigs?: Array<{
          whirlpool?: string
          pair?: string
          feeBps?: number
          tokenMintA?: string
          tokenMintB?: string
          tokenVaultA?: string
          tokenVaultB?: string
        }>
      }
      if (kr.flagshipProtectedPool && !labelMap[kr.flagshipProtectedPool]) {
        labelMap[kr.flagshipProtectedPool] = 'Orca SOL/toroSOL (Flagship)'
      }
      for (const rig of kr.rigs ?? []) {
        if (!rig.whirlpool) continue
        if (!labelMap[rig.whirlpool]) {
          const feeTag = rig.feeBps ? ` (${rig.feeBps}bp)` : ''
          labelMap[rig.whirlpool] = `Orca ${rig.pair ?? 'toroSOL'}${feeTag}`
        }
        if (rig.tokenMintA === TORO_MINT && rig.tokenVaultA) vaultAtas.add(rig.tokenVaultA)
        if (rig.tokenMintB === TORO_MINT && rig.tokenVaultB) vaultAtas.add(rig.tokenVaultB)
      }
    }
  } catch {
    // non-fatal
  }

  return {
    vaultOwners: Object.keys(labelMap),
    vaultLabels: labelMap,
    vaultToroAtas: vaultAtas,
  }
}

function parseLiveStakePoolAccount(b64: string): {
  totalLamports: bigint
  poolTokenSupply: bigint
  navSol: number
} {
  const buf = Buffer.from(b64, 'base64')
  if (buf.length < 274) {
    throw new Error(`StakePool account too short (${buf.length} bytes)`)
  }
  const totalLamports = buf.readBigUInt64LE(258)
  const poolTokenSupply = buf.readBigUInt64LE(266)
  const navSol = poolTokenSupply > 0n ? Number(totalLamports) / Number(poolTokenSupply) : 1.0
  return { totalLamports, poolTokenSupply, navSol }
}

/**
 * Parse keeper.log UTC timestamps and NAV readings into sorted raw checkpoints.
 */
function parseKeeperLogNavPoints(logPath: string): Array<{ ts: number; nav: number }> {
  if (!fs.existsSync(logPath)) return []
  const raw = fs.readFileSync(logPath, 'utf-8')
  const lines = raw.split('\n')
  const navRe = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\].*?\bnav=([0-9]+\.[0-9]+)/i
  const updRe = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\].*?NAV updated:\s*[0-9.]+\s*→\s*([0-9]+\.[0-9]+)/i

  const rawPoints: Array<{ ts: number; nav: number }> = []
  for (const line of lines) {
    const m = line.match(updRe) || line.match(navRe)
    if (!m) continue
    const ts = Math.floor(Date.parse(m[1]!.replace(' ', 'T') + 'Z') / 1000)
    const nav = Number(m[2])
    if (!Number.isFinite(ts) || !Number.isFinite(nav) || nav < 0.99 || nav > 50) continue
    rawPoints.push({ ts, nav })
  }
  rawPoints.sort((a, b) => a.ts - b.ts)

  // Deduplicate same-second timestamps keeping max NAV (since toroSOL NAV is monotonic non-decreasing)
  const deduped: Array<{ ts: number; nav: number }> = []
  for (const p of rawPoints) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.ts === p.ts) {
      if (p.nav > prev.nav) prev.nav = p.nav
    } else {
      deduped.push({ ts: p.ts, nav: p.nav })
    }
  }
  return deduped
}

/**
 * Extract an exact on-chain NAV observation from a StakePool DepositSol or WithdrawSol tx.
 */
function extractOnChainNavFromStakePoolTx(tx: any): number | null {
  if (!tx || tx.meta?.err) return null
  const logs: string[] = tx.meta?.logMessages ?? []
  const logStr = logs.join('\n')
  const keys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : k?.pubkey ?? '',
  )
  const resIdx = keys.indexOf(RESERVE_STAKE)
  if (resIdx < 0) return null
  const resDeltaSol =
    (Number(tx.meta.postBalances?.[resIdx] ?? 0) - Number(tx.meta.preBalances?.[resIdx] ?? 0)) / 1e9

  // Case 1: DepositSol -> find exact MintTo amount in innerInstructions (unaffected by downstream swap fees!)
  if (logStr.includes('Instruction: DepositSol') && resDeltaSol > 0.001) {
    let mintedAtoms = 0
    for (const inner of tx.meta?.innerInstructions ?? []) {
      for (const ix of inner.instructions ?? []) {
        const parsed = ix?.parsed
        if (
          (parsed?.type === 'mintTo' || parsed?.type === 'mintToChecked') &&
          parsed?.info?.mint === TORO_MINT
        ) {
          const amt = Number(parsed?.info?.amount ?? parsed?.info?.tokenAmount?.amount ?? 0)
          if (Number.isFinite(amt) && amt > 0) mintedAtoms += amt
        }
      }
    }
    if (mintedAtoms > 1_000) {
      const mintedToro = mintedAtoms / 1e9
      const nav = resDeltaSol / mintedToro
      if (nav >= 0.999 && nav <= 50) return nav
    }
  }

  // Case 2: WithdrawSol -> burned amount in innerInstructions (SPL StakePool transfers 0.50% fee to manager and burns the rest, so reserveSolOut / burnedToro === exact NAV!)
  if (
    (logStr.includes('Instruction: WithdrawSol') || logStr.includes('Instruction: WithdrawSolWithSlippage')) &&
    resDeltaSol < -0.001 &&
    !logStr.includes('WithdrawWithheldTokensFromAccounts')
  ) {
    let burnedAtoms = 0
    for (const inner of tx.meta?.innerInstructions ?? []) {
      for (const ix of inner.instructions ?? []) {
        const parsed = ix?.parsed
        if (
          (parsed?.type === 'burn' || parsed?.type === 'burnChecked') &&
          parsed?.info?.mint === TORO_MINT
        ) {
          const amt = Number(parsed?.info?.amount ?? parsed?.info?.tokenAmount?.amount ?? 0)
          if (Number.isFinite(amt) && amt > 0) burnedAtoms += amt
        }
      }
    }
    if (burnedAtoms > 1_000) {
      const burnedToro = burnedAtoms / 1e9
      const nav = Math.abs(resDeltaSol) / burnedToro
      if (nav >= 0.999 && nav <= 50) return nav
    }
  }

  return null
}

/**
 * Build a strictly monotonic, gap-filled NAV curve across the entire life of toroSOL.
 */
async function buildMonotonicNavCurve(args: {
  rpc: ReadOnlyRpcClient
  firstMintUnixSec: number
  liveNavSol: number
  nowUnixSec: number
  keeperLogPath: string
  stakePoolOkSigs: RpcSignatureInfo[]
}): Promise<{
  checkpoints: NavCheckpoint[]
  navAt: (ts: number) => number
}> {
  const { rpc, firstMintUnixSec, liveNavSol, nowUnixSec, keeperLogPath, stakePoolOkSigs } = args
  const rawKeeper = parseKeeperLogNavPoints(keeperLogPath)

  const allPoints: NavCheckpoint[] = [{ ts: firstMintUnixSec, nav: 1.0, source: 'genesis' }]

  // 1. Inspect launch window [firstMintUnixSec .. firstKeeperTs] on-chain so we capture the exact
  //    moment genesis fees were burned & cranked (1.0000 -> 1.019713 at 19:42:46Z!).
  const firstKeeperTs = rawKeeper[0]?.ts ?? nowUnixSec
  const launchSpSigs = stakePoolOkSigs
    .filter((s) => (s.blockTime ?? 0) >= firstMintUnixSec && (s.blockTime ?? 0) <= firstKeeperTs + 10)
    .reverse()

  if (launchSpSigs.length > 0) {
    const launchTxMap = await rpc.getTransactionsBatched(launchSpSigs.map((s) => s.signature), 20, 2)
    let runningNav = 1.0
    for (const s of launchSpSigs) {
      const tx = launchTxMap.get(s.signature)
      const bt = s.blockTime ?? firstMintUnixSec
      if (!tx || tx.meta?.err) continue
      const logs: string[] = tx.meta?.logMessages ?? []
      const logStr = logs.join('\n')
      const onchainNav = extractOnChainNavFromStakePoolTx(tx)
      if (onchainNav !== null && onchainNav >= runningNav - 0.0005 && onchainNav <= liveNavSol + 0.005) {
        runningNav = Math.max(runningNav, onchainNav)
        allPoints.push({ ts: bt, nav: runningNav, source: 'onchain' })
      } else if (
        logStr.includes('Instruction: UpdateStakePoolBalance') &&
        rawKeeper.length > 0 &&
        bt < firstKeeperTs
      ) {
        // Right before the first crank, NAV was still runningNav (1.0000); at the crank it stepped to firstKeeperNav!
        if (bt - 1 > firstMintUnixSec) {
          allPoints.push({ ts: bt - 1, nav: runningNav, source: 'onchain' })
        }
        runningNav = Math.max(runningNav, rawKeeper[0]!.nav)
        allPoints.push({ ts: bt, nav: runningNav, source: 'onchain' })
      }
    }
  }

  // 2. Detect any keeper.log gaps > 20 minutes where NAV changed > 0.0002, and backfill from StakePool txs!
  const gapSigsToFetch: Array<{ sig: string; bt: number; minNav: number; maxNav: number }> = []
  for (let i = 1; i < rawKeeper.length; i++) {
    const prev = rawKeeper[i - 1]!
    const curr = rawKeeper[i]!
    if (curr.ts - prev.ts > 1200 && curr.nav - prev.nav > 0.0002) {
      for (const s of stakePoolOkSigs) {
        const bt = s.blockTime ?? 0
        if (bt > prev.ts && bt < curr.ts) {
          gapSigsToFetch.push({ sig: s.signature, bt, minNav: prev.nav, maxNav: curr.nav })
        }
      }
    }
  }
  if (gapSigsToFetch.length > 0) {
    const gapTxMap = await rpc.getTransactionsBatched(gapSigsToFetch.map((g) => g.sig), 20, 2)
    for (const g of gapSigsToFetch) {
      const tx = gapTxMap.get(g.sig)
      const nav = extractOnChainNavFromStakePoolTx(tx)
      if (nav !== null && nav >= g.minNav - 0.0005 && nav <= g.maxNav + 0.0005) {
        allPoints.push({
          ts: g.bt,
          nav: Math.min(g.maxNav, Math.max(g.minNav, nav)),
          source: 'onchain',
        })
      }
    }
  }

  // 3. Add keeper.log points (downsampled cleanly: keep every point where nav moved >= 0.00001 or time gap >= 300s)
  let lastKeptTs = 0
  let lastKeptNav = 0
  for (let i = 0; i < rawKeeper.length; i++) {
    const p = rawKeeper[i]!
    const isBoundary = i === 0 || i === rawKeeper.length - 1
    const navMoved = Math.abs(p.nav - lastKeptNav) >= 0.00001
    const timeMoved = p.ts - lastKeptTs >= 300
    if (isBoundary || navMoved || timeMoved) {
      // Preserve step boundary right before a significant jump (prevents linear smearing across flat idle gaps!)
      if (i > 0 && navMoved && rawKeeper[i - 1]!.ts > lastKeptTs) {
        allPoints.push({ ts: rawKeeper[i - 1]!.ts, nav: rawKeeper[i - 1]!.nav, source: 'keeper_log' })
      }
      allPoints.push({ ts: p.ts, nav: p.nav, source: 'keeper_log' })
      lastKeptTs = p.ts
      lastKeptNav = p.nav
    }
  }

  // 4. Anchor right end at live on-chain StakePool NAV
  allPoints.push({ ts: nowUnixSec, nav: liveNavSol, source: 'live' })

  // 5. Sort, deduplicate timestamps, and enforce strict monotonic non-decreasing [1.0 .. liveNavSol]
  allPoints.sort((a, b) => a.ts - b.ts)
  const merged: NavCheckpoint[] = []
  for (const pt of allPoints) {
    const clampedNav = Math.min(liveNavSol, Math.max(1.0, pt.nav))
    const prev = merged[merged.length - 1]
    if (prev && prev.ts === pt.ts) {
      if (clampedNav > prev.nav) {
        prev.nav = clampedNav
        prev.source = pt.source
      }
    } else {
      merged.push({
        ts: pt.ts,
        nav: prev ? Math.max(prev.nav, clampedNav) : clampedNav,
        source: pt.source,
      })
    }
  }

  // Ensure exact anchor values
  if (merged.length > 0) {
    merged[0]!.nav = 1.0
    merged[merged.length - 1]!.nav = liveNavSol
  }

  // Compact checkpoints array for JSON storage (keep endpoints, onchain points, and >= 0.00005 NAV changes or >= 15m spacing)
  const checkpoints: NavCheckpoint[] = []
  for (let i = 0; i < merged.length; i++) {
    const pt = merged[i]!
    const prev = checkpoints[checkpoints.length - 1]
    if (
      i === 0 ||
      i === merged.length - 1 ||
      pt.source === 'onchain' ||
      !prev ||
      pt.nav - prev.nav >= 0.00005 ||
      pt.ts - prev.ts >= 900
    ) {
      checkpoints.push(pt)
    }
  }

  // Binary search linear interpolation on full `merged` curve for maximum precision!
  const navAt = (ts: number): number => {
    if (merged.length === 0) return liveNavSol
    if (ts <= merged[0]!.ts) return merged[0]!.nav
    const last = merged[merged.length - 1]!
    if (ts >= last.ts) return last.nav

    let lo = 0
    let hi = merged.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (merged[mid]!.ts <= ts) lo = mid
      else hi = mid
    }
    const a = merged[lo]!
    const b = merged[hi]!
    if (b.ts <= a.ts) return a.nav
    const ratio = (ts - a.ts) / (b.ts - a.ts)
    return a.nav + (b.nav - a.nav) * ratio
  }

  return { checkpoints, navAt }
}

// ---------------------------------------------------------------------------
// Token Delta Extraction from jsonParsed Transactions
// ---------------------------------------------------------------------------

function extractOwnerToroDelta(tx: any, owner: string, ata?: string): number {
  if (!tx || tx.meta?.err) return 0
  const keys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : k?.pubkey ?? '',
  )
  const ataIndex = ata ? keys.indexOf(ata) : -1

  const matches = (b: any): boolean => {
    if (b?.mint !== TORO_MINT) return false
    if (b?.owner === owner) return true
    if (ataIndex >= 0 && b?.accountIndex === ataIndex) return true
    return false
  }

  let preSum = 0
  let postSum = 0
  for (const b of tx.meta?.preTokenBalances ?? []) {
    if (matches(b)) {
      const amt = Number(b.uiTokenAmount?.amount ?? 0)
      if (Number.isFinite(amt)) preSum += amt
    }
  }
  for (const b of tx.meta?.postTokenBalances ?? []) {
    if (matches(b)) {
      const amt = Number(b.uiTokenAmount?.amount ?? 0)
      if (Number.isFinite(amt)) postSum += amt
    }
  }
  return (postSum - preSum) / 1e9
}

// ---------------------------------------------------------------------------
// Metric Calculation (Exact NAV-Basis PnL + Safe APR/APY)
// ---------------------------------------------------------------------------

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function computeAprAndApy(totalReturnPct: number, holdDays: number): {
  simpleAprPct: number | null
  compoundApyPct: number | null
  aprStatus: AprStatus
} {
  if (!Number.isFinite(holdDays) || holdDays < MIN_APR_HOLD_DAYS) {
    return { simpleAprPct: null, compoundApyPct: null, aprStatus: 'early' }
  }
  const simple = totalReturnPct * (365 / holdDays)
  const simpleAprPct = Number.isFinite(simple) ? round2(simple) : null

  const r = totalReturnPct / 100
  let compoundApyPct: number | null = null
  if (r <= -1) {
    compoundApyPct = -100
  } else {
    const exponent = 365 / holdDays
    // Prevent floating overflow on massive early compounded projections
    const logVal = Math.log1p(r) * exponent
    if (logVal > Math.log(1 + MAX_FINITE_APY_PCT / 100)) {
      compoundApyPct = MAX_FINITE_APY_PCT
    } else {
      const rawApy = (Math.exp(logVal) - 1) * 100
      compoundApyPct = Number.isFinite(rawApy) ? round2(rawApy) : MAX_FINITE_APY_PCT
    }
  }

  return { simpleAprPct, compoundApyPct, aprStatus: 'ok' }
}

function computeHolderRecord(args: {
  owner: string
  ata: string
  role: HolderRole
  label?: string
  events: CachedBalanceEvent[]
  currentToro: number
  liveNavSol: number
  nowUnixSec: number
  navAt: (ts: number) => number
  isClosedAta?: boolean
}): HolderCostBasisRecord | null {
  const { owner, ata, role, label, events, currentToro, liveNavSol, nowUnixSec, navAt, isClosedAta } = args

  // Sort chronologically
  const sorted = [...events].sort((a, b) => a.blockTime - b.blockTime)

  let firstEntryTs: number | null = null
  let lastActivityTs: number | null = null
  let totalInToro = 0
  let totalOutToro = 0
  let costBasisSol = 0
  let exitProceedsSol = 0
  let weightedTsNum = 0
  let inCount = 0
  let outCount = 0

  for (const ev of sorted) {
    if (Math.abs(ev.deltaToro) <= DELTA_EPS) continue
    const ts = ev.blockTime
    const nav = navAt(ts)
    if (ev.deltaToro > 0) {
      if (firstEntryTs === null) firstEntryTs = ts
      totalInToro += ev.deltaToro
      costBasisSol += ev.deltaToro * nav
      weightedTsNum += ev.deltaToro * ts
      inCount++
    } else {
      const absOut = Math.abs(ev.deltaToro)
      totalOutToro += absOut
      exitProceedsSol += absOut * nav
      outCount++
    }
    if (lastActivityTs === null || ts > lastActivityTs) {
      lastActivityTs = ts
    }
  }

  // Pure zero-delta flash-arber with 0 live balance -> caller tracks under atomicArbers
  if (totalInToro <= DELTA_EPS && currentToro <= DUST_TORO) {
    return null
  }

  // Fallback if an account holds balance but RPC missed genesis event (should not happen)
  if (totalInToro <= DELTA_EPS && currentToro > DUST_TORO) {
    totalInToro = currentToro
    costBasisSol = currentToro * liveNavSol
    firstEntryTs = nowUnixSec
    lastActivityTs = nowUnixSec
    weightedTsNum = currentToro * nowUnixSec
    inCount = 1
  }

  const avgEntryNavSol = totalInToro > 0 ? costBasisSol / totalInToro : liveNavSol
  const avgExitNavSol = totalOutToro > DELTA_EPS ? exitProceedsSol / totalOutToro : null
  const weightedEntryTs = totalInToro > 0 ? Math.round(weightedTsNum / totalInToro) : firstEntryTs ?? nowUnixSec
  const finalFirstEntryTs = firstEntryTs ?? weightedEntryTs
  const finalLastActivityTs = lastActivityTs ?? finalFirstEntryTs

  const isHolding = currentToro > DUST_TORO
  const status: HolderStatus = !isHolding
    ? 'exited'
    : totalOutToro > DUST_TORO
      ? 'partial'
      : 'holding'

  const realizedPnlSol =
    totalOutToro > DELTA_EPS && avgExitNavSol !== null
      ? totalOutToro * (avgExitNavSol - avgEntryNavSol)
      : 0
  const unrealizedPnlSol = currentToro * (liveNavSol - avgEntryNavSol)
  const totalPnlSol = realizedPnlSol + unrealizedPnlSol
  const totalReturnPct = costBasisSol > 0 ? (totalPnlSol / costBasisSol) * 100 : 0

  const holdSeconds = isHolding
    ? Math.max(nowUnixSec - weightedEntryTs, 60)
    : Math.max(finalLastActivityTs - weightedEntryTs, 60)
  const holdDays = holdSeconds / 86400

  const { simpleAprPct, compoundApyPct, aprStatus } = computeAprAndApy(totalReturnPct, holdDays)

  return {
    owner,
    ata,
    role,
    ...(label ? { label } : {}),
    firstEntryTs: finalFirstEntryTs,
    lastActivityTs: finalLastActivityTs,
    weightedEntryTs,
    totalInToro: round6(totalInToro),
    totalOutToro: round6(totalOutToro),
    costBasisSol: round6(costBasisSol),
    avgEntryNavSol: round6(avgEntryNavSol),
    exitProceedsSol: round6(exitProceedsSol),
    avgExitNavSol: avgExitNavSol !== null ? round6(avgExitNavSol) : null,
    txCount: inCount + outCount,
    inCount,
    outCount,
    snapshotToro: round6(currentToro),
    currentToro: round6(currentToro),
    currentValueSol: round6(currentToro * liveNavSol),
    status,
    realizedPnlSol: round6(realizedPnlSol),
    unrealizedPnlSol: round6(unrealizedPnlSol),
    totalPnlSol: round6(totalPnlSol),
    totalReturnPct: round4(totalReturnPct),
    holdDays: round4(holdDays),
    simpleAprPct,
    compoundApyPct,
    aprStatus,
    ...(isClosedAta ? { isClosedAta: true } : {}),
  }
}

// ---------------------------------------------------------------------------
// Seed TypeScript File Generator (Zero-Dep Cloudflare Workers Module)
// ---------------------------------------------------------------------------

function generateHolderLedgerSeedTs(data: HolderLeaderboardOutput): string {
  // Include all humans (active + partial + exited) + operator + all 8 vaults in compact lookup map
  const allEntries = [...data.holders, ...data.operators, ...data.vaults]
  const seedMap: Record<string, Omit<HolderCostBasisRecord, 'currentToro' | 'currentValueSol' | 'totalPnlSol'>> = {}

  for (const h of allEntries) {
    seedMap[h.owner] = {
      owner: h.owner,
      ata: h.ata,
      role: h.role,
      ...(h.label ? { label: h.label } : {}),
      firstEntryTs: h.firstEntryTs,
      lastActivityTs: h.lastActivityTs,
      weightedEntryTs: h.weightedEntryTs,
      totalInToro: h.totalInToro,
      totalOutToro: h.totalOutToro,
      costBasisSol: h.costBasisSol,
      avgEntryNavSol: h.avgEntryNavSol,
      exitProceedsSol: h.exitProceedsSol,
      avgExitNavSol: h.avgExitNavSol,
      txCount: h.txCount,
      inCount: h.inCount,
      outCount: h.outCount,
      snapshotToro: h.snapshotToro,
      status: h.status,
      realizedPnlSol: h.realizedPnlSol,
      unrealizedPnlSol: h.unrealizedPnlSol,
      totalReturnPct: h.totalReturnPct,
      holdDays: h.holdDays,
      simpleAprPct: h.simpleAprPct,
      compoundApyPct: h.compoundApyPct,
      aprStatus: h.aprStatus,
      ...(h.isClosedAta ? { isClosedAta: true } : {}),
    }
  }

  return `// AUTO-GENERATED by torosol/src/holder_pnl_indexer.ts (read-only mainnet indexer).
// Pure zero-dependency TypeScript seed for Cloudflare Workers (web/functions/api/state.ts).
// Do not hand-edit — regenerate via: bun run src/holder_pnl_indexer.ts

export type HolderRole = 'human' | 'operator' | 'vault'
export type HolderStatus = 'holding' | 'partial' | 'exited'
export type AprStatus = 'ok' | 'early'

export interface HolderCostBasisRecord {
  owner: string
  ata: string
  role: HolderRole
  label?: string
  firstEntryTs: number
  lastActivityTs: number
  weightedEntryTs: number
  totalInToro: number
  totalOutToro: number
  costBasisSol: number
  avgEntryNavSol: number
  exitProceedsSol: number
  avgExitNavSol: number | null
  txCount: number
  inCount: number
  outCount: number
  snapshotToro: number
  status: HolderStatus
  realizedPnlSol: number
  unrealizedPnlSol: number
  totalReturnPct: number
  holdDays: number
  simpleAprPct: number | null
  compoundApyPct: number | null
  aprStatus: AprStatus
  isClosedAta?: boolean
}

export const FIRST_MINT_UNIX_SEC = ${data.firstMintUnixSec}
export const FIRST_MINT_ISO = ${JSON.stringify(data.firstMintIso)}
export const HOLDER_LEDGER_GENERATED_AT = ${JSON.stringify(data.generatedAt)}
export const HOLDER_LEDGER_SNAPSHOT_NAV_SOL = ${round6(data.liveNavSol)}

export const ALL_ORCA_VAULT_OWNERS: string[] = ${JSON.stringify(data.allOrcaVaultOwners, null, 2)}

export const ORCA_VAULT_LABELS: Record<string, string> = ${JSON.stringify(data.orcaVaultLabels, null, 2)}

export const OPERATOR_OWNERS: string[] = ${JSON.stringify(data.operatorOwners, null, 2)}

export const HOLDER_LEDGER_SEED: Record<string, HolderCostBasisRecord> = ${JSON.stringify(seedMap, null, 2)}
`
}

// ---------------------------------------------------------------------------
// Main Exported Builder (Incremental Cache + Full On-Chain Reconstruction)
// ---------------------------------------------------------------------------

export async function buildHolderLeaderboard(
  opts: BuildHolderLeaderboardOptions = {},
): Promise<HolderLeaderboardOutput> {
  const tStart = Date.now()
  const log = (...args: unknown[]) => {
    if (!opts.quiet) console.log('[holder-pnl]', ...args)
  }

  const outputJsonPath = opts.outputJsonPath ?? DEFAULT_OUTPUT_JSON
  const seedTsPath = opts.seedTsPath ?? DEFAULT_SEED_TS
  const keeperLogPath = opts.keeperLogPath ?? DEFAULT_KEEPER_LOG
  const writeFiles = opts.writeFiles ?? true

  const rpc = new ReadOnlyRpcClient(opts.rpcUrl, opts.backupRpcUrl)
  const nowUnixSec = Math.floor(Date.now() / 1000)

  // Load existing incremental cache if available
  let prevData: HolderLeaderboardOutput | null = null
  if (!opts.forceFullRescan && fs.existsSync(outputJsonPath)) {
    try {
      prevData = JSON.parse(fs.readFileSync(outputJsonPath, 'utf-8')) as HolderLeaderboardOutput
    } catch {
      prevData = null
    }
  }
  const prevAtaCache: Record<string, AtaCacheEntry> = prevData?.cache?.ataCache ?? {}
  const prevClosedAtas: Record<string, { ata: string; owner: string }> =
    prevData?.cache?.discoveredClosedAtas ?? {}

  const vaultRegistry = loadAllOrcaVaultRegistry()
  const vaultOwnerSet = new Set(vaultRegistry.vaultOwners)
  const operatorOwnerSet = new Set(OPERATOR_OWNERS)

  // 1. Fetch live StakePool NAV + ALL open T22 accounts + incremental/full StakePool & Mint signatures
  log('Fetching live StakePool NAV, open Token-2022 accounts, and signature anchors...')
  const [spAccInfo, t22Accs, newSpSigs, newMintSigs, newOpSigs] = await Promise.all([
    rpc.call<{ value: { data: [string, string] } | null }>('getAccountInfo', [
      STAKE_POOL,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpc.call<Array<{ pubkey: string; account: { data: [string, string] } }>>('getProgramAccounts', [
      TOKEN_2022_PROGRAM.toBase58(),
      {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [{ memcmp: { offset: 0, bytes: TORO_MINT } }],
      },
    ]),
    rpc.getAllSignatures(STAKE_POOL, {
      until: prevData?.cache?.lastStakePoolScanSig ?? undefined,
    }),
    rpc.getAllSignatures(TORO_MINT, {
      until: prevData?.cache?.lastMintScanSig ?? undefined,
    }),
    rpc.getAllSignatures(OPERATOR_ATA, {
      until: prevData?.cache?.ataCache?.[OPERATOR_ATA]?.lastSig ?? undefined,
    }),
  ])

  if (!spAccInfo?.value?.data?.[0]) {
    throw new Error('Failed to fetch StakePool account from mainnet RPC')
  }
  const liveSp = parseLiveStakePoolAccount(spAccInfo.value.data[0])
  const liveNavSol = liveSp.navSol
  const totalTvlSol = Number(liveSp.totalLamports) / 1e9
  const poolTokenSupply = Number(liveSp.poolTokenSupply) / 1e9
  log(`Live StakePool NAV=${liveNavSol.toFixed(6)} SOL/toroSOL | TVL=${totalTvlSol.toFixed(4)} SOL | Supply=${poolTokenSupply.toFixed(4)}`)

  // Determine exact on-chain firstMintUnixSec (cached after first full scan!)
  let firstMintUnixSec = prevData?.firstMintUnixSec ?? 0
  let firstMintSignature = prevData?.firstMintSignature ?? ''
  const spOkSigs = newSpSigs.filter((s) => !s.err)
  const mintOkSigs = newMintSigs.filter((s) => !s.err)

  if (!firstMintUnixSec || !firstMintSignature) {
    // Oldest successful StakePool signature is the genesis Initialize + MintTo tx (2026-11-24T19:40:27Z)
    const oldestSp = spOkSigs[spOkSigs.length - 1]
    const oldestMint = mintOkSigs[mintOkSigs.length - 1]
    if (oldestSp?.blockTime) {
      firstMintUnixSec = oldestSp.blockTime
      firstMintSignature = oldestSp.signature
    } else if (oldestMint?.blockTime) {
      firstMintUnixSec = oldestMint.blockTime
      firstMintSignature = oldestMint.signature
    } else {
      firstMintUnixSec = Math.floor(Date.parse('2026-11-24T19:40:27Z') / 1000)
      firstMintSignature = 'unknown'
    }
  }
  const firstMintIso = new Date(firstMintUnixSec * 1000).toISOString()
  log(`First-Mint Unix=${firstMintUnixSec} (${firstMintIso}) sig=${firstMintSignature.slice(0, 14)}...`)

  // 2. Build strictly monotonic historical NAV curve (reuse cached checkpoints if incremental & no big new gaps)
  let navCurve: { checkpoints: NavCheckpoint[]; navAt: (ts: number) => number }
  if (prevData?.navCurveCheckpoints && prevData.navCurveCheckpoints.length > 10 && prevData.cache?.lastStakePoolScanSig) {
    // Re-build fast from keeper.log + cached onchain checkpoints + live NAV (zero extra RPC!)
    const cachedOnChain = prevData.navCurveCheckpoints.filter((c) => c.source === 'onchain')
    const rawKeeper = parseKeeperLogNavPoints(keeperLogPath)
    const merged: NavCheckpoint[] = [
      { ts: firstMintUnixSec, nav: 1.0, source: 'genesis' },
      ...cachedOnChain,
    ]
    let lastKeptTs = 0
    let lastKeptNav = 0
    for (let i = 0; i < rawKeeper.length; i++) {
      const p = rawKeeper[i]!
      const isBoundary = i === 0 || i === rawKeeper.length - 1
      const navMoved = Math.abs(p.nav - lastKeptNav) >= 0.00001
      const timeMoved = p.ts - lastKeptTs >= 300
      if (isBoundary || navMoved || timeMoved) {
        if (i > 0 && navMoved && rawKeeper[i - 1]!.ts > lastKeptTs) {
          merged.push({ ts: rawKeeper[i - 1]!.ts, nav: rawKeeper[i - 1]!.nav, source: 'keeper_log' })
        }
        merged.push({ ts: p.ts, nav: p.nav, source: 'keeper_log' })
        lastKeptTs = p.ts
        lastKeptNav = p.nav
      }
    }
    merged.push({ ts: nowUnixSec, nav: liveNavSol, source: 'live' })
    merged.sort((a, b) => a.ts - b.ts)
    const mono: NavCheckpoint[] = []
    for (const pt of merged) {
      const clamped = Math.min(liveNavSol, Math.max(1.0, pt.nav))
      const prev = mono[mono.length - 1]
      if (prev && prev.ts === pt.ts) {
        if (clamped > prev.nav) {
          prev.nav = clamped
          prev.source = pt.source
        }
      } else {
        mono.push({ ts: pt.ts, nav: prev ? Math.max(prev.nav, clamped) : clamped, source: pt.source })
      }
    }
    if (mono.length > 0) {
      mono[0]!.nav = 1.0
      mono[mono.length - 1]!.nav = liveNavSol
    }
    const checkpoints: NavCheckpoint[] = []
    for (let i = 0; i < mono.length; i++) {
      const pt = mono[i]!
      const prev = checkpoints[checkpoints.length - 1]
      if (
        i === 0 ||
        i === mono.length - 1 ||
        pt.source === 'onchain' ||
        !prev ||
        pt.nav - prev.nav >= 0.00005 ||
        pt.ts - prev.ts >= 900
      ) {
        checkpoints.push(pt)
      }
    }
    const navAt = (ts: number): number => {
      if (mono.length === 0) return liveNavSol
      if (ts <= mono[0]!.ts) return mono[0]!.nav
      const last = mono[mono.length - 1]!
      if (ts >= last.ts) return last.nav
      let lo = 0
      let hi = mono.length - 1
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1
        if (mono[mid]!.ts <= ts) lo = mid
        else hi = mid
      }
      const a = mono[lo]!
      const b = mono[hi]!
      if (b.ts <= a.ts) return a.nav
      return a.nav + ((b.nav - a.nav) * (ts - a.ts)) / (b.ts - a.ts)
    }
    navCurve = { checkpoints, navAt }
  } else {
    navCurve = await buildMonotonicNavCurve({
      rpc,
      firstMintUnixSec,
      liveNavSol,
      nowUnixSec,
      keeperLogPath,
      stakePoolOkSigs: spOkSigs,
    })
  }
  log(`NAV curve ready: ${navCurve.checkpoints.length} checkpoints (${navCurve.checkpoints[0]?.nav.toFixed(6)} -> ${navCurve.checkpoints[navCurve.checkpoints.length - 1]?.nav.toFixed(6)})`)

  // 3. Parse all currently open Token-2022 accounts
  const openAtasByPubkey = new Map<string, { ata: string; owner: string; amount: number }>()
  const openOwnerToAtas = new Map<string, Array<{ ata: string; amount: number }>>()
  for (const item of t22Accs ?? []) {
    const buf = Buffer.from(item.account.data[0], 'base64')
    if (buf.length < 72) continue
    const owner = new PublicKey(buf.subarray(32, 64)).toBase58()
    const amount = Number(buf.readBigUInt64LE(64)) / 1e9
    openAtasByPubkey.set(item.pubkey, { ata: item.pubkey, owner, amount })
    const arr = openOwnerToAtas.get(owner) ?? []
    arr.push({ ata: item.pubkey, amount })
    openOwnerToAtas.set(owner, arr)
  }

  // 4. Discover closed historical ATAs via new Mint/StakePool non-operator txs + merge with cached closed ATAs
  const discoveredClosedAtas: Record<string, { ata: string; owner: string }> = { ...prevClosedAtas }
  // Also preserve any previously cached ATA that disappeared from open accounts (just closed!)
  for (const [ata, entry] of Object.entries(prevAtaCache)) {
    if (!openAtasByPubkey.has(ata) && !vaultOwnerSet.has(entry.owner) && !operatorOwnerSet.has(entry.owner)) {
      discoveredClosedAtas[ata] = { ata, owner: entry.owner }
    }
  }
  // Scan new non-operator Mint + StakePool ok signatures to discover any newly created & closed ATAs
  const newOpSigSet = new Set(newOpSigs.map((s) => s.signature))
  const nonOpScanSigs = Array.from(
    new Set([
      ...mintOkSigs.filter((s) => !newOpSigSet.has(s.signature)).map((s) => s.signature),
      ...spOkSigs.filter((s) => !newOpSigSet.has(s.signature)).map((s) => s.signature),
    ]),
  )
  if (nonOpScanSigs.length > 0) {
    log(`Scanning ${nonOpScanSigs.length} non-operator Mint/StakePool txs for closed historical ATAs...`)
    const txMap = await rpc.getTransactionsBatched(nonOpScanSigs, 25, 3)
    for (const tx of txMap.values()) {
      if (!tx || tx.meta?.err) continue
      const keys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
        typeof k === 'string' ? k : k?.pubkey ?? '',
      )
      for (const b of [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])]) {
        if (b?.mint !== TORO_MINT || !b?.owner) continue
        const ata = keys[b.accountIndex] ?? ''
        if (!ata) continue
        if (!openAtasByPubkey.has(ata) && !vaultOwnerSet.has(b.owner) && !operatorOwnerSet.has(b.owner)) {
          discoveredClosedAtas[ata] = { ata, owner: b.owner }
        }
      }
    }
  }
  // Remove any ATA from discoveredClosedAtas if it was re-opened!
  for (const ata of Object.keys(discoveredClosedAtas)) {
    if (openAtasByPubkey.has(ata)) {
      delete discoveredClosedAtas[ata]
    }
  }
  log(`Open T22 accounts: ${openAtasByPubkey.size} | Discovered closed ATAs: ${Object.keys(discoveredClosedAtas).length}`)

  // 5. Build target list of all human ATAs (open + closed) to incrementally index
  const humanAtasToIndex: Array<{ ata: string; owner: string; isClosedAta: boolean }> = []
  for (const acc of openAtasByPubkey.values()) {
    if (vaultOwnerSet.has(acc.owner) || operatorOwnerSet.has(acc.owner)) continue
    humanAtasToIndex.push({ ata: acc.ata, owner: acc.owner, isClosedAta: false })
  }
  for (const closed of Object.values(discoveredClosedAtas)) {
    if (vaultOwnerSet.has(closed.owner) || operatorOwnerSet.has(closed.owner)) continue
    humanAtasToIndex.push({ ata: closed.ata, owner: closed.owner, isClosedAta: true })
  }

  // Fetch new signatures for each human ATA (concurrently in groups of 8)
  const nextAtaCache: Record<string, AtaCacheEntry> = { ...prevAtaCache }
  const pendingTxFetches: Array<{ ata: string; owner: string; sigs: RpcSignatureInfo[] }> = []
  let totalNewOkSigs = 0

  for (let i = 0; i < humanAtasToIndex.length; i += 8) {
    const chunk = humanAtasToIndex.slice(i, i + 8)
    const results = await Promise.all(
      chunk.map(async (target) => {
        const cached = prevAtaCache[target.ata]
        const newSigs = await rpc.getAllSignatures(target.ata, {
          until: cached?.lastSig ?? undefined,
          maxPages: 15,
        })
        return { target, cached, newSigs }
      }),
    )

    for (const { target, cached, newSigs } of results) {
      const okNew = newSigs.filter((s) => !s.err)
      const newestSig = newSigs[0]?.signature ?? cached?.lastSig ?? null
      if (!cached) {
        nextAtaCache[target.ata] = {
          ata: target.ata,
          owner: target.owner,
          lastSig: newestSig,
          okSigCount: okNew.length,
          totalSigCount: newSigs.length,
          events: [],
          isClosedAta: target.isClosedAta,
        }
      } else {
        nextAtaCache[target.ata] = {
          ...cached,
          lastSig: newestSig,
          okSigCount: cached.okSigCount + okNew.length,
          totalSigCount: cached.totalSigCount + newSigs.length,
          events: [...cached.events],
          isClosedAta: target.isClosedAta,
        }
      }
      if (okNew.length > 0) {
        totalNewOkSigs += okNew.length
        pendingTxFetches.push({ ata: target.ata, owner: target.owner, sigs: okNew })
      }
    }
  }

  log(`Human/arber ATAs indexed: ${humanAtasToIndex.length} | New ok signatures to fetch: ${totalNewOkSigs}`)

  // Batch-fetch ALL unique new successful transactions across all human/arber ATAs
  const uniqueNewSigs = Array.from(
    new Set(pendingTxFetches.flatMap((p) => p.sigs.map((s) => s.signature))),
  )
  if (uniqueNewSigs.length > 0) {
    const txMap = await rpc.getTransactionsBatched(uniqueNewSigs, 25, 4)
    for (const pending of pendingTxFetches) {
      const entry = nextAtaCache[pending.ata]!
      const existingSigSet = new Set(entry.events.map((e) => e.sig))
      for (const s of pending.sigs) {
        if (existingSigSet.has(s.signature)) continue
        const tx = txMap.get(s.signature)
        if (!tx || tx.meta?.err) continue
        const delta = extractOwnerToroDelta(tx, pending.owner, pending.ata)
        if (Math.abs(delta) > DELTA_EPS) {
          const bt = Number(tx.blockTime ?? s.blockTime ?? nowUnixSec)
          entry.events.push({
            sig: s.signature,
            blockTime: bt,
            deltaToro: round6(delta),
          })
          existingSigSet.add(s.signature)
        }
      }
      entry.events.sort((a, b) => a.blockTime - b.blockTime)
    }
  }

  // Update operator ATA cache metadata (skipping 12k keeper fee-harvest/burn churn txs!)
  const prevOpEntry = prevAtaCache[OPERATOR_ATA]
  const opNewOk = newOpSigs.filter((s) => !s.err)
  const opNewestSig = newOpSigs[0]?.signature ?? prevOpEntry?.lastSig ?? null
  const opLastTs = Number(opNewOk[0]?.blockTime ?? nowUnixSec)
  nextAtaCache[OPERATOR_ATA] = {
    ata: OPERATOR_ATA,
    owner: OPERATOR_WALLET,
    lastSig: opNewestSig,
    okSigCount: (prevOpEntry?.okSigCount ?? 0) + opNewOk.length,
    totalSigCount: (prevOpEntry?.totalSigCount ?? 0) + newOpSigs.length,
    events: [],
    isClosedAta: false,
  }

  // 6. Aggregate by owner wallet (supports multi-ATA owners cleanly)
  const ownerToAtas = new Map<string, AtaCacheEntry[]>()
  for (const target of humanAtasToIndex) {
    const entry = nextAtaCache[target.ata]
    if (!entry) continue
    const list = ownerToAtas.get(target.owner) ?? []
    list.push(entry)
    ownerToAtas.set(target.owner, list)
  }

  const humanHolders: HolderCostBasisRecord[] = []
  const atomicArbers: AtomicArberRecord[] = []

  for (const [owner, entries] of ownerToAtas) {
    // Deduplicate events by sig across ATAs of the same owner
    const evBySig = new Map<string, CachedBalanceEvent>()
    let primaryAta = entries[0]!.ata
    let liveBalanceSum = 0
    let allClosed = true
    let okSigTotal = 0
    let totalSigTotal = 0

    for (const e of entries) {
      okSigTotal += e.okSigCount
      totalSigTotal += e.totalSigCount
      const openInfo = openAtasByPubkey.get(e.ata)
      if (openInfo) {
        allClosed = false
        liveBalanceSum += openInfo.amount
        if (openInfo.amount > 0) primaryAta = e.ata
      }
      for (const ev of e.events) {
        const prev = evBySig.get(ev.sig)
        if (prev) {
          prev.deltaToro = round6(prev.deltaToro + ev.deltaToro)
        } else {
          evBySig.set(ev.sig, { ...ev })
        }
      }
    }

    const combinedEvents = Array.from(evBySig.values())
    const rec = computeHolderRecord({
      owner,
      ata: primaryAta,
      role: 'human',
      events: combinedEvents,
      currentToro: liveBalanceSum,
      liveNavSol,
      nowUnixSec,
      navAt: navCurve.navAt,
      isClosedAta: allClosed,
    })

    if (rec) {
      humanHolders.push(rec)
    } else {
      atomicArbers.push({
        owner,
        ata: primaryAta,
        okSigCount: okSigTotal,
        totalSigCount: totalSigTotal,
        firstSeenTs: null,
        lastSeenTs: null,
      })
    }
  }

  // Sort humans: active/partial by currentToro desc, then exited by totalInToro desc
  humanHolders.sort((a, b) => {
    const aActive = a.currentToro > DUST_TORO ? 1 : 0
    const bActive = b.currentToro > DUST_TORO ? 1 : 0
    if (aActive !== bActive) return bActive - aActive
    if (aActive === 1) return b.currentToro - a.currentToro
    return b.totalInToro - a.totalInToro
  })
  atomicArbers.sort((a, b) => b.okSigCount - a.okSigCount)

  // 7. Build operator records (331 genesis operator + 12N if holding)
  const operators: HolderCostBasisRecord[] = []
  const opOpenAtas = openOwnerToAtas.get(OPERATOR_WALLET) ?? []
  const opBalance = opOpenAtas.reduce((s, a) => s + a.amount, 0)
  const opHoldDays = Math.max(nowUnixSec - firstMintUnixSec, 60) / 86400
  const opReturnPct = (liveNavSol - 1.0) * 100
  const opApr = computeAprAndApy(opReturnPct, opHoldDays)
  operators.push({
    owner: OPERATOR_WALLET,
    ata: opOpenAtas[0]?.ata ?? OPERATOR_ATA,
    role: 'operator',
    label: 'Operator / Keeper (331)',
    firstEntryTs: firstMintUnixSec,
    lastActivityTs: opLastTs,
    weightedEntryTs: firstMintUnixSec,
    totalInToro: round6(opBalance),
    totalOutToro: 0,
    costBasisSol: round6(opBalance * 1.0),
    avgEntryNavSol: 1.0,
    exitProceedsSol: 0,
    avgExitNavSol: null,
    txCount: nextAtaCache[OPERATOR_ATA]!.okSigCount,
    inCount: 1,
    outCount: 0,
    snapshotToro: round6(opBalance),
    currentToro: round6(opBalance),
    currentValueSol: round6(opBalance * liveNavSol),
    status: opBalance > DUST_TORO ? 'holding' : 'exited',
    realizedPnlSol: 0,
    unrealizedPnlSol: round6(opBalance * (liveNavSol - 1.0)),
    totalPnlSol: round6(opBalance * (liveNavSol - 1.0)),
    totalReturnPct: round4(opReturnPct),
    holdDays: round4(opHoldDays),
    simpleAprPct: opApr.simpleAprPct,
    compoundApyPct: opApr.compoundApyPct,
    aprStatus: opApr.aprStatus,
  })

  // 8. Build ALL 8 Orca Whirlpool vault records (skipping vault swap churn; balance & role only)
  const vaults: HolderCostBasisRecord[] = []
  for (const poolOwner of vaultRegistry.vaultOwners) {
    const openList = openOwnerToAtas.get(poolOwner) ?? []
    const bal = openList.reduce((s, a) => s + a.amount, 0)
    const vaultAta =
      openList[0]?.ata ?? CANONICAL_ORCA_VAULT_MAP[poolOwner]?.vaultToro ?? ''
    const label = vaultRegistry.vaultLabels[poolOwner] ?? 'Orca Whirlpool Vault'
    vaults.push({
      owner: poolOwner,
      ata: vaultAta,
      role: 'vault',
      label,
      firstEntryTs: firstMintUnixSec,
      lastActivityTs: nowUnixSec,
      weightedEntryTs: firstMintUnixSec,
      totalInToro: round6(bal),
      totalOutToro: 0,
      costBasisSol: round6(bal * liveNavSol),
      avgEntryNavSol: round6(liveNavSol),
      exitProceedsSol: 0,
      avgExitNavSol: null,
      txCount: 0,
      inCount: 0,
      outCount: 0,
      snapshotToro: round6(bal),
      currentToro: round6(bal),
      currentValueSol: round6(bal * liveNavSol),
      status: bal > DUST_TORO ? 'holding' : 'exited',
      realizedPnlSol: 0,
      unrealizedPnlSol: 0,
      totalPnlSol: 0,
      totalReturnPct: 0,
      holdDays: 0,
      simpleAprPct: null,
      compoundApyPct: null,
      aprStatus: 'early',
    })
  }
  vaults.sort((a, b) => b.currentToro - a.currentToro)

  // 9. Assemble output & summary
  const humanActiveCount = humanHolders.filter((h) => h.status === 'holding').length
  const humanPartialCount = humanHolders.filter((h) => h.status === 'partial').length
  const humanExitedCount = humanHolders.filter((h) => h.status === 'exited').length

  const output: HolderLeaderboardOutput = {
    schemaVersion: '1.0.0',
    generatedAt: new Date(nowUnixSec * 1000).toISOString(),
    generatedAtUnixSec: nowUnixSec,
    firstMintUnixSec,
    firstMintIso,
    firstMintSignature,
    liveNavSol: round6(liveNavSol),
    totalTvlSol: round6(totalTvlSol),
    poolTokenSupply: round6(poolTokenSupply),
    navCurveCheckpoints: navCurve.checkpoints,
    allOrcaVaultOwners: vaultRegistry.vaultOwners,
    orcaVaultLabels: vaultRegistry.vaultLabels,
    operatorOwners: [...OPERATOR_OWNERS],
    summary: {
      totalTrackedWallets: humanHolders.length + vaults.length + operators.length,
      humanActiveCount,
      humanPartialCount,
      humanExitedCount,
      humanTotalCount: humanHolders.length,
      vaultCount: vaults.length,
      operatorCount: operators.length,
      atomicArberCount: atomicArbers.length,
      closedAtaCount: Object.keys(discoveredClosedAtas).length,
      humanCurrentToroSum: round6(humanHolders.reduce((s, h) => s + h.currentToro, 0)),
      humanCostBasisSolSum: round6(humanHolders.reduce((s, h) => s + h.costBasisSol, 0)),
      humanCurrentValueSolSum: round6(humanHolders.reduce((s, h) => s + h.currentValueSol, 0)),
      humanRealizedPnlSolSum: round6(humanHolders.reduce((s, h) => s + h.realizedPnlSol, 0)),
      humanUnrealizedPnlSolSum: round6(humanHolders.reduce((s, h) => s + h.unrealizedPnlSol, 0)),
      humanTotalPnlSolSum: round6(humanHolders.reduce((s, h) => s + h.totalPnlSol, 0)),
    },
    holders: humanHolders,
    vaults,
    operators,
    atomicArbers,
    cache: {
      lastMintScanSig: newMintSigs[0]?.signature ?? prevData?.cache?.lastMintScanSig ?? null,
      lastStakePoolScanSig: newSpSigs[0]?.signature ?? prevData?.cache?.lastStakePoolScanSig ?? null,
      discoveredClosedAtas,
      ataCache: nextAtaCache,
    },
  }

  if (writeFiles) {
    fs.mkdirSync(path.dirname(outputJsonPath), { recursive: true })
    fs.writeFileSync(outputJsonPath, JSON.stringify(output, null, 2))

    fs.mkdirSync(path.dirname(seedTsPath), { recursive: true })
    fs.writeFileSync(seedTsPath, generateHolderLedgerSeedTs(output))
    log(`Wrote ${path.basename(outputJsonPath)} and ${path.basename(seedTsPath)} in ${((Date.now() - tStart) / 1000).toFixed(2)}s`)
  }

  return output
}

// ---------------------------------------------------------------------------
// CLI Entrypoint (`bun run src/holder_pnl_indexer.ts [--full]`)
// ---------------------------------------------------------------------------

if (import.meta.main) {
  const forceFullRescan = process.argv.includes('--full')
  const result = await buildHolderLeaderboard({ forceFullRescan })

  console.log('\n=== toroSOL ON-CHAIN HOLDER PnL LEADERBOARD ===')
  console.log(
    `First Mint: ${result.firstMintIso} (unix=${result.firstMintUnixSec}) | Live NAV: ${result.liveNavSol.toFixed(6)} SOL/toroSOL (+${((result.liveNavSol - 1) * 100).toFixed(2)}%)`,
  )
  console.log(
    `Humans: ${result.summary.humanTotalCount} (${result.summary.humanActiveCount} holding, ${result.summary.humanPartialCount} partial, ${result.summary.humanExitedCount} exited) | Vaults: ${result.summary.vaultCount} | Operators: ${result.summary.operatorCount} | Atomic Arbers (0-delta): ${result.summary.atomicArberCount}`,
  )
  console.log(
    `Human Totals: ${result.summary.humanCurrentToroSum.toFixed(4)} toroSOL (${result.summary.humanCurrentValueSolSum.toFixed(4)} SOL live) | Realized PnL: ${result.summary.humanRealizedPnlSolSum >= 0 ? '+' : ''}${result.summary.humanRealizedPnlSolSum.toFixed(4)} SOL | Unrealized PnL: ${result.summary.humanUnrealizedPnlSolSum >= 0 ? '+' : ''}${result.summary.humanUnrealizedPnlSolSum.toFixed(4)} SOL`,
  )

  console.log('\nTop 15 Human Holders (Active + Partial):')
  for (const [i, h] of result.holders.slice(0, 15).entries()) {
    const aprStr = h.aprStatus === 'ok' && h.simpleAprPct !== null ? `${h.simpleAprPct.toFixed(1)}% APR` : 'early(<6h)'
    const exitStr = h.avgExitNavSol !== null ? h.avgExitNavSol.toFixed(4) : '  -   '
    console.log(
      `  #${String(i + 1).padStart(2)} ${h.owner.slice(0, 8)}..${h.owner.slice(-4)} [${h.status.padEnd(7)}] bal=${h.currentToro.toFixed(4).padStart(7)} (${h.currentValueSol.toFixed(4).padStart(7)} SOL) | avgIn=${h.avgEntryNavSol.toFixed(4)} avgOut=${exitStr} | pnl=${(h.totalPnlSol >= 0 ? '+' : '') + h.totalPnlSol.toFixed(4)} SOL (${(h.totalReturnPct >= 0 ? '+' : '') + h.totalReturnPct.toFixed(2)}%) | ${h.holdDays.toFixed(2)}d | ${aprStr} | txs=${h.txCount}`,
    )
  }

  const exited = result.holders.filter((h) => h.status === 'exited')
  console.log(`\nTop 10 Exited Human Traders (of ${exited.length} exited):`)
  for (const [i, h] of exited.slice(0, 10).entries()) {
    const exitStr = h.avgExitNavSol !== null ? h.avgExitNavSol.toFixed(4) : '  -   '
    console.log(
      `  #${String(i + 1).padStart(2)} ${h.owner.slice(0, 8)}..${h.owner.slice(-4)} [exited${h.isClosedAta ? '/closed' : '       '}] volIn=${h.totalInToro.toFixed(4).padStart(7)} | avgIn=${h.avgEntryNavSol.toFixed(4)} avgOut=${exitStr} | realized=${(h.realizedPnlSol >= 0 ? '+' : '') + h.realizedPnlSol.toFixed(4)} SOL (${(h.totalReturnPct >= 0 ? '+' : '') + h.totalReturnPct.toFixed(2)}%) | ${h.holdDays.toFixed(2)}d | txs=${h.txCount}`,
    )
  }

  console.log('\nTagged Orca Whirlpool Vaults (8/8):')
  for (const v of result.vaults) {
    console.log(`  ${v.owner.slice(0, 8)}.. ${v.label?.padEnd(32)} bal=${v.currentToro.toFixed(6)} toroSOL`)
  }
}
