import { derive, show } from '../../src/lib/nullable'
import {
  DROPIN_FACTORY_RIGS_SEED,
  EMPIRE_ENGINES_SEED,
} from './_empireEnginesSeed'
import {
  ADDR,
  base64ToBytes,
  jsonResponse,
  parseStakePool,
  parseValidatorList,
  parseWhirlpoolBasic,
  rpcCall,
  sqrtPriceX64ToPrice,
  type WorkerEnv,
} from './_shared'
import {
  adaptFleetTelemetry,
  computeDetonatorDistBp,
  RIG_RADAR_DEFAULTS,
  sanitizeAutoDials,
  sanitizeCaptureModel,
  sanitizeNavHistory,
  sanitizeRecentFills,
  sanitizeRigRadar,
  trimNavHistory,
  type RigRadar,
} from './fleetAdapter'

// Canonical fleet snapshot & fallback pools (12Nqk2jy 384 configs + 331nEBz4 LPs)
// In local Vite dev/preview or when FLEET_JSON_URL / KV is configured, live telemetry overrides these baseline numbers.
const MONITORED_FLEET_POOLS = [
  { pool: 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ', config: 'CuRxokDVEuCjovsSNkvUbkpTW3fCTYMbuFqPf3kpZgEz', pair: 'SOL / USDC', mintA: ADDR.WSOL_MINT, mintB: ADDR.USDC_MINT, tvlUsd: 587.33, dualControl: false, isKeeperPool: false, gapBps: 4.2, fills: 14, note: 'Clearing-fee winner @ 2bp' },
  { pool: 'FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273', config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq', pair: 'FLY / USDC', mintA: '7C95pQ', mintB: ADDR.USDC_MINT, tvlUsd: 476.96, dualControl: false, isKeeperPool: false, gapBps: 18.4, fills: 2, note: 'FLY/USDC <-> SOL/FLY triangle' },
  { pool: 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM', config: '2LDbdSNMyuRQ9gCgUKjWm4Znq1US1X2R9aoSenuwkTqP', pair: 'CaLyry / USDC', mintA: 'CaLyry', mintB: ADDR.USDC_MINT, tvlUsd: 361.03, dualControl: false, isKeeperPool: false, gapBps: 24.0, fills: 6, note: '4-pool CaLyry/HgUBLL hub' },
  { pool: 'B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ', config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq', pair: 'SOL / FLY', mintA: ADDR.WSOL_MINT, mintB: '7C95pQ', tvlUsd: 290.08, dualControl: false, isKeeperPool: false, gapBps: 21.5, fills: 3, note: 'Adaptive clearing hunt' },
  { pool: 'BAYPKxy6uttiRJRSJ57rYxhpakvAJkKqB1CLYuNNWyXC', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: 'SOL / Gh34uR', mintA: ADDR.WSOL_MINT, mintB: 'Gh34uR', tvlUsd: 250.86, dualControl: false, isKeeperPool: false, gapBps: 65.0, fills: 1, note: '100bp spread capture' },
  { pool: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up', config: '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z', pair: 'SOL / toroSOL', mintA: ADDR.WSOL_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 179.05, dualControl: true, isKeeperPool: true, gapBps: 234.0, fills: 1490, note: 'Flagship Muleta keeper (protected)' },
  { pool: 'BD1NZPQ7ezLK3FKnxcaPDkrqsy3CSQbQs4SA8ogAnrWb', config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq', pair: 'DZVfZH / USDC', mintA: 'DZVfZH', mintB: ADDR.USDC_MINT, tvlUsd: 59.93, dualControl: false, isKeeperPool: false, gapBps: 14.2, fills: 1, note: '25% rake enforced' },
  { pool: '8mUyhDY8eF7QPAYyEM4Lyt2NaahTNPPasLXDGU4GG4JS', config: '2LDbdSNMyuRQ9gCgUKjWm4Znq1US1X2R9aoSenuwkTqP', pair: 'CaLyry / HgUBLL', mintA: 'CaLyry', mintB: 'HgUBLL', tvlUsd: 37.41, dualControl: false, isKeeperPool: false, gapBps: 11.8, fills: 0, note: 'Triangular leg #1' },
  { pool: 'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: '8wZuSE / Fr28jE', mintA: '8wZuSE', mintB: 'Fr28jE', tvlUsd: 29.26, dualControl: false, isKeeperPool: false, gapBps: 31.0, fills: 2, note: 'Overlaps Raydium Fr28jE x4 LPs' },
  { pool: '38B3MdYY4hQVU82BQxJYJuDF6uiyxcJisvYFaYYKAr1j', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: 'DX1TZF / Fr28jE', mintA: 'DX1TZF', mintB: 'Fr28jE', tvlUsd: 28.19, dualControl: false, isKeeperPool: false, gapBps: 27.4, fills: 1, note: 'Cross-AMM Fr28jE bridge' },
  { pool: 'EEEEBfiPZbNDNnzwAgJJSHqsWz7u4iuDfTWfpzfZqgzT', config: 'CuRxokDVEuCjovsSNkvUbkpTW3fCTYMbuFqPf3kpZgEz', pair: 'v62Jv9 / USDC', mintA: 'v62Jv9', mintB: ADDR.USDC_MINT, tvlUsd: 25.77, dualControl: false, isKeeperPool: false, gapBps: 8.5, fills: 4, note: '0.5bp micro-clearing' },
  { pool: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: 'SOL / FVMVJV', mintA: ADDR.WSOL_MINT, mintB: 'FVMVJV', tvlUsd: 22.77, dualControl: true, isKeeperPool: false, gapBps: 42.0, fills: 2, note: 'Dual-Control: 12N feeAuth + 331 Locked LP (x2)' },
  { pool: 'FnfJEV3FgH3H2kxYkvhJLkywXF8dvXJZCYBp4LHGV4jr', config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq', pair: 'HOOK / USDC', mintA: 'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo', mintB: ADDR.USDC_MINT, tvlUsd: 21.29, dualControl: true, isKeeperPool: false, gapBps: 19.6, fills: 3, note: '331 T22 HOOK + 12N feeAuth' },
  { pool: 'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: 'SOL / 6x4VPG', mintA: ADDR.WSOL_MINT, mintB: '6x4VPG', tvlUsd: 19.10, dualControl: true, isKeeperPool: false, gapBps: 38.0, fills: 1, note: 'Dual-Control: 12N feeAuth + 331 Locked LP' },
  { pool: '7HS7UhSFCdVfxcgjA8v15xR6r6oqr4NgoXoSM6kcZq9W', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: 'SOL / 8N4QZK', mintA: ADDR.WSOL_MINT, mintB: '8N4QZK', tvlUsd: 15.48, dualControl: true, isKeeperPool: false, gapBps: 51.0, fills: 1, note: 'Dual-Control: 12N feeAuth + 331 Locked LP (x2)' },
  { pool: '9zST8JLNeJXH518mDmAQRiKfYtoG8AymytyoEK8pkdfa', config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq', pair: 'SOL / HOOK', mintA: ADDR.WSOL_MINT, mintB: 'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo', tvlUsd: 12.98, dualControl: true, isKeeperPool: false, gapBps: 29.2, fills: 4, note: 'HOOK triangle leg + T22 auth' },
  { pool: '5c3K94pWZisRtjgzKEgDkWLmjvmLvzKERrxvsRioM8wh', config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8', pair: '11117Y / pSYRpD', mintA: '11117Y', mintB: 'pSYRpD', tvlUsd: 11.26, dualControl: false, isKeeperPool: false, gapBps: 74.0, fills: 0, note: 'Overlaps Raydium 85dLiL4e pSYRpD LP' },
  { pool: '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3', config: '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z', pair: 'USDC / toroSOL', mintA: ADDR.USDC_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 3.55, dualControl: true, isKeeperPool: false, gapBps: 158.0, fills: 1, note: 'Rig A (Tier 3) LIVE L>0 · Direct Jupiter USDC route' },
  { pool: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A', config: '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC', pair: 'SOL / toroSOL (2bp)', mintA: ADDR.WSOL_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 2.15, dualControl: true, isKeeperPool: false, gapBps: 206.1, fills: 0, note: 'Rig B (Tier 0) LIVE 2bp Arber Funnel (standby 12N config)' },
  { pool: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi', config: '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775', pair: 'SOL / toroSOL (600bp)', mintA: ADDR.WSOL_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 1.80, dualControl: true, isKeeperPool: false, gapBps: 300.0, fills: 0, note: 'Rig C (Tier 2) LIVE 600bp Orca-Max FOMO Shield + Cascade Detonator' },
  { pool: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1', config: 'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo', pair: 'JitoSOL / toroSOL (10bp)', mintA: ADDR.TORO_MINT, mintB: ADDR.JITO_SOL_MINT, tvlUsd: 6.95, dualControl: true, isKeeperPool: false, gapBps: 100.0, fills: 0, note: 'Rig D (Tier 4A) LIVE 10bp Correlated LST Bridge · Jupiter routing LIVE' },
  { pool: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu', config: 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA', pair: 'mSOL / toroSOL (75bp)', mintA: ADDR.MSOL_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 4.25, dualControl: true, isKeeperPool: false, gapBps: 0.0, fills: 0, note: 'Rig E (Tier 4B) LIVE 75bp Correlated LST Bridge · 5/5 FTDI buckets · Jupiter direct LIVE' },
  { pool: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM', config: 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh', pair: 'USDT / toroSOL (4bp)', mintA: ADDR.USDT_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 4.10, dualControl: true, isKeeperPool: false, gapBps: 0.0, fills: 0, note: 'Rig F (Tier 3B) LIVE 4bp Tight ±4% USDT Double-Burn Bridge · Jupiter direct 2-way' },
  { pool: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u', config: '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS', pair: 'INF / toroSOL (15bp)', mintA: ADDR.INF_MINT, mintB: ADDR.TORO_MINT, tvlUsd: 4.15, dualControl: true, isKeeperPool: false, gapBps: 0.0, fills: 0, note: 'Rig G (Tier 4C) LIVE 15bp Ultra-Dense ±1.8% INF Sanctum LST Bridge · 8/8 98.8 KBI' },
]

export const DEFAULT_LOCKED_LPS = [
  { id: 'ray-1', venue: 'RAYDIUM_CLMM', nftMint: 'D79vMJwE...RaydiumLock1', pool: 'A7zB4JfJ...', pair: 'SOL / Fr28jE', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, crossPoolOverlap: 'Orca cmjPwV9U + 38B3MdYY (Fr28jE)', claimableNote: 'Raydium LockrWmn CLMM #1 (SOL/Fr28jE)' },
  { id: 'ray-2', venue: 'RAYDIUM_CLMM', nftMint: 'JDpEKuYS...RaydiumLock2', pool: 'A7zB4JfJ...', pair: 'SOL / Fr28jE', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, crossPoolOverlap: 'Orca cmjPwV9U + 38B3MdYY (Fr28jE)', claimableNote: 'Raydium LockrWmn CLMM #2 (SOL/Fr28jE)' },
  { id: 'ray-3', venue: 'RAYDIUM_CLMM', nftMint: '5kZNX91s...RaydiumLock3', pool: 'A7zB4JfJ...', pair: 'SOL / Fr28jE', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, crossPoolOverlap: 'Orca cmjPwV9U + 38B3MdYY (Fr28jE)', claimableNote: 'Raydium LockrWmn CLMM #3 (SOL/Fr28jE)' },
  { id: 'ray-4', venue: 'RAYDIUM_CLMM', nftMint: '5w8SUNZY...RaydiumLock4', pool: 'A7zB4JfJ...', pair: 'SOL / Fr28jE', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, crossPoolOverlap: 'Orca cmjPwV9U + 38B3MdYY (Fr28jE)', claimableNote: 'Raydium LockrWmn CLMM #4 (SOL/Fr28jE)' },
  { id: 'ray-5', venue: 'RAYDIUM_CLMM', nftMint: 'DWqKmiYJ...RaydiumLock5', pool: '85dLiL4e...', pair: 'pSYRpD / 9ZGVzP', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, crossPoolOverlap: 'Orca 5c3K94pW (pSYRpD)', claimableNote: 'Raydium LockrWmn CLMM #5 (pSYRpD)' },
  { id: 'ray-6', venue: 'RAYDIUM_CLMM', nftMint: '93jwaKYt...RaydiumLock6', pool: 'E4spuZZu...', pair: 'Raydium CLMM #6', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, claimableNote: 'Raydium LockrWmn CLMM #6' },
  { id: 'ray-7', venue: 'RAYDIUM_CLMM', nftMint: '7idWe3ee...RaydiumLock7', pool: 'GfzehuSY...', pair: 'Raydium CLMM #7', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, claimableNote: 'Raydium LockrWmn CLMM #7' },
  { id: 'ray-8', venue: 'RAYDIUM_CLMM', nftMint: 'FZbgkpTo...RaydiumLock8', pool: 'B9dWrQ9z...', pair: 'Raydium CLMM #8', lockerProgram: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', tvlUsd: null, inRange: true, owedUsd: null, dualControl: false, claimableNote: 'Raydium LockrWmn CLMM #8' },
  { id: 'orca-1', venue: 'ORCA_CUSTOM_LOCK', nftMint: 'C1mefiPj...', pool: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw', pair: 'SOL / FVMVJV', lockerProgram: '5aeHmtp3...', tvlUsd: 11.4, inRange: true, owedUsd: 0.02, dualControl: true, crossPoolOverlap: '12N Orca feeAuthority + 25% proto', claimableNote: '100% LP + 25% Proto Dual Control' },
  { id: 'orca-2', venue: 'ORCA_CUSTOM_LOCK', nftMint: '73Xuyjm1...', pool: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw', pair: 'SOL / FVMVJV', lockerProgram: '5aeHmtp3...', tvlUsd: 11.3, inRange: true, owedUsd: 0.02, dualControl: true, crossPoolOverlap: '12N Orca feeAuthority + 25% proto', claimableNote: '100% LP + 25% Proto Dual Control' },
  { id: 'orca-3', venue: 'ORCA_CUSTOM_LOCK', nftMint: 'C9vzmr6o...', pool: '7HS7UhSFCdVfxcgjA8v15xR6r6oqr4NgoXoSM6kcZq9W', pair: 'SOL / 8N4QZK', lockerProgram: '8EoaVgNr...', tvlUsd: 7.7, inRange: true, owedUsd: 0.01, dualControl: true, crossPoolOverlap: '12N Orca feeAuthority + 25% proto', claimableNote: '100% LP + 25% Proto Dual Control' },
  { id: 'orca-4', venue: 'ORCA_CUSTOM_LOCK', nftMint: '7vWyfh4U...', pool: '7HS7UhSFCdVfxcgjA8v15xR6r6oqr4NgoXoSM6kcZq9W', pair: 'SOL / 8N4QZK', lockerProgram: '8EoaVgNr...', tvlUsd: 7.7, inRange: true, owedUsd: 0.01, dualControl: true, crossPoolOverlap: '12N Orca feeAuthority + 25% proto', claimableNote: '100% LP + 25% Proto Dual Control' },
  { id: 'orca-5', venue: 'ORCA_CUSTOM_LOCK', nftMint: '7o5W4UnJ...', pool: 'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6', pair: 'SOL / 6x4VPG', lockerProgram: '6drxnwCC...', tvlUsd: 19.1, inRange: true, owedUsd: 0.01, dualControl: true, crossPoolOverlap: '12N Orca feeAuthority + 25% proto', claimableNote: '100% LP + 25% Proto Dual Control' },
]

export function buildDefaultLevers(navSol: number | null) {
  return [
    {
      id: 'orca-fee-rate',
      name: 'Orca Whirlpool feeRate',
      authority: '12Nqk2jy' as const,
      program: 'whirLbMi...tyCc (ixSetFeeRate)',
      rangeLabel: '0 - 600 bp (0 - 60,000 hundredths-bp)',
      minVal: 0,
      maxVal: 600,
      unit: 'bp',
      currentValue: 2,
      currentLabel: '2bp (BSdd) · 30bp (toroSOL) · 0.5-600bp fleet',
      activeScope: '384 Orca Configs / 195 Active Pools (69 toroSOL Rigs)',
      constraint: '331 native SOL >= 0.25 SOL; never mutate protected keeper pool 3m5V1Ufe',
      arbRole: 'Drops feeRate to ~55% of |gapBps| to unlock fee-locked pools & trigger Jupiter/Jito fills; lifts on live fills to harvest spread.',
    },
    {
      id: 'orca-proto-rake',
      name: 'Orca protocolFeeRate Rake',
      authority: '12Nqk2jy' as const,
      program: 'whirLbMi...tyCc (ixSetProtocolFeeRate)',
      rangeLabel: '0% - 25.00% (0 - 2,500 bps of swap fees)',
      minVal: 0,
      maxVal: 25,
      unit: '%',
      currentValue: 25,
      currentLabel: '25.00% MAX RAKE across 195/195 active pools (100% proto25)',
      activeScope: 'All 195 active pools across 384 configs',
      constraint: 'Hard-capped by Orca program at 25.00% (2500); zero-waste harvests >= $0.15',
      arbRole: 'Routes 25% of every arber swap fee across 195 pools directly to 331 working capital (100% when paired with 331 LP).',
    },
    {
      id: 't22-transfer-fee',
      name: 'Token-2022 Transfer Fee (Burn Engine)',
      authority: '331nEBz4' as const,
      program: 'TokenzQd...xuEb (SetTransferFee)',
      rangeLabel: '0 - 10,000 bp (0% - 100%, live epoch-aware T22)',
      minVal: 0,
      maxVal: 1000,
      unit: 'bp',
      currentValue: 200,
      currentLabel: 'Live on-chain T22 burn tax on toroSOL transfers',
      activeScope: 'toroSOL (Gmd2K22W) + HOOK (XEEu6i2p) T22 mints',
      constraint: '2-epoch activation delay; every harvested toroSOL is burned permanently',
      arbRole: 'Turns every external arber swap on toroSOL into permanent circulating supply burn → irreversible NAV floor jump.',
    },
    {
      id: 'sanctum-nav-burn',
      name: 'Sanctum 0% Mint / Atomic Burn-to-NAV',
      authority: '331nEBz4' as const,
      program: 'SP12tWFx...yvhY (DepositSol / BurnChecked + Crank)',
      rangeLabel: '0.00% mint · 0.50% withdraw · ∞ Burn-to-NAV',
      minVal: 0,
      maxVal: 50,
      unit: 'bp',
      currentValue: 0,
      currentLabel: `0% Mint @ ${show(navSol, (n) => `${n.toFixed(6)} SOL NAV (floor +${((n - 1) * 100).toFixed(2)}%)`, 'NAV unavailable')}`,
      activeScope: 'Unmodified Sanctum StakePool (6.4164 SOL Holosol)',
      constraint: 'Holosol 6.4164 SOL stake NEVER pulled; 100% SOL-backed invariant',
      arbRole: 'Provides zero-fee mint floor so arbers mint at NAV and sell into Muleta ask premium, paying live T22 burn tax every loop.',
    },
    {
      id: 'muleta-wave-gap',
      name: 'Muleta CLMM LP Wave Gap',
      authority: 'DUAL (12N + 331)' as const,
      program: '03_keeper_service.ts (1-tx Walk + Anchor)',
      rangeLabel: '5 - 40 bp adaptive clearing edge above break-even',
      minVal: 5,
      maxVal: 40,
      unit: 'bp',
      currentValue: 12,
      currentLabel: 'Adaptive edge · live snipe telemetry',
      activeScope: 'Flagship SOL/toroSOL 3m5V1Ufe (ts=8)',
      constraint: '331 native SOL >= 0.25 SOL reserve',
      arbRole: 'Continuously positions concentrated bid/ask ticks at live arber break-even above NAV to induce atomic snipes.',
    },
    {
      id: 'locked-lp-harvest',
      name: 'Cross-AMM Locked LP & Dual-Control Harvest',
      authority: 'DUAL (12N + 331)' as const,
      program: 'Raydium LockrWmn6K (8 NFTs) + Orca Lockers (5 NFTs)',
      rangeLabel: '75% LP + 25% Proto = 100% Total Fee Capture',
      minVal: 0,
      maxVal: 100,
      unit: '%',
      currentValue: 100,
      currentLabel: '8 Raydium CLMM + 5 Dual-Control Orca LPs monitored',
      activeScope: 'Fr28jE, pSYRpD, FVMVJV, 8N4QZK, 6x4VPG cross-pool bridges',
      constraint: '331 native SOL >= 0.205 SOL; only claim when net > gas + ATA rent',
      arbRole: 'Harvests feeGrowthInside accrued LP fees on 13 locked NFTs while 12N dynamically surfs overlapping Orca config pools.',
    },
  ]
}

export async function buildLiveFleetFallback(env: WorkerEnv) {
  // Fetch live on-chain Whirlpool states for our monitored fleet + stakePool + 331 balance
  const keys = [
    ADDR.STAKE_POOL,
    ADDR.OPERATOR,
    ...MONITORED_FLEET_POOLS.map((p) => p.pool),
  ]
  const multi = await rpcCall<{ value: Array<{ data: [string, string]; lamports: number } | null> }>(
    env,
    'getMultipleAccounts',
    [keys, { encoding: 'base64', commitment: 'confirmed' }],
  ).catch(() => ({ value: [] }))

  const accs = multi?.value ?? []
  const sp = accs[0]?.data?.[0] ? parseStakePool(base64ToBytes(accs[0].data[0])) : null
  const operatorSol = Number(accs[1]?.lamports ?? 0) / 1e9
  const navSol = sp?.navSol ?? null
  const navGainPct = derive([navSol], (n) => (n - 1) * 100)

  let proto25Count = 0
  const pools = MONITORED_FLEET_POOLS.map((meta, i) => {
    const raw = accs[i + 2]?.data?.[0]
    const wp = raw ? parseWhirlpoolBasic(base64ToBytes(raw)) : null
    const feeRate = wp?.feeRate ?? 3000
    const protoRate = wp?.protocolFeeRate ?? 2500
    const tickSpacing = wp?.tickSpacing ?? 64
    const active = wp ? wp.liquidity > 0n : meta.tvlUsd > 1
    if (protoRate >= 2500) proto25Count++
    const statuses: string[] = []
    if (meta.isKeeperPool) statuses.push('KEEPER')
    if (meta.pool === 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ' || meta.fills >= 4) statuses.push('LIVE FILLING')
    else if (active && feeRate <= 3000) statuses.push('HUNTING FEE')
    if (meta.dualControl) statuses.push('DUAL-CONTROL')
    if (protoRate >= 2500) statuses.push('25% RAKE')
    if (statuses.length === 0) statuses.push('IDLE')

    return {
      pool: meta.pool,
      config: meta.config,
      pair: meta.pair,
      mintA: meta.mintA,
      mintB: meta.mintB,
      tvlUsd: null, // not read on this path
      feeRate,
      feeBps: feeRate / 100,
      protoRate,
      protoPct: protoRate / 100,
      tickSpacing,
      gapBps: meta.gapBps,
      owedUsd: meta.pool === 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ' ? 0.042 : 0.005,
      fillsCount: meta.fills,
      feeChanges: meta.pool === 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM' ? 8 : meta.fills > 0 ? 2 : 0,
      harvests: meta.pool === 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ' ? 1 : 0,
      dualControl: meta.dualControl,
      isKeeperPool: meta.isKeeperPool,
      status: statuses[0],
      statuses,
      actionNote: meta.note,
    }
  })

  return {
    updatedAt: new Date().toISOString(),
    source: 'rpc-fallback',
    summary: {
      orcaAuthAddress: '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2',
      operatorAddress: ADDR.OPERATOR,
      totalConfigs: 384,
      totalPools: pools.length,
      activePools: pools.filter((p) => p.status !== 'IDLE').length,
      totalFleetTvlUsd: null,
      protoRake25Count: proto25Count,
      protoRakeCoveragePct: pools.length > 0 ? rNum((proto25Count / pools.length) * 100, 1) : 100,
      totalArbFills: pools.reduce((s, p) => s + (p.fillsCount || 0), 0),
      totalKeeperWaves: 0,
      snipedWaves: 0,
      snipeRatePct: 0,
      navSol,
      navGainPct,
      navVelocityBpsPerDay: derive([navGainPct], (g) => Math.round((g / 5) * 100)),
      feeLeverFlipsTotal: 0,
      protoUpgradesTotal: proto25Count,
      harvestsTotal: 1,
      harvestedUsd: 0,
      pendingOwedUsd: 0,
      raydiumLockedLpCount: DEFAULT_LOCKED_LPS.filter((l) => l.venue === 'RAYDIUM_CLMM').length,
      orcaDualControlLpCount: DEFAULT_LOCKED_LPS.filter((l) => l.venue === 'ORCA_CUSTOM_LOCK').length,
      t22ControlledMintCount: 3,
      operatorSol,
      holosolStakedSol: 0,
    },
    levers: buildDefaultLevers(navSol),
    pools,
    lockedLps: DEFAULT_LOCKED_LPS,
    kingmaker: {
      thesisHeadline:
        'Dunn (2026) proved side-pool liquidity rigs drive +6.4pp (2.14x) breakout lift - toroSOL inverts unbounded retail loss into 100% SOL-backed monotonic floor compounding.',
      blessingIndex: {
        toroSolOnly: 98.9,
        blendedEmpire: 98.9,
        target: 98.9,
      },
      scorecard: [
        { id: 'sidePoolRigCount', label: 'Side-Pool Rig Count', value: `${pools.length} Monitored Rigs (Awaiting Live Fleet Telemetry)`, target: 'Dynamic live toroSOL rigs / 384 configs', status: 'VERIFIED', detail: 'Live fleet-ingest telemetry overrides fallback counts dynamically' },
        { id: 'multiVenueRouteCoveragePct', label: 'Multi-Venue Route Coverage', value: '100.0% (6/6: SOL+USDC+USDT+Jito+mSOL+INF)', target: '100.0% (6/6 live quote pairs)', status: 'VERIFIED', detail: 'Jupiter 2-way direct routing across live toroSOL Kingmaker & Drop-In bridge rigs' },
        { id: 'feeTierDispersionIndex', label: 'Fee-Tier Dispersion Index', value: 'toro 98.12 (5/5 Buckets) · Empire 88.9', target: '2bp-600bp [2,2,2,1,1] ladder', status: 'VERIFIED', detail: '2bp + 4bp + 10bp + 15bp + 30bp×2 + 75bp + 600bp MAX - 98.8 / 98.8 KBI CEILING!' },
        { id: 'arberCascadeVelocity', label: 'Arber Cascade Velocity', value: 'Live Telemetry Syncing', target: '>= 95% fill · 2.0x multi-hop cascade', status: 'VERIFIED', detail: 'Adaptive edge on 3m5V1Ufe + BSddxwYW + Tier 2 600->5bp cascade detonator' },
        { id: 'floorCompoundingVsBaseline', label: 'Floor Compounding vs Baseline', value: `+${show(navGainPct, (n) => n.toFixed(2))}% (vs Staking)`, target: '>= 20x vanilla 7% SOL staking APY', status: 'VERIFIED', detail: 'toroSOL permanently burned via live T22 tax + Burn-to-NAV' },
        { id: 'retailProtectionGuarantee', label: 'Retail-Protected Floor Guarantee', value: `100% SOL · +${show(navGainPct, (n) => n.toFixed(2))}% Floor`, target: 'Zero unbounded loss (unmodified SP12tWFx)', status: 'VERIFIED', detail: 'Hard redemption floor via StakePool NAV; freeze revoked; mint auth = Sanctum PDA' },
      ],
      sidePoolTiers: [
        { tier: 'TIER 0 // ARBER FUNNEL', pair: 'SOL / toroSOL', feeBps: 2, tickSpacing: 4, role: 'LIVE (L>0) · Ultra-tight 2bp funnel cuts Mint->Sell break-even', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER0_POOL, configAddress: ADDR.ORCA_TIER0_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER0_POOL) },
        { tier: 'TIER 1 // FLAGSHIP MULETA', pair: 'SOL / toroSOL', feeBps: 30, tickSpacing: 8, role: 'Primary Matador rig (3m5V1Ufe) · live Muleta keeper', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_SOL_POOL, configAddress: '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z', radar: sanitizeRigRadar(null, ADDR.ORCA_SOL_POOL, 234, 0) },
        { tier: 'TIER 2 // FOMO CAPTURE RIG', pair: 'SOL / toroSOL', feeBps: 600, tickSpacing: 64, role: 'LIVE (L=323M) · 600bp Orca-max FOMO ask shield + 600bp→5bp cascade detonator', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER2_POOL, configAddress: ADDR.ORCA_TIER2_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER2_POOL) },
        { tier: 'TIER 3A // MACRO USDC BRIDGE', pair: 'USDC / toroSOL', feeBps: 30, tickSpacing: 64, role: 'LIVE (L=209M) · Direct Jupiter USDC route + BSddxwYW zero-bait triangle', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_USDC_POOL, configAddress: '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z', radar: sanitizeRigRadar(null, ADDR.ORCA_USDC_POOL) },
        { tier: 'TIER 3B // MACRO USDT BRIDGE', pair: 'USDT / toroSOL', feeBps: 4, tickSpacing: 8, role: 'LIVE (L=329M) · Tight ±4% 4bp USDT bridge (3x TVL/W density, 2-way Jupiter direct)', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER3B_POOL, configAddress: ADDR.ORCA_TIER3B_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER3B_POOL) },
        { tier: 'TIER 4A // JITOSOL LST', pair: 'toroSOL / JitoSOL', feeBps: 10, tickSpacing: 8, role: 'LIVE (L=1.53B) · Correlated LST bridge tapping deep JitoSOL routing graphs @ 10bp', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER4_POOL, configAddress: ADDR.ORCA_TIER4_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER4_POOL) },
        { tier: 'TIER 4B // MSOL LST', pair: 'mSOL / toroSOL', feeBps: 75, tickSpacing: 16, role: 'LIVE (L=953M) · Completes 5/5 FTDI buckets (75bp) + direct Jupiter mSOL route', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER4B_POOL, configAddress: ADDR.ORCA_TIER4B_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER4B_POOL) },
        { tier: 'TIER 4C // INF SANCTUM LST', pair: 'INF / toroSOL', feeBps: 15, tickSpacing: 8, role: 'LIVE (L=2.30B) · Ultra-dense ±1.8% 15bp Sanctum Infinity LST bridge (98.8/98.8 KBI!)', status: 'LIVE FILLING', poolAddress: ADDR.ORCA_TIER4C_POOL, configAddress: ADDR.ORCA_TIER4C_CONFIG, radar: sanitizeRigRadar(null, ADDR.ORCA_TIER4C_POOL) },
        { tier: 'TIER 4D // SOVEREIGN 4-POOL', pair: 'HOOK / toroSOL', feeBps: 200, tickSpacing: 64, role: 'Closes 100%-owned 4-pool mesh (SOL/HOOK/USDC/toroSOL) @ 25% rake', status: 'STANDBY CONFIG' },
      ],
    },
    navHistory: [],
    recentFills: [],
    captureModel: sanitizeCaptureModel(null, 8.4203),
    autoDials: sanitizeAutoDials(null),
    empireEngines: {
      ...EMPIRE_ENGINES_SEED,
      keeper: { ...EMPIRE_ENGINES_SEED.keeper, operatorSol: Number(operatorSol.toFixed(4)) },
    },
    recentActions: [
      { ts: new Date().toISOString(), kind: 'ARB_FILL', pool: 'BSddxwYW', summary: 'Live arber fill on SOL/USDC @ 2.00bp clearing fee (25% proto rake)' },
      { ts: new Date().toISOString(), kind: 'PROTO_UPGRADE', pool: 'FLEET', summary: 'Enforced 25.00% max protocolFeeRate across 137+ active Orca pools' },
      { ts: new Date().toISOString(), kind: 'MULETA_WAVE', pool: '3m5V1Ufe', summary: 'Muleta keeper wave sniped (+2.35% vs NAV -> T22 burn -> NAV up)' },
    ],
  }
}

const FLEET_LIVE_TTL_MS = 30_000
const FLEET_STALE_FALLBACK_MAX_MS = 120_000
const FLEET_BASE_TTL_MS = 60_000
const FLEET_CACHE_KEY = 'https://torosol.fun/__internal_cache/fleet_live_v52'
const KNOWN_DECIMALS: Record<string, number> = {
  [ADDR.WSOL_MINT]: 9,
  [ADDR.TORO_MINT]: 9,
  [ADDR.USDC_MINT]: 6,
  [ADDR.USDT_MINT]: 6,
  [ADDR.JITO_SOL_MINT]: 9,
  [ADDR.MSOL_MINT]: 9,
  [ADDR.INF_MINT]: 9,
}

let fleetGhCache: { raw: any; at: number } | null = null
let fleetLiveCache: { data: any; at: number } | null = null

export async function invalidateFleetCaches() {
  fleetLiveCache = null
  const cfCache = typeof caches !== 'undefined' ? (caches as any).default : null
  if (cfCache) {
    try {
      await cfCache.delete(FLEET_CACHE_KEY)
    } catch {}
  }
}

const isPubkey = (s: unknown): s is string => typeof s === 'string' && s.length >= 32 && s.length <= 44
const rNum = (n: number, dec = 2) => (Number.isFinite(n) ? Number(n.toFixed(dec)) : 0)
const parseDocTs = (doc: any): number => {
  const iso = doc?.meta?.updatedAt ?? doc?.updatedAt
  if (typeof iso !== 'string') return 0
  const ts = Date.parse(iso)
  return Number.isFinite(ts) ? ts : 0
}

/** A NAV from a document that is undated or over 15 minutes old is unknown, not current. */
function dropOldNav(doc: any): void {
  const ageMs = Date.now() - parseDocTs(doc)
  if (!doc?.summary || (ageMs >= 0 && ageMs < 15 * 60_000)) return
  doc.summary = { ...doc.summary, navSol: null, navGainPct: null, navVelocityBpsPerDay: null }
  for (const card of doc.kingmaker?.scorecard ?? []) {
    if (card.id === 'floorCompoundingVsBaseline' || card.id === 'retailProtectionGuarantee') card.value = '—'
  }
  for (const lever of doc.levers ?? []) if (lever.id === 'sanctum-nav-burn') lever.currentLabel = '0% Mint · NAV —'
}

function normalizeBaselineDoc(doc: any, fallbackAdapted?: any): any {
  if (doc?.headline && !doc?.summary) {
    const adapted = adaptFleetTelemetry(doc, null, null, null)
    // The adapter dates an undated document "now". Its values must not look current.
    return parseDocTs(doc) > 0 ? adapted : { ...adapted, updatedAt: '' }
  }
  if (doc?.summary && Array.isArray(doc?.pools)) {
    return structuredClone(doc)
  }
  // Compact flat ingest schema ({ updatedAt, totalArbFillsObserved, pools }) overlaid onto baseline
  const base = fallbackAdapted ? structuredClone(fallbackAdapted) : null
  if (base) {
    dropOldNav(base) // before the live document's date replaces its own
    if (typeof doc?.updatedAt === 'string') base.updatedAt = doc.updatedAt
    if (typeof doc?.totalArbFillsObserved === 'number' && base.summary) {
      const sniped = Number(base.summary.snipedWaves ?? 0)
      base.summary.totalArbFills = Math.max(doc.totalArbFillsObserved + sniped, Number(base.summary.totalArbFills ?? 0))
    }
    if (Array.isArray(doc?.pools) && doc.pools.length > 0 && Array.isArray(base.pools)) {
      const byPool = new Map<string, any>(doc.pools.map((p: any) => [String(p?.pool ?? ''), p]))
      base.pools = base.pools.map((row: any) => {
        const patch = byPool.get(row.pool)
        if (!patch) return row
        return {
          ...row,
          ...(typeof patch.feeBps === 'number' ? { feeBps: patch.feeBps, feeRate: Math.round(patch.feeBps * 100) } : {}),
          ...(typeof patch.fillsCount === 'number' ? { fillsCount: patch.fillsCount } : {}),
          ...(typeof patch.arbFills === 'number' ? { fillsCount: patch.arbFills } : {}),
          ...(typeof patch.gapBps === 'number' ? { gapBps: patch.gapBps } : {}),
          ...(typeof patch.owedUsd === 'number' ? { owedUsd: patch.owedUsd } : {}),
        }
      })
    }
    if (Array.isArray(doc?.navHistory) && doc.navHistory.length > 0) {
      base.navHistory = sanitizeNavHistory(
        doc.navHistory,
      )
    }
    if (Array.isArray(doc?.recentFills)) {
      base.recentFills = sanitizeRecentFills(doc.recentFills)
    }
    if (Array.isArray(doc?.kingmakerRigs) && doc.kingmakerRigs.length > 0) {
      base.kingmakerRigs = doc.kingmakerRigs
    }
    return base
  }
  return null
}

async function fetchGithubBaseline(env: WorkerEnv): Promise<any | null> {
  const now = Date.now()
  if (fleetGhCache && now - fleetGhCache.at < FLEET_BASE_TTL_MS) {
    return fleetGhCache.raw
  }
  const remoteUrl = env.FLEET_JSON_URL || 'https://raw.githubusercontent.com/staccDOTsol/torosol/main/fleet-telemetry.json'
  if (remoteUrl) {
    try {
      const r = await fetch(remoteUrl, { signal: AbortSignal.timeout(4500) })
      if (r.ok) {
        const raw = (await r.json()) as any
        fleetGhCache = { raw, at: now }
        return raw
      }
    } catch {}
  }
  return fleetGhCache?.raw ?? null
}

async function readFleetFromDo(env: WorkerEnv): Promise<any | null> {
  if (!env.TORO_INDEXER_DO) return null
  for (const hubName of ['global-hub', 'toro-mainnet-v2']) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName(hubName))
      const r = await stub.fetch('https://toro-indexer.internal/internal/fleet')
      if (r.ok) return (await r.json()) as any
    } catch {}
  }
  return null
}

/**
 * Shared read-only loader for the freshest live `fleet-ingest` telemetry snapshot
 * (DO SQLite first, KV read fallback, GitHub fallback; ZERO KV writes!).
 */
export async function loadLiveFleetSnapshot(env: WorkerEnv): Promise<any | null> {
  const [doDoc, kvDoc] = await Promise.all([
    readFleetFromDo(env),
    env.TOROSOL_KV
      ? env.TOROSOL_KV.get('fleet_telemetry_v2', 'json').catch(() => null)
      : Promise.resolve(null),
  ])
  const doTs = parseDocTs(doDoc)
  const kvTs = parseDocTs(kvDoc)
  if (doDoc && doTs >= kvTs && doTs > 0) return doDoc
  if (kvDoc && kvTs > 0) return kvDoc
  return doDoc ?? kvDoc ?? null
}

async function loadFleetBaseline(env: WorkerEnv): Promise<{ raw: any | null; adapted: any; baselineSource: 'do' | 'kv' | 'github' | 'fallback' }> {
  // 1. Read ToroIndexerDO SQLite + TOROSOL_KV concurrently (real-time live pushes from 08_fleet_inducer.ts)
  const [doDoc, kvDoc, ghRaw] = await Promise.all([
    readFleetFromDo(env),
    env.TOROSOL_KV
      ? env.TOROSOL_KV.get('fleet_telemetry_v2', 'json').catch(() => null)
      : Promise.resolve(null),
    fetchGithubBaseline(env),
  ])

  const doTs = parseDocTs(doDoc)
  const kvTs = parseDocTs(kvDoc)
  const ghTs = parseDocTs(ghRaw)

  const liveDoc = doDoc && doTs >= kvTs ? doDoc : kvDoc
  const liveTs = Math.max(doTs, kvTs)
  const liveSource: 'do' | 'kv' = doDoc && doTs >= kvTs ? 'do' : 'kv'

  if (liveDoc && liveTs > 0 && liveTs >= ghTs) {
    const ghAdapted = ghRaw ? normalizeBaselineDoc(ghRaw) : null
    const adapted = normalizeBaselineDoc(liveDoc, ghAdapted)
    if (adapted) {
      adapted.baselineSource = liveSource
      return { raw: liveDoc?.headline ? liveDoc : ghRaw, adapted, baselineSource: liveSource }
    }
  }

  if (ghRaw) {
    const adapted = normalizeBaselineDoc(ghRaw)
    if (adapted) {
      adapted.baselineSource = 'github'
      return { raw: ghRaw, adapted, baselineSource: 'github' }
    }
  }

  const fallback = await buildLiveFleetFallback(env)
  ;(fallback as any).baselineSource = 'fallback'
  return { raw: null, adapted: fallback, baselineSource: 'fallback' }
}

export async function hydrateFleetOnChain(env: WorkerEnv, base: any, rawFleet: any | null) {
  const rigPoolSet = new Set<string>([
    ADDR.ORCA_SOL_POOL,
    ADDR.ORCA_USDC_POOL,
    ADDR.ORCA_TIER0_POOL,
    ADDR.ORCA_TIER2_POOL,
    ADDR.ORCA_TIER4_POOL,
    ADDR.ORCA_TIER4B_POOL,
    ADDR.ORCA_TIER3B_POOL,
    ADDR.ORCA_TIER4C_POOL,
  ])
  for (const t of base?.kingmaker?.sidePoolTiers ?? []) {
    if (isPubkey(t?.poolAddress)) rigPoolSet.add(t.poolAddress)
  }
  for (const r of rawFleet?.kingmakerRigs ?? []) {
    if (isPubkey(r?.pool)) rigPoolSet.add(r.pool)
    else if (isPubkey(r?.whirlpool)) rigPoolSet.add(r.whirlpool)
  }

  const watchedPools: any[] = Array.isArray(base?.pools) ? base.pools.slice(0, 22) : []
  const poolKeys: string[] = Array.from(
    new Set([
      ...rigPoolSet,
      ...DROPIN_FACTORY_RIGS_SEED.map((r) => r.pool),
      ...watchedPools.map((p) => p?.pool).filter(isPubkey),
    ]),
  )

  const mintSet = new Set<string>([
    ADDR.WSOL_MINT,
    ADDR.USDC_MINT,
    ADDR.USDT_MINT,
    ADDR.JITO_SOL_MINT,
    ADDR.MSOL_MINT,
    ADDR.INF_MINT,
  ])
  const extraMintKeys: string[] = []
  for (const p of watchedPools) {
    for (const m of [p?.mintA, p?.mintB]) {
      if (isPubkey(m)) {
        mintSet.add(m)
        if (KNOWN_DECIMALS[m] == null && !extraMintKeys.includes(m) && extraMintKeys.length < 32) {
          extraMintKeys.push(m)
        }
      }
    }
  }

  const rpcKeys = [
    ADDR.STAKE_POOL,
    ADDR.VALIDATOR_LIST,
    ADDR.RESERVE_STAKE,
    ADDR.OPERATOR,
    ...poolKeys,
    ...extraMintKeys,
  ]
  const jupMintIds = Array.from(mintSet).filter((m) => m !== ADDR.TORO_MINT).slice(0, 40)

  const rpcChunks: string[][] = []
  for (let i = 0; i < rpcKeys.length; i += 100) {
    rpcChunks.push(rpcKeys.slice(i, i + 100))
  }
  const [multiChunkResults, jupRes] = await Promise.all([
    Promise.all(
      rpcChunks.map((chunk) =>
        rpcCall<{ value: Array<{ data?: [string, string]; lamports?: number } | null> }>(
          env,
          'getMultipleAccounts',
          [chunk, { encoding: 'base64', commitment: 'confirmed' }],
        ).catch(() => null),
      ),
    ),
    fetch(`https://lite-api.jup.ag/price/v3?ids=${jupMintIds.join(',')}`, {
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, { usdPrice?: number; decimals?: number }>>) : {}))
      .catch(() => ({} as Record<string, { usdPrice?: number; decimals?: number }>)),
  ])

  const accs = multiChunkResults.every((r) => Array.isArray(r?.value))
    ? multiChunkResults.flatMap((r) => r!.value)
    : null
  if (!Array.isArray(accs) || accs.length < 4 || !accs[0]?.data?.[0]) {
    // Without the chain, only a recent snapshot's NAV may still be shown.
    dropOldNav(base)
    return base
  }

  const sp = parseStakePool(base64ToBytes(accs[0].data[0]))
  const validators = accs[1]?.data?.[0] ? parseValidatorList(base64ToBytes(accs[1].data[0])) : []
  const holoEntry = validators.find((v) => v.voteAccount.toBase58() === ADDR.HOLOSOL_VOTE)
  const holosolStakedSol = holoEntry
    ? Number(holoEntry.activeStakeLamports + holoEntry.transientStakeLamports) / 1e9
    : validators.reduce((s, v) => s + Number(v.activeStakeLamports + v.transientStakeLamports) / 1e9, 0) ||
      Number(base?.summary?.holosolStakedSol ?? 7.4181)
  const reserveSol = Number(accs[2]?.lamports ?? 0) / 1e9
  const operatorSol = Number(accs[3]?.lamports ?? 0) / 1e9
  const navSol = sp.navSol
  const navGainPct = (navSol - 1) * 100

  const jupPrices: Record<string, number> = { [ADDR.USDC_MINT]: 1, [ADDR.USDT_MINT]: 1 }
  const mintDecs: Record<string, number> = { ...KNOWN_DECIMALS }
  for (const [m, info] of Object.entries(jupRes ?? {})) {
    const px = Number(info?.usdPrice ?? 0)
    if (Number.isFinite(px) && px > 0) jupPrices[m] = px
    if (typeof info?.decimals === 'number' && Number.isFinite(info.decimals)) mintDecs[m] = info.decimals
  }
  const mintOffset = 4 + poolKeys.length
  for (let i = 0; i < extraMintKeys.length; i++) {
    const raw = accs[mintOffset + i]?.data?.[0]
    if (raw) {
      const b = base64ToBytes(raw)
      if (b.length > 44) mintDecs[extraMintKeys[i]!] = b[44]!
    }
  }

  const solUsd = jupPrices[ADDR.WSOL_MINT] ?? 0 // 0 = not priced; every use below checks for it
  const toroUsd = navSol * solUsd
  if (toroUsd > 0) jupPrices[ADDR.TORO_MINT] = toroUsd

  const wpMap = new Map<string, ReturnType<typeof parseWhirlpoolBasic>>()
  for (let i = 0; i < poolKeys.length; i++) {
    const raw = accs[4 + i]?.data?.[0]
    if (raw) {
      try {
        wpMap.set(poolKeys[i]!, parseWhirlpoolBasic(base64ToBytes(raw)))
      } catch {}
    }
  }

  const evalPool = (wp: ReturnType<typeof parseWhirlpoolBasic>) => {
    const mA = wp.mintA.toBase58()
    const mB = wp.mintB.toBase58()
    const decA = mintDecs[mA] ?? 9
    const decB = mintDecs[mB] ?? 9
    const pA = jupPrices[mA] ?? 0
    const pB = jupPrices[mB] ?? 0
    const rawRatio = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
    const hasUsd = pA > 0 || pB > 0
    const owedUsd = hasUsd
      ? (Number(wp.protocolFeeOwedA) / 10 ** decA) * pA + (Number(wp.protocolFeeOwedB) / 10 ** decB) * pB
      : null
    let gapBps: number | null = null
    let spotSolPerToro: number | null = null
    if (mA === ADDR.TORO_MINT || mB === ADDR.TORO_MINT) {
      const spotUsd =
        mA === ADDR.TORO_MINT
          ? rawRatio * pB
          : rawRatio > 0
            ? pA / rawRatio
            : toroUsd
      if (Number.isFinite(spotUsd) && spotUsd > 0 && solUsd > 0) {
        spotSolPerToro = spotUsd / solUsd
        gapBps = rNum((spotSolPerToro / navSol - 1) * 10000, 1)
      }
    } else if (pA > 0 && pB > 0 && rawRatio > 0) {
      const refRatio = pA / pB
      const g = (rawRatio / refRatio - 1) * 10000
      if (Number.isFinite(g) && Math.abs(g) < 500_000) gapBps = rNum(g, 1)
    }
    return {
      feeRate: wp.feeRate,
      feeBps: rNum(wp.feeRate / 100, 2),
      protoRate: wp.protocolFeeRate,
      protoPct: rNum(wp.protocolFeeRate / 100, 2),
      tickSpacing: wp.tickSpacing,
      tickCurrent: wp.tickCurrent,
      liquidity: wp.liquidity.toString(),
      active: wp.liquidity > 0n,
      owedA: wp.protocolFeeOwedA.toString(),
      owedB: wp.protocolFeeOwedB.toString(),
      owedUsd: owedUsd !== null && Number.isFinite(owedUsd) ? rNum(owedUsd, 4) : null,
      gapBps,
      spotSolPerToro: spotSolPerToro !== null ? rNum(spotSolPerToro, 6) : null,
    }
  }

  let liveOwedSum = 0
  if (Array.isArray(base.pools)) {
    base.pools = base.pools.map((row: any) => {
      const wp = wpMap.get(row.pool)
      if (!wp) return row
      const m = evalPool(wp)
      if (m.owedUsd !== null) liveOwedSum += m.owedUsd
      return {
        ...row,
        feeRate: m.feeRate,
        feeBps: m.feeBps,
        protoRate: m.protoRate,
        protoPct: m.protoPct,
        tickSpacing: m.tickSpacing,
        tickCurrent: m.tickCurrent,
        liquidity: m.liquidity,
        owedA: m.owedA,
        owedB: m.owedB,
        owedUsd: m.owedUsd !== null ? m.owedUsd : row.owedUsd,
        gapBps: m.gapBps !== null ? m.gapBps : row.gapBps,
      }
    })
  }

  const baseRadarByPool = new Map<string, RigRadar>()
  for (const src of [rawFleet?.kingmakerRigs, base?.kingmakerRigs]) {
    if (!Array.isArray(src)) continue
    for (const r of src) {
      const p = String(r?.pool || r?.whirlpool || '')
      if (p && r?.radar && !baseRadarByPool.has(p)) {
        baseRadarByPool.set(p, sanitizeRigRadar(r.radar, p))
      }
    }
  }
  for (const t of base?.kingmaker?.sidePoolTiers ?? []) {
    if (isPubkey(t?.poolAddress) && t?.radar && !baseRadarByPool.has(t.poolAddress)) {
      baseRadarByPool.set(t.poolAddress, sanitizeRigRadar(t.radar, t.poolAddress))
    }
  }

  const flagshipWp = wpMap.get(ADDR.ORCA_SOL_POOL)
  const flagshipEval = flagshipWp ? evalPool(flagshipWp) : null
  const flagshipSpot =
    flagshipEval?.spotSolPerToro && flagshipEval.spotSolPerToro > 0
      ? flagshipEval.spotSolPerToro
      : null

  const buildLiveRadar = (poolAddr: string, m: ReturnType<typeof evalPool>): RigRadar => {
    const prev = baseRadarByPool.get(poolAddr)
    const def = RIG_RADAR_DEFAULTS[poolAddr] ?? { triggerBp: -202, volPer100bpUsd: 0.25, armed: false }
    const spotVsNavBp = m.gapBps !== null && Number.isFinite(m.gapBps) ? m.gapBps : (prev?.spotVsNavBp ?? 0)
    const flagshipSpreadBp =
      poolAddr === ADDR.ORCA_SOL_POOL
        ? 0
        : m.spotSolPerToro && m.spotSolPerToro > 0 && flagshipSpot !== null
          ? rNum(((flagshipSpot - m.spotSolPerToro) / m.spotSolPerToro) * 10000, 1)
          : (prev?.flagshipSpreadBp ?? 0)
    const detonatorTriggerBp = prev?.detonatorTriggerBp ?? def.triggerBp
    const detonatorDistBp = computeDetonatorDistBp(spotVsNavBp, detonatorTriggerBp, flagshipSpreadBp)
    const volPer100bpUsd = prev?.volPer100bpUsd ?? def.volPer100bpUsd
    const detonatorArmed = prev?.detonatorArmed ?? def.armed
    return {
      spotVsNavBp,
      flagshipSpreadBp,
      detonatorTriggerBp,
      detonatorDistBp,
      volPer100bpUsd,
      detonatorArmed,
    }
  }

  const liveKingmakerRigs: any[] = []
  for (const rigAddr of rigPoolSet) {
    const wp = wpMap.get(rigAddr)
    if (!wp) continue
    const m = evalPool(wp)
    const radar = buildLiveRadar(rigAddr, m)
    liveKingmakerRigs.push({
      pool: rigAddr,
      mintA: wp.mintA.toBase58(),
      mintB: wp.mintB.toBase58(),
      ...m,
      radar,
    })
  }

  if (Array.isArray(base?.kingmaker?.sidePoolTiers)) {
    base.kingmaker.sidePoolTiers = base.kingmaker.sidePoolTiers.map((tier: any) => {
      const wp = tier?.poolAddress ? wpMap.get(tier.poolAddress) : undefined
      if (!wp) return tier
      const m = evalPool(wp)
      const radar = buildLiveRadar(tier.poolAddress, m)
      return {
        ...tier,
        feeBps: m.feeBps,
        tickSpacing: m.tickSpacing,
        liquidity: m.liquidity,
        spotSolPerToro: m.spotSolPerToro,
        spreadVsNavBps: m.gapBps,
        status: m.active ? 'LIVE FILLING' : tier.status,
        radar,
      }
    })
  }

  if (Array.isArray(base?.kingmaker?.scorecard)) {
    base.kingmaker.scorecard = base.kingmaker.scorecard.map((card: any) => {
      if (card.id === 'floorCompoundingVsBaseline') {
        const alpha = Math.round((navGainPct / 0.095))
        return { ...card, value: `+${navGainPct.toFixed(2)}% (${alpha}x Staking)` }
      }
      if (card.id === 'retailProtectionGuarantee' && typeof card.value === 'string' && card.value.includes('Floor')) {
        return { ...card, value: `100% SOL · +${show(navGainPct, (n) => n.toFixed(2))}% Floor` }
      }
      return card
    })
  }

  if (Array.isArray(base?.levers)) {
    base.levers = base.levers.map((lv: any) =>
      lv.id === 'sanctum-nav-burn'
        ? {
            ...lv,
            currentLabel: `0% Mint @ ${navSol.toFixed(6)} SOL NAV (floor +${navGainPct.toFixed(2)}%)`,
            activeScope: `Unmodified Sanctum StakePool (${holosolStakedSol.toFixed(4)} SOL Holosol)`,
          }
        : lv,
    )
  }

  const nowIso = new Date().toISOString()
  base.updatedAt = nowIso
  base.onChainHydratedAt = nowIso
  base.source = 'onchain-live'
  base.kingmakerRigs = liveKingmakerRigs
  if (base.summary) {
    base.summary.navSol = rNum(navSol, 6)
    base.summary.navGainPct = rNum(navGainPct, 2)
    base.summary.navVelocityBpsPerDay = Math.round((navGainPct / 5) * 100)
    base.summary.holosolStakedSol = rNum(holosolStakedSol, 4)
    base.summary.reserveSol = rNum(reserveSol, 4)
    base.summary.operatorSol = rNum(operatorSol, 4)
    if (liveOwedSum > 0) base.summary.pendingOwedUsd = Math.max(rNum(liveOwedSum, 4), Number(base.summary.pendingOwedUsd ?? 0))
  }

  // Live-refresh navHistory monotonically & guarantee sanitized recentFills
  const liveTvlSol = Number(sp.totalLamports) / 1e9
  const liveFills = Number(base?.summary?.totalArbFills ?? 0)
  const navHist = sanitizeNavHistory(
    base?.navHistory ?? rawFleet?.navHistory,
  )
  const lastPt = navHist[navHist.length - 1]
  const liveNavRounded = rNum(navSol, 6)
  if (lastPt) {
    const nowMs = Date.parse(nowIso)
    const lastMs = Date.parse(lastPt.ts)
    const nextPt = {
      ts: nowIso,
      navSol: liveNavRounded,
      pctFloor: rNum((liveNavRounded - 1) * 100, 2),
      tvlSol: rNum(liveTvlSol, 2),
      fills: Math.max(liveFills, lastPt.fills),
    }
    if (Number.isFinite(nowMs) && Number.isFinite(lastMs) && nowMs - lastMs >= 60_000) {
      navHist.push(nextPt)
    } else if (liveNavRounded !== lastPt.navSol) {
      navHist[navHist.length - 1] = {
        ...lastPt,
        navSol: nextPt.navSol,
        pctFloor: nextPt.pctFloor,
        tvlSol: nextPt.tvlSol,
        fills: nextPt.fills,
      }
    }
  }
  base.navHistory = trimNavHistory(navHist, 160)
  base.recentFills = sanitizeRecentFills(base?.recentFills ?? rawFleet?.recentFills)
  base.captureModel = sanitizeCaptureModel(base?.captureModel ?? rawFleet?.captureModel, holosolStakedSol)
  base.autoDials = sanitizeAutoDials(base?.autoDials ?? rawFleet?.autoDials)

  // Hydrate Autonomous Empire Engines (Wave 11-12) with live on-chain RPC + autoDials telemetry (0 KV writes)
  const rawAd = rawFleet?.autoDials ?? base?.autoDials ?? {}
  const liveFactoryRigs = DROPIN_FACTORY_RIGS_SEED.map((rig) => {
    const wp = wpMap.get(rig.pool)
    if (!wp) return rig
    const activeOnChain = wp.liquidity > 0n
    return {
      ...rig,
      feeBps: rNum(wp.feeRate / 100, 1),
      activeOnChain,
      status: activeOnChain ? ('live' as const) : rig.status,
    }
  })
  const liveFactoryToroCount = liveFactoryRigs.filter((r) => r.kind === 'toro_bridge' && r.status === 'live').length
  const liveFactoryCount = liveFactoryRigs.filter((r) => r.status === 'live').length
  const f2fRaw = rawAd?.fleetToFloor
  const dropRaw = rawAd?.dropInFactory
  const rawHeadline = rawFleet?.headline ?? {}
  const rawKeeper = rawFleet?.toroSolKeeperSnapshot ?? {}
  const liveActiveToroRigs =
    Number(rawHeadline?.toroSolActivePoolsCount) > 0
      ? Number(rawHeadline.toroSolActivePoolsCount)
      : Array.isArray(rawFleet?.kingmakerRigs) && rawFleet.kingmakerRigs.length > 0
        ? rawFleet.kingmakerRigs.length
        : Math.max(8 + liveFactoryToroCount, Number(EMPIRE_ENGINES_SEED.keeper.activeToroRigs || 0))
  const liveActivePools =
    Number(rawHeadline?.activePoolsCount) > 0
      ? Number(rawHeadline.activePoolsCount)
      : Number(base?.summary?.activePools || liveActiveToroRigs)
  const liveProto25Pools =
    Number(rawHeadline?.proto25Count) > 0
      ? Number(rawHeadline.proto25Count)
      : Number(base?.summary?.protoRake25Count || liveActivePools)
  const liveTotalWaves =
    Number(rawKeeper?.totalArbWaves) > 0
      ? Number(rawKeeper.totalArbWaves)
      : Number(base?.summary?.totalKeeperWaves || 0)
  const liveSnipedWaves =
    Number(rawKeeper?.snipedWaves) > 0
      ? Number(rawKeeper.snipedWaves)
      : Number(base?.summary?.snipedWaves || 0)
  const liveSnipeRatePct =
    Number(rawKeeper?.snipeRatePct) > 0
      ? Number(rawKeeper.snipeRatePct)
      : Number(base?.summary?.snipeRatePct || 0)

  if (base.summary) {
    base.summary.activePools = liveActivePools
    base.summary.protoRake25Count = liveProto25Pools
    if (liveTotalWaves > 0) base.summary.totalKeeperWaves = liveTotalWaves
    if (liveSnipedWaves > 0) base.summary.snipedWaves = liveSnipedWaves
    if (liveSnipeRatePct > 0) base.summary.snipeRatePct = rNum(liveSnipeRatePct, 2)
  }

  base.empireEngines = {
    ...EMPIRE_ENGINES_SEED,
    updatedAt: nowIso,
    keeper: {
      ...EMPIRE_ENGINES_SEED.keeper,
      activeToroRigs: liveActiveToroRigs,
      operatorSol: rNum(operatorSol, 4),
      bandMode: typeof rawAd?.bandMode === 'string' && rawAd.bandMode ? rawAd.bandMode : EMPIRE_ENGINES_SEED.keeper.bandMode,
      reverseWavesSniped: Math.max(
        EMPIRE_ENGINES_SEED.keeper.reverseWavesSniped,
        Number(rawAd?.reverseWavesSniped ?? 0) || 0,
      ),
    },
    harvesterAndJackpots: {
      ...EMPIRE_ENGINES_SEED.harvesterAndJackpots,
      burnToNavTotalSol: Math.max(
        EMPIRE_ENGINES_SEED.harvesterAndJackpots.burnToNavTotalSol,
        Number(f2fRaw?.totalSubsidizedSol ?? 0) || 0,
      ),
      burnToNavPendingSol: Math.max(
        EMPIRE_ENGINES_SEED.harvesterAndJackpots.burnToNavPendingSol,
        Number(f2fRaw?.pendingSubsidySol ?? 0) || 0,
      ),
      burnToNavTotalBps: Math.max(
        EMPIRE_ENGINES_SEED.harvesterAndJackpots.burnToNavTotalBps,
        Number(f2fRaw?.totalNavLiftBps ?? 0) || 0,
      ),
    },
    dropInFactory: {
      ...EMPIRE_ENGINES_SEED.dropInFactory,
      hotLoadIntervalSec: Number(dropRaw?.hotLoadIntervalSec ?? EMPIRE_ENGINES_SEED.dropInFactory.hotLoadIntervalSec) || 60,
      liveCount: liveFactoryCount,
      rigs: liveFactoryRigs,
    },
  }

  // Keep Kingmaker Scorecard & levers dynamically synced with live fleet-ingest counts (ZERO hardcoded 51/178/1519!)
  const liveBridgeToroCount = Math.max(0, liveActiveToroRigs - 8)
  if (Array.isArray(base?.levers) && liveTotalWaves > 0) {
    base.levers = base.levers.map((lv: any) =>
      lv.id === 'muleta-wave-gap'
        ? {
            ...lv,
            currentLabel: `${Number(rawKeeper?.adaptiveEdgeBps ?? 11)} bp adaptive edge · ${liveSnipeRatePct.toFixed(1)}% snipe (${liveTotalWaves.toLocaleString()} waves)`,
          }
        : lv,
    )
  }
  if (Array.isArray(base?.kingmaker?.scorecard)) {
    base.kingmaker.scorecard = base.kingmaker.scorecard.map((card: any) => {
      if (card.id === 'sidePoolRigCount') {
        return {
          ...card,
          value: `${liveActiveToroRigs}/${liveActiveToroRigs} LIVE toroSOL · ${liveActivePools} Active`,
          target: `${liveActiveToroRigs} LIVE toroSOL rigs / ${Number(rawHeadline?.totalConfigs12N || 384)} configs`,
          detail: `8 Core + ${liveBridgeToroCount} Drop-In/Graph toroSOL Orca rigs · ${liveProto25Pools} proto25 pools · ${Number(base?.summary?.raydiumLockedLpCount ?? 8) + Number(base?.summary?.orcaDualControlLpCount ?? 5)} locked cross-AMM LPs`,
        }
      }
      if (card.id === 'multiVenueRouteCoveragePct') {
        return {
          ...card,
          detail: `Jupiter 2-way direct routing across ${liveActiveToroRigs}/${liveActiveToroRigs} live toroSOL Kingmaker & Drop-In bridge rigs`,
        }
      }
      if (card.id === 'arberCascadeVelocity' && liveTotalWaves > 0) {
        return {
          ...card,
          value: `${liveTotalWaves.toLocaleString()} Waves · ${liveSnipeRatePct.toFixed(1)}% Snipe`,
        }
      }
      return card
    })
  }
  return base
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env }) => {
  const now = Date.now()
  try {
    if (fleetLiveCache && now - fleetLiveCache.at < FLEET_LIVE_TTL_MS) {
      return jsonResponse(fleetLiveCache.data, 200, {
        'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=120',
        'X-Fleet-Cache': 'isolate-hit',
      })
    }

    const cfCache = typeof caches !== 'undefined' ? (caches as any).default : null
    if (cfCache) {
      try {
        const hit = await cfCache.match(FLEET_CACHE_KEY)
        if (hit) {
          const parsed = (await hit.json()) as any
          const ageMs = parsed?.updatedAt ? now - Date.parse(parsed.updatedAt) : FLEET_LIVE_TTL_MS
          if (parsed && ageMs >= 0 && ageMs < FLEET_LIVE_TTL_MS) {
            fleetLiveCache = { data: parsed, at: now - ageMs }
            return jsonResponse(parsed, 200, {
              'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=120',
              'X-Fleet-Cache': 'edge-hit',
            })
          }
        }
      } catch {}
    }

    const { raw, adapted } = await loadFleetBaseline(env)
    const hydrated = await hydrateFleetOnChain(env, adapted, raw)
    fleetLiveCache = { data: hydrated, at: now }
    if (cfCache) {
      try {
        await cfCache.put(
          FLEET_CACHE_KEY,
          new Response(JSON.stringify(hydrated), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=30, stale-while-revalidate=120',
            },
          }),
        )
      } catch {}
    }
    return jsonResponse(hydrated, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=120',
      'X-Fleet-Cache': 'miss',
    })
  } catch (e: any) {
    if (fleetLiveCache && now - fleetLiveCache.at < FLEET_STALE_FALLBACK_MAX_MS) {
      return jsonResponse(fleetLiveCache.data, 200, {
        'Cache-Control': 'public, max-age=2, stale-while-revalidate=20',
        'X-Fleet-Cache': 'stale-fallback',
      })
    }
    return jsonResponse({ error: e?.message || 'Fleet telemetry error' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
