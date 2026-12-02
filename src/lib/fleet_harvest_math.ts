/**
 * Pure, side-effect-free multi-pool zero-rent protocol-fee harvest batching helpers for
 * `src/08_fleet_inducer.ts`.
 *
 * Solves `harvests = 1` stall where dozens of existing-ATA pools sit at $0.005..$0.025 each
 * (below the legacy $0.20 single-pool wall) while batching 2..5 `ixCollectProtocolFeesV2` calls
 * into ONE legacy tx costs ~$0.0011 total (0 ATA rent, >= 36x tx fee).
 */

export const FLEET_BATCH_MIN_POOL_USD = 0.005
export const FLEET_BATCH_MIN_TOTAL_USD = 0.04
export const FLEET_SINGLE_MIN_HARVEST_USD = 0.03
export const FLEET_HARVEST_MIN_SOL_GUARD = 0.255
export const FLEET_DEFAULT_MAX_POOLS_PER_BATCH = 5

export interface HarvestBatchCandidate {
  pool: string
  owedUsd: number
  collectLp?: boolean
}

export interface PackedHarvestBatch<T extends HarvestBatchCandidate> {
  items: T[]
  totalOwedUsd: number
  isBatched: boolean
}

/**
 * Packs eligible zero-rent harvest candidates into profitable 1-tx batches:
 * - Combined LP+Protocol candidates (`collectLp === true`) run 1 per tx when `owedUsd >= minSingleUsd`.
 * - Protocol-only candidates (`!collectLp`) with `owedUsd >= minPoolUsd` are sorted descending and
 *   packed in groups of up to `maxPoolsPerBatch`, emitting a batch ONLY when:
 *     - single-pool batch has `totalOwedUsd >= minSingleUsd`, OR
 *     - multi-pool batch (`items.length >= 2`) has `totalOwedUsd >= minBatchTotalUsd`.
 */
export function packZeroRentHarvestBatches<T extends HarvestBatchCandidate>(
  candidates: readonly T[],
  opts?: {
    minPoolUsd?: number
    minBatchTotalUsd?: number
    minSingleUsd?: number
    maxPoolsPerBatch?: number
  },
): PackedHarvestBatch<T>[] {
  const minPoolUsd = Math.max(0.001, opts?.minPoolUsd ?? FLEET_BATCH_MIN_POOL_USD)
  const minBatchTotalUsd = Math.max(0.01, opts?.minBatchTotalUsd ?? FLEET_BATCH_MIN_TOTAL_USD)
  const minSingleUsd = Math.max(0.01, opts?.minSingleUsd ?? FLEET_SINGLE_MIN_HARVEST_USD)
  const maxPoolsPerBatch = Math.max(1, Math.min(8, Math.floor(opts?.maxPoolsPerBatch ?? FLEET_DEFAULT_MAX_POOLS_PER_BATCH)))

  const out: PackedHarvestBatch<T>[] = []
  const lpCandidates: T[] = []
  const protoCandidates: T[] = []

  for (const c of candidates) {
    if (!Number.isFinite(c.owedUsd) || c.owedUsd <= 0) continue
    if (c.collectLp) {
      if (c.owedUsd >= minSingleUsd) lpCandidates.push(c)
    } else if (c.owedUsd >= minPoolUsd) {
      protoCandidates.push(c)
    }
  }

  lpCandidates.sort((a, b) => b.owedUsd - a.owedUsd)
  for (const c of lpCandidates) {
    out.push({ items: [c], totalOwedUsd: c.owedUsd, isBatched: false })
  }

  protoCandidates.sort((a, b) => b.owedUsd - a.owedUsd)
  for (let i = 0; i < protoCandidates.length; i += maxPoolsPerBatch) {
    const chunk = protoCandidates.slice(i, i + maxPoolsPerBatch)
    const totalOwedUsd = chunk.reduce((s, c) => s + c.owedUsd, 0)
    const threshold = chunk.length >= 2 ? minBatchTotalUsd : minSingleUsd
    if (totalOwedUsd >= threshold) {
      out.push({ items: chunk, totalOwedUsd, isBatched: chunk.length >= 2 })
    }
  }

  return out
}
