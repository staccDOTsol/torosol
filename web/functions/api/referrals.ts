import { getIndexerStore } from './_indexerStore'
import { bs58Decode } from './_sol'
import { ADDR, base64ToBytes, jsonResponse, parseStakePool, rpcBatchCall, rpcCall, type WorkerEnv } from './_shared'

type Sig = { signature: string; slot: number; err: unknown }
type Ix = { programId?: string; accounts?: string[]; data?: string }
type Tx = { slot: number; transaction?: { message?: { accountKeys?: Array<string | { pubkey: string }>; instructions?: Ix[] } }; meta?: { err: unknown; innerInstructions?: Array<{ instructions: Ix[] }>; postTokenBalances?: Array<{ accountIndex: number; mint: string; owner?: string }> } }
type Entry = { account: string; wallet: string | null; deposits: number; atoms: bigint; signature: string }
const LIMIT = 32
const TTL = 5 * 60_000
const META_KEY = 'native_referral_finalized_window_v1'
type Snapshot = Awaited<ReturnType<typeof read>>
let cache: Snapshot | null = null
let inflight: Promise<Snapshot> | null = null
let nextRefreshAt = 0
let loading: Promise<Snapshot | null> | null = null

export function decodeReferralDeposits(tx: Tx): Array<{ account: string; wallet: string | null; atoms: bigint }> {
  if (!tx.meta || tx.meta.err !== null || !tx.transaction?.message) return []
  const m = tx.transaction.message
  const keys = (m.accountKeys ?? []).map(k => typeof k === 'string' ? k : k.pubkey)
  const out: Array<{ account: string; wallet: string | null; atoms: bigint }> = []
  for (const ix of [...(m.instructions ?? []), ...(tx.meta.innerInstructions ?? []).flatMap(i => i.instructions)]) {
    const a = ix.accounts
    if (ix.programId !== ADDR.STAKE_POOL_PROGRAM || !a || a.length < 10 || a[0] !== ADDR.STAKE_POOL || a[7] !== ADDR.TORO_MINT || a[6] === a[4] || a[6] === a[5] || !ix.data) continue
    let data
    try { data = bs58Decode(ix.data) } catch { continue }
    if (data.length !== 9 || data[0] !== 14) continue
    const atoms = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(1, true)
    if (atoms <= 0n) continue
    const owner = tx.meta.postTokenBalances?.find(b => keys[b.accountIndex] === a[6] && b.mint === ADDR.TORO_MINT)?.owner ?? null
    out.push({ account: a[6]!, wallet: owner, atoms })
  }
  return out
}

async function read(env: WorkerEnv) {
  const [sigs, pool] = await Promise.all([
    rpcCall<Sig[]>(env, 'getSignaturesForAddress', [ADDR.STAKE_POOL, { limit: LIMIT, commitment: 'finalized' }]),
    rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [ADDR.STAKE_POOL, { encoding: 'base64', commitment: 'finalized' }]).catch(() => null),
  ])
  const successful = sigs.filter(s => s.err === null)
  const entries = new Map<string, Entry>()
  let receiptsRead = 0
  for (let i = 0; i < successful.length; i += 8) {
    const chunk = successful.slice(i, i + 8)
    const result = await rpcBatchCall<Tx>(env, chunk.map(s => ({ method: 'getTransaction', params: [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }] }))).catch(() => [])
    for (let j = 0; j < chunk.length; j++) {
      const tx = result[j]
      if (!tx?.transaction?.message?.instructions || !tx.meta || tx.meta.err !== null) continue
      receiptsRead++
      for (const r of decodeReferralDeposits(tx)) {
        const entry = entries.get(r.account) ?? { account: r.account, wallet: r.wallet, deposits: 0, atoms: 0n, signature: chunk[j]!.signature }
        entry.deposits++
        entry.atoms += r.atoms
        if (!entry.wallet) entry.wallet = r.wallet
        entries.set(r.account, entry)
      }
    }
  }
  const p = pool?.value?.data?.[0] ? parseStakePool(base64ToBytes(pool.value.data[0])) : null
  const rows = [...entries.values()].sort((a, b) => b.deposits - a.deposits || (b.atoms > a.atoms ? 1 : b.atoms < a.atoms ? -1 : a.account.localeCompare(b.account)))
    .map(({ atoms, ...r }) => ({ ...r, depositLamports: atoms.toString() }))
  return { source: 'solana-mainnet:finalized:stake-pool:DepositSol', asOf: new Date().toISOString(), limit: LIMIT, discovered: sigs.length, successful: successful.length, receiptsRead, completeWindow: receiptsRead === successful.length, fromSlot: sigs.at(-1)?.slot ?? null, toSlot: sigs[0]?.slot ?? null, fee: p ? { sharePct: p.solReferralFeePct, depositFeeBps: p.solDepositFeeBps } : null, rows }
}

function validSnapshot(raw: unknown): raw is Snapshot {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Snapshot
  return r.source === 'solana-mainnet:finalized:stake-pool:DepositSol' &&
    Array.isArray(r.rows) && Number.isFinite(Date.parse(r.asOf)) &&
    r.receiptsRead > 0 && r.receiptsRead <= r.successful
}

async function loadSnapshot(env: WorkerEnv): Promise<Snapshot | null> {
  if (cache) return cache
  if (!loading) loading = (async () => {
    try {
      const raw = await getIndexerStore(env).getMeta(META_KEY)
      const saved: unknown = raw ? JSON.parse(raw) : null
      if (validSnapshot(saved)) cache = saved
    } catch { /* unavailable rather than invented data */ }
    return cache
  })().finally(() => { loading = null })
  return loading
}

export async function refreshReferralSnapshot(env: WorkerEnv): Promise<Snapshot | null> {
  if (inflight) return inflight
  const previous = await loadSnapshot(env)
  if (inflight) return inflight
  if (Date.now() < nextRefreshAt || (previous && Date.now() - Date.parse(previous.asOf) < TTL)) return previous
  nextRefreshAt = Date.now() + TTL
  inflight = read(env).then(async fresh => {
    // Preserve the last verified complete window when archival RPC only returns a partial scan.
    if (validSnapshot(fresh) && (!previous?.completeWindow || fresh.completeWindow)) {
      cache = fresh
      await getIndexerStore(env).setMeta(META_KEY, JSON.stringify(fresh)).catch(() => {})
      return fresh
    }
    if (previous) return previous
    nextRefreshAt = Date.now() + 15_000
    return fresh
  }).catch(err => {
    nextRefreshAt = Date.now() + 30_000
    throw err
  }).finally(() => { inflight = null })
  return inflight
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env, waitUntil }) => {
  const pending = loadSnapshot(env)
  const snapshot = await Promise.race([pending, new Promise<null>(resolve => setTimeout(() => resolve(null), 650))])
  if (!snapshot || Date.now() - Date.parse(snapshot.asOf) >= TTL) {
    waitUntil(refreshReferralSnapshot(env).catch(() => {}))
  }
  if (!snapshot) return jsonResponse({ source: 'solana-mainnet:finalized:stake-pool:DepositSol', warming: true }, 202, { 'Cache-Control': 'no-store', 'Retry-After': '5' })
  return jsonResponse(snapshot, 200, { 'Cache-Control': 'public, max-age=15' })
}
