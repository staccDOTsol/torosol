import { resetGamesCatalogCacheForTest } from '../functions/api/x402-games'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'bun:test'
import worker, { type Env } from '../src/worker'
import {
  ADDR,
  bytesToBase64,
  resetRpcCircuitBreakersForTest,
  writeU64LE,
} from '../functions/api/_shared'
import {
  calcBurnFloorLiftBps,
  calcBuyRedeemHurdleBps,
  calcMintSellHurdleBps,
  calcT22BreakEvenMult,
  computeBoundedKelly,
  LEAN_FORMAL_PROOFS,
  resetGamesEngineCacheForTest,
  STARSWAR_PROGRAM_ID,
} from '../functions/api/_gamesEngine'
import {
  HOLOSOL_ARENA_URL,
  HOLOSOL_WARES_URL,
  resetX402StateForTest,
  selectWaresParlay,
  X402_CLAIM_URL,
  X402_PAYMENT_REQUIRED_MAX_BYTES,
  X402_TREASURY_SOLANA,
  X402_TREASURY_USDC_ATA,
} from '../functions/api/_x402'
import { MCP_TOOLS } from '../functions/api/mcp'
import { BLENDER_ACCOUNT_DISC } from '../functions/api/blender'
import { PublicKey } from '../functions/api/_sol'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_KERNEL_PROGRAM_ID,
  BLENDER_MAINNET_ACCOUNTS,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
} from '../src/lib/blenderInteropMath'

function makeZeroKvEnv(): Env & { kvWrites: () => number } {
  let writes = 0
  const forbiddenKv = {
    get: async () => null,
    put: async () => {
      writes++
      throw new Error('FORBIDDEN: KV write detected')
    },
    delete: async () => {
      writes++
      throw new Error('FORBIDDEN: KV delete detected')
    },
  } as unknown as KVNamespace
  return {
    PUBLIC_ORIGIN: 'https://torosol.fun',
    TOROSOL_KV: forbiddenKv,
    ASSETS: {
      fetch: async () =>
        new Response('<!doctype html><html><head></head><body>spa</body></html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
    } as unknown as Fetcher,
    kvWrites: () => writes,
  }
}

function makeCtx(): ExecutionContext {
  return { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
}

function writeU16(buf: Uint8Array, off: number, val: number) {
  buf[off] = val & 0xff
  buf[off + 1] = (val >> 8) & 0xff
}

function writeU32(buf: Uint8Array, off: number, val: number) {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setUint32(off, val, true)
}

function writeI32(buf: Uint8Array, off: number, val: number) {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setInt32(off, val, true)
}

function writeU64(buf: Uint8Array, off: number, val: bigint) {
  buf.set(writeU64LE(val), off)
}

function writeU128(buf: Uint8Array, off: number, val: bigint) {
  writeU64(buf, off, val & 0xffffffffffffffffn)
  writeU64(buf, off + 8, val >> 64n)
}

function makeSyntheticStakePoolBytes(args: {
  totalLamports: bigint
  poolTokenSupply: bigint
  lastUpdateEpoch: bigint
  solWithdrawalFeeNum?: bigint
  solWithdrawalFeeDen?: bigint
}): Uint8Array {
  const b = new Uint8Array(611)
  b[0] = 1 // AccountType::StakePool
  b.set(new PublicKey(ADDR.VALIDATOR_LIST).toBytes(), 98)
  b.set(new PublicKey(ADDR.RESERVE_STAKE).toBytes(), 130)
  b.set(new PublicKey(ADDR.TORO_MINT).toBytes(), 162)
  b.set(new PublicKey(ADDR.MANAGER_FEE_ATA).toBytes(), 194)
  writeU64(b, 258, args.totalLamports)
  writeU64(b, 266, args.poolTokenSupply)
  writeU64(b, 274, args.lastUpdateEpoch)
  // Exact parseStakePoolFees layout:
  // epochFee @ 330 (16B), nextEpochFee @ 346 (1B=0), prefDep @ 347 (1B=0), prefWdr @ 348 (1B=0)
  // stakeDepositFee @ 349 (16B), stakeWithdrawalFee @ 365 (16B), nextStakeWdr @ 381 (1B=0),
  // stakeRef @ 382 (1B=0), solDepAuth @ 383 (1B=0), solDepositFee @ 384 (16B),
  // solRef @ 400 (1B=0), solWdrAuth @ 401 (1B=0), solWithdrawalFee @ 402 (16B)
  writeU64(b, 330, 100n)
  writeU64(b, 338, 0n)
  writeU64(b, 349, 10000n)
  writeU64(b, 357, 0n)
  writeU64(b, 365, args.solWithdrawalFeeDen ?? 10000n)
  writeU64(b, 373, args.solWithdrawalFeeNum ?? 15n)
  writeU64(b, 384, 10000n)
  writeU64(b, 392, 0n)
  writeU64(b, 402, args.solWithdrawalFeeDen ?? 10000n)
  writeU64(b, 410, args.solWithdrawalFeeNum ?? 15n)
  return b
}

function makeSyntheticT22MintBytes(args: {
  supply: bigint
  feeBps: number
  withheldInMint?: bigint
}): Uint8Array {
  const b = new Uint8Array(280)
  writeU64(b, 36, args.supply)
  b[44] = 9
  b[45] = 1
  b[165] = 1 // Mint account type
  writeU16(b, 166, 1) // TransferFeeConfig
  writeU16(b, 168, 108)
  const base = 170
  writeU64(b, base + 64, args.withheldInMint ?? 0n)
  writeU64(b, base + 72, 1095n) // older epoch
  writeU16(b, base + 88, 200)
  writeU64(b, base + 90, 1104n) // newer epoch
  writeU16(b, base + 106, args.feeBps)
  return b
}

function makeSyntheticWhirlpoolBytes(args: {
  mintA: string
  mintB: string
  vaultA: string
  vaultB: string
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  liquidity: bigint
  tickCurrent: number
}): Uint8Array {
  const b = new Uint8Array(300)
  writeU16(b, 41, args.tickSpacing)
  writeU16(b, 45, args.feeRate)
  writeU16(b, 47, args.protocolFeeRate)
  writeU128(b, 49, args.liquidity)
  // sqrtPrice = 1.0001^(tick/2) * 2^64
  const sp = Math.pow(1.0001, args.tickCurrent / 2)
  const hi = Math.floor(sp * 4294967296)
  const lo = Math.round((sp * 4294967296 - hi) * 4294967296)
  writeU128(b, 65, (BigInt(hi) << 32n) + BigInt(lo))
  writeI32(b, 81, args.tickCurrent)
  b.set(new PublicKey(args.mintA).toBytes(), 101)
  b.set(new PublicKey(args.vaultA).toBytes(), 133)
  b.set(new PublicKey(args.mintB).toBytes(), 181)
  b.set(new PublicKey(args.vaultB).toBytes(), 213)
  return b
}

function makeSyntheticT22TokenAccountBytes(amount: bigint, withheld: bigint): Uint8Array {
  const b = new Uint8Array(180)
  b.set(new PublicKey(ADDR.TORO_MINT).toBytes(), 0)
  b.set(new PublicKey(ADDR.OPERATOR).toBytes(), 32)
  writeU64(b, 64, amount)
  b[165] = 2 // Account type
  writeU16(b, 166, 2) // TransferFeeAmount
  writeU16(b, 168, 8)
  writeU64(b, 170, withheld)
  return b
}

function makeSyntheticSplTokenBal(amount: bigint): Uint8Array {
  const b = new Uint8Array(72)
  writeU64(b, 64, amount)
  return b
}

function installDeterministicMainnetMock(opts?: {
  orcaLiquidity?: bigint
  orcaTickCurrent?: number
  withheldAtoms?: bigint
  sessionValid?: boolean
  facilitatorAccept?: boolean
  waresOnline?: boolean
}) {
  resetGamesEngineCacheForTest()
  resetX402StateForTest()
  resetRpcCircuitBreakersForTest()
  const origFetch = globalThis.fetch
  const mkPk = (seed: number) => new PublicKey(new Uint8Array(32).fill(seed)).toBase58()
  const vaultA = mkPk(11)
  const vaultB = mkPk(12)
  const vaultC = mkPk(13)
  const vaultD = mkPk(14)
  const withheldAta = mkPk(15)

  const spBytes = makeSyntheticStakePoolBytes({
    totalLamports: 23_656_841_642n,
    poolTokenSupply: 7_201_834_674n,
    lastUpdateEpoch: 1112n,
    solWithdrawalFeeNum: 15n,
    solWithdrawalFeeDen: 10000n,
  })
  const mintBytes = makeSyntheticT22MintBytes({
    supply: 7_201_834_674n,
    feeBps: 500,
    withheldInMint: 0n,
  })
  const solWpBytes = makeSyntheticWhirlpoolBytes({
    mintA: ADDR.WSOL_MINT,
    mintB: ADDR.TORO_MINT,
    vaultA,
    vaultB,
    tickSpacing: 8,
    feeRate: 3000,
    protocolFeeRate: 2500,
    liquidity: opts?.orcaLiquidity ?? 0n,
    tickCurrent: opts?.orcaTickCurrent ?? -12428,
  })
  const usdcWpBytes = makeSyntheticWhirlpoolBytes({
    mintA: ADDR.USDC_MINT,
    mintB: ADDR.TORO_MINT,
    vaultA: vaultC,
    vaultB: vaultD,
    tickSpacing: 8,
    feeRate: 3500,
    protocolFeeRate: 2500,
    liquidity: 0n,
    tickCurrent: 18624,
  })
  const swProgData = new Uint8Array(64)
  writeU32(swProgData, 0, 3)
  writeU64(swProgData, 4, 413754493n)
  const blenderProgData = new Uint8Array(64)
  writeU32(blenderProgData, 0, 3)
  writeU64(blenderProgData, 4, 481080818n)
  const protoV2ProgData = new Uint8Array(64)
  writeU32(protoV2ProgData, 0, 3)
  writeU64(protoV2ProgData, 4, 481081632n)
  const upgLoaderPk = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
  const derivePd = (id: string) => PublicKey.findProgramAddressSync([new PublicKey(id).toBytes()], upgLoaderPk)[0].toBase58()
  const vlBytes = new Uint8Array(12)
  vlBytes[0] = 2
  writeU32(vlBytes, 5, 0)

  // Live Wave 3 sBPFv3 Blender genesis PDAs + Wave 4 toro_protocol v2 + ray-gauges Config PDAs
  const blenderVaultBytes = new Uint8Array(808)
  blenderVaultBytes.set(BLENDER_ACCOUNT_DISC.BlenderVault, 0)
  writeU64(blenderVaultBytes, 8 + 640, 1n) // vaultId = 1
  writeU32(blenderVaultBytes, 8 + 716, 30_000) // targetLeverageBps = 3.0x
  blenderVaultBytes[8 + 786] = 6 // quoteDecimals
  blenderVaultBytes[8 + 787] = 9 // baseDecimals
  blenderVaultBytes[8 + 788] = 9 // shareDecimals
  blenderVaultBytes[8 + 790] = 0 // depositsPaused = false

  const venueMarketBytes = new Uint8Array(464)
  venueMarketBytes.set(BLENDER_ACCOUNT_DISC.VenueMarket, 0)
  writeU64(venueMarketBytes, 8 + 288, 189_588_087n) // oraclePriceE6 = $189.588087
  writeU64(venueMarketBytes, 8 + 296, 189_588_087n) // markPriceE6
  venueMarketBytes[8 + 451] = 9 // baseDecimals
  venueMarketBytes[8 + 452] = 6 // quoteDecimals

  const shortPoolBytes = new Uint8Array(408)
  shortPoolBytes.set(BLENDER_ACCOUNT_DISC.LeveragedShortPool, 0)
  const venueBankBytes = new Uint8Array(208)
  venueBankBytes.set(BLENDER_ACCOUNT_DISC.VenueBank, 0)
  const binaryMarketBytes = new Uint8Array(504)
  binaryMarketBytes.set(BLENDER_ACCOUNT_DISC.BinaryMarket, 0)
  const toroConfigBytes = new Uint8Array(1440)
  toroConfigBytes[0] = 1
  const toroRouterBytes = new Uint8Array(1336)
  toroRouterBytes[0] = 1
  const rayConfigBytes = new Uint8Array(256)
  rayConfigBytes[0] = 1

  const accountMap: Record<string, { data: [string, string]; lamports: number; owner: string; executable?: boolean } | null> = {
    [ADDR.STAKE_POOL]: { data: [bytesToBase64(spBytes), 'base64'], lamports: 5_000_000, owner: ADDR.STAKE_POOL_PROGRAM },
    [ADDR.TORO_MINT]: { data: [bytesToBase64(mintBytes), 'base64'], lamports: 3_548_000, owner: ADDR.TOKEN_2022_PROGRAM },
    [ADDR.RESERVE_STAKE]: { data: ['', 'base64'], lamports: 18_089_871_051, owner: 'Stake11111111111111111111111111111111111111' },
    [ADDR.VALIDATOR_LIST]: { data: [bytesToBase64(vlBytes), 'base64'], lamports: 2_000_000, owner: ADDR.STAKE_POOL_PROGRAM },
    [ADDR.ORCA_SOL_POOL]: { data: [bytesToBase64(solWpBytes), 'base64'], lamports: 5_000_000, owner: ADDR.ORCA_PROGRAM },
    [ADDR.ORCA_USDC_POOL]: { data: [bytesToBase64(usdcWpBytes), 'base64'], lamports: 5_000_000, owner: ADDR.ORCA_PROGRAM },
    [ADDR.TORO_PROTOCOL_PROGRAM_DATA]: null, // 62c8kgj1 CLOSED
    [ADDR.TORO_PROTOCOL_V2_PROGRAM_DATA]: {
      data: [bytesToBase64(protoV2ProgData), 'base64'],
      lamports: 1_972_689_475,
      owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
    },
    [ADDR.TORO_PROTOCOL_V2_CONFIG]: {
      data: [bytesToBase64(toroConfigBytes), 'base64'],
      lamports: 10_917_120,
      owner: ADDR.TORO_PROTOCOL_V2_PROGRAM,
    },
    [ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG]: {
      data: [bytesToBase64(toroRouterBytes), 'base64'],
      lamports: 10_193_280,
      owner: ADDR.TORO_PROTOCOL_V2_PROGRAM,
    },
    [ADDR.RAY_GAUGES_REACTOR_CONFIG]: {
      data: [bytesToBase64(rayConfigBytes), 'base64'],
      lamports: 2_672_640,
      owner: ADDR.RAY_GAUGES_REACTOR_PROGRAM,
    },
    [ADDR.RAY_GAUGES_GAUGE_CONFIG]: {
      data: [bytesToBase64(rayConfigBytes), 'base64'],
      lamports: 2_672_640,
      owner: ADDR.RAY_GAUGES_GAUGE_PROGRAM,
    },
    [derivePd(BLENDER_VAULTS_PROGRAM_ID)]: { data: [bytesToBase64(blenderProgData), 'base64'], lamports: 749_749_875, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' },
    [derivePd(BLENDER_VENUE_PROGRAM_ID)]: { data: [bytesToBase64(blenderProgData), 'base64'], lamports: 585_279_475, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' },
    [derivePd(BLENDER_BINARY_PROGRAM_ID)]: { data: [bytesToBase64(blenderProgData), 'base64'], lamports: 536_848_875, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' },
    [derivePd(BLENDER_KERNEL_PROGRAM_ID)]: { data: [bytesToBase64(blenderProgData), 'base64'], lamports: 8_685_475, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' },
    [BLENDER_MAINNET_ACCOUNTS.vault]: { data: [bytesToBase64(blenderVaultBytes), 'base64'], lamports: 6_519_360, owner: BLENDER_VAULTS_PROGRAM_ID },
    [BLENDER_MAINNET_ACCOUNTS.shortPool]: { data: [bytesToBase64(shortPoolBytes), 'base64'], lamports: 3_735_360, owner: BLENDER_VAULTS_PROGRAM_ID },
    [BLENDER_MAINNET_ACCOUNTS.venueMarket]: { data: [bytesToBase64(venueMarketBytes), 'base64'], lamports: 4_125_120, owner: BLENDER_VENUE_PROGRAM_ID },
    [BLENDER_MAINNET_ACCOUNTS.venueBank]: { data: [bytesToBase64(venueBankBytes), 'base64'], lamports: 2_343_360, owner: BLENDER_VENUE_PROGRAM_ID },
    [BLENDER_MAINNET_ACCOUNTS.binaryMarket]: { data: [bytesToBase64(binaryMarketBytes), 'base64'], lamports: 4_403_520, owner: BLENDER_BINARY_PROGRAM_ID },
    [STARSWAR_PROGRAM_ID]: {
      data: ['', 'base64'],
      lamports: 47_307_207,
      owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
      executable: true,
    },
    '27fv9VozmthWDyeGEfEsQwsicA6ZNmh9bwTcWGyA6anx': {
      data: [bytesToBase64(swProgData), 'base64'],
      lamports: 3_015_162_480,
      owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
    },
    [vaultA]: { data: [bytesToBase64(makeSyntheticSplTokenBal(opts?.orcaLiquidity ? 20_000_000_000n : 590_621n)), 'base64'], lamports: 2_039_280, owner: ADDR.TOKEN_PROGRAM },
    [vaultB]: { data: [bytesToBase64(makeSyntheticSplTokenBal(opts?.orcaLiquidity ? 6_000_000_000n : 73_808n)), 'base64'], lamports: 2_039_280, owner: ADDR.TOKEN_2022_PROGRAM },
    [vaultC]: { data: [bytesToBase64(makeSyntheticSplTokenBal(35n)), 'base64'], lamports: 2_039_280, owner: ADDR.TOKEN_PROGRAM },
    [vaultD]: { data: [bytesToBase64(makeSyntheticSplTokenBal(80n)), 'base64'], lamports: 2_039_280, owner: ADDR.TOKEN_2022_PROGRAM },
  }

  ;(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('holosol.xyz/api/x402/wares.json')) {
      if (opts?.waresOnline) {
        return new Response(
          JSON.stringify({
            arena: HOLOSOL_ARENA_URL,
            claim: X402_CLAIM_URL,
            proxy: 'curl -fsSL https://holosol.xyz/proxy.mjs | node',
            mcp: ['https://holosol.xyz/mcp', 'https://torosol.fun/mcp', 'https://ftl.holosol.xyz/mcp'],
            topEvHeader: 'ftl:fee-sniper=42%APR;torosol:nav=3.2848SOL',
            activeGames: [
              {
                gameId: 'ftl:fee-sniper',
                product: 'ftl.holosol.xyz',
                playableNow: true,
                expectedValueBps: 42,
                netAprPct: 42,
                x402Endpoint: 'https://ftl.holosol.xyz/api/x402/game/fee-sniper',
                verifyCurl: 'curl -s https://ftl.holosol.xyz/api/x402/games',
                activeGameState: { topPoolFeeApr: 42 },
                equilibrium: { strategy: 'SNIPE_HIGH_VELOCITY_FEE_POOL' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not warmed', { status: 404 })
    }
    if (url.includes('holosol.xyz/s/')) {
      if (opts?.sessionValid && url.includes('hs_valid_session_token_999')) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { 'solana-core': '2.2.0' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ error: 'Session unknown' }), { status: 402 })
    }
    if (url.includes('/verify') || url.includes('/settle')) {
      if (opts?.facilitatorAccept) {
        return new Response(
          JSON.stringify(url.includes('/verify') ? { isValid: true } : { success: true, transaction: '5MockSettledSig11111111111111111111111111111' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ isValid: false, invalidReason: 'invalid_signature' }), { status: 200 })
    }
    if (url.includes('coinbase') || url.includes('dexscreener') || url.includes('jup.ag') || url.includes('geckoterminal')) {
      if (url.includes('coinbase')) {
        return new Response(JSON.stringify({ data: { amount: '57.70' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ pairs: [], data: {} }), { status: 200 })
    }
    // JSON-RPC mock
    const body = JSON.parse(String(init?.body || '{}'))
    const method = body.method
    if (method === 'getEpochInfo') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { epoch: 1113, absoluteSlot: 481051999, slotIndex: 235000, slotsInEpoch: 432000 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'getAccountInfo') {
      const key: string = body.params?.[0] ?? ''
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 481051999 }, value: accountMap[key] ?? null },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'getMinimumBalanceForRentExemption') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 2_282_880 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (method === 'getMultipleAccounts') {
      const keys: string[] = body.params?.[0] ?? []
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 481051999 }, value: keys.map((k) => accountMap[k] ?? null) },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'getProgramAccounts') {
      const prog = body.params?.[0]
      if (prog === ADDR.TOKEN_2022_PROGRAM) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: [
              {
                pubkey: withheldAta,
                account: {
                  data: [bytesToBase64(makeSyntheticT22TokenAccountBytes(500_000_000n, opts?.withheldAtoms ?? 70_101n)), 'base64'],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (method === 'getSignaturesForAddress') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: [
            { signature: '5iH5iP38jS3p8KHDnzSozojv8jqebM8Y18fwcfuN9imWzz9FhPC1aWoM7i1uhT6iCb6RcLsTzwGbyKrbVt3PcKMR', err: null },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'getLatestBlockhash') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: { blockhash: '11111111111111111111111111111111' } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'simulateTransaction') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { value: { err: null, unitsConsumed: 42150, logs: ['Program log: success'], accounts: [{ lamports: 999_990_000 }] } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (method === 'getBalance') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: 1_000_000_000 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  return () => {
    globalThis.fetch = origFetch
    resetGamesEngineCacheForTest()
    resetX402StateForTest()
    resetRpcCircuitBreakersForTest()
  }
}

describe('torosol.fun holosol.game.v1 Verifiable x402 Games, Parlay Wares & Discoverability++', () => {
  test('1. Pure math formulas & Lean 4.36 SHA-256 hashes match files on disk bit-for-bit', () => {
    // T22 break-even multiplier: 500bp -> 10000/9500 = 1.0526315...
    expect(calcT22BreakEvenMult(500)).toBeCloseTo(10000 / 9500, 8)
    // Mint-sell hurdle at 500bp T22 + 30bp Orca + 0bp deposit = (1/(0.95*0.997) - 1)*10000 = 557.989758... bps
    expect(calcMintSellHurdleBps(500, 30, 0)).toBeCloseTo((1 / (0.95 * 0.997) - 1) * 10000, 4)
    // Buy-redeem hurdle at 200bp T22 + 15bp withdraw + 2bp pool
    expect(calcBuyRedeemHurdleBps(200, 15, 2)).toBeCloseTo((1 - 0.98 * 0.9985 * 0.9998) * 10000, 4)
    // Burn lift bps: 0.000070101 / (7.201834674 - 0.000070101) * 10000
    expect(calcBurnFloorLiftBps(0.000070101, 7.201834674)).toBeCloseTo(0.09734, 4)
    // Kelly returns strictly 0 for <= 0 EV
    expect(computeBoundedKelly({ expectedEdgeBps: -10, maxLossBps: 15, maxRiskBps: 100 }).riskCappedFraction).toBe(0)
    expect(computeBoundedKelly({ expectedEdgeBps: 0, maxLossBps: 15, maxRiskBps: 100 }).riskCappedFraction).toBe(0)
    // Kelly caps strictly at maxRiskBps / maxLossBps
    const posK = computeBoundedKelly({ expectedEdgeBps: 200, maxLossBps: 200, maxRiskBps: 50 })
    expect(posK.riskCappedFraction).toBeLessThanOrEqual(0.25)

    // Verify all Lean 4.36 file SHA-256 hashes against repo disk files
    const repoRoot = path.resolve(import.meta.dir, '../..')
    for (const entry of LEAN_FORMAL_PROOFS) {
      const fullPath = path.join(repoRoot, entry.file)
      expect(fs.existsSync(fullPath)).toBe(true)
      const digest = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex')
      expect(digest).toBe(entry.sha256)
    }
  })

  test('2b. the cacheable catalog is identical for every caller; fresh reads never are, also when upstream is down', async () => {
    resetGamesCatalogCacheForTest()
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()
      const get = (headers: Record<string, string> = {}, query = '', e = env) =>
        worker.fetch(new Request(`https://torosol.fun/api/x402/games${query}`, { headers }), e, makeCtx())
      await (await get()).text() // fill the cache
      const plain = await get()
      const body = await plain.text()
      expect(body).not.toMatch(/rebuildToken|session_token/i)
      expect(plain.headers.get('Set-Cookie')).toBeNull()
      for (const h of [
        { Accept: 'text/markdown' }, { Origin: 'https://example.com' }, { Cookie: 'a=b' }, { Authorization: 'Bearer x' },
        { 'X-Holosol-Session': 'x' }, { 'X-Holosol-Probe': '1' }, { 'X-Holosol-Caller': 'stacc-fleet' }, { 'PAYMENT-SIGNATURE': 'x' },
      ] as Array<Record<string, string>>) {
        const r = await get(h)
        expect(r.headers.get('Cache-Control')).toBe('public, max-age=60, stale-while-revalidate=300')
        expect(await r.text()).toBe(body)
      }
      const fresh = await get({}, '?fresh=1')
      expect(fresh.status).toBe(200)
      expect(fresh.headers.get('Cache-Control')).toBe('no-store')
      // With a fleet token set, a caller without it gets the ordinary cached catalog.
      const guarded = await get({}, '?fresh=1', { ...env, HOLOSOL_FLEET_TOKEN: 'test-token' } as any)
      expect(guarded.headers.get('X-Catalog-Cache')).toBe('HIT')
      globalThis.fetch = (async () => { throw new Error('down') }) as any
      const failed = await get({}, '?fresh=1')
      expect(failed.headers.get('Cache-Control')).toBe('no-store')
    } finally {
      restore()
      resetGamesCatalogCacheForTest()
    }
  }, 30_000)

  test('2. GET /api/x402/games returns FREE 200 holosol.game.v1 with all 7 games, honest math, activeGameState, equilibrium, verifyCurl & 0 KV writes', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()
      const res = await worker.fetch(new Request('https://torosol.fun/api/x402/games'), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
      // 8b955f3 made the free catalog publicly cacheable for 60 s to cut Worker cost.
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=60, stale-while-revalidate=300')
      expect(res.headers.get('X-Catalog-Cache')).toMatch(/^(HIT|MISS|STALE)$/)
      expect(res.headers.get('X-Holosol-Arena')).toBe(HOLOSOL_ARENA_URL)
      expect(res.headers.get('X-Holosol-Wares')).toBe(HOLOSOL_WARES_URL)
      expect(res.headers.get('X-Holosol-Top-EV')).toContain('torosol:nav=')
      expect(res.headers.get('Link')).toContain('rel="payment"')
      expect(res.headers.get('Link')).toContain('rel="mcp"')
      expect(res.headers.get('Link')).toContain('rel="llms"')

      const text = await res.text()
      expect(text).not.toMatch(/[\u2014\u2013]/)
      expect(text.toLowerCase()).not.toContain('vercel.app')
      expect(text.toLowerCase()).not.toContain('fomox' + '402')
      expect(text).not.toContain('GezJEs' + 'AB')
      const body = JSON.parse(text)

      expect(body.schema).toBe('holosol.game.v1')
      expect(body.slot).toBe(481051999)
      expect(body.kvWrites).toBe(0)
      expect(body.summary.navFloorSol).toBeCloseTo(3.284835, 4)
      expect(body.summary.liveTransferFeeBps).toBe(500)
      expect(body.summary.sanctumSolWithdrawalFeeBps).toBe(15)
      expect(body.summary.totalGames).toBe(7)
      expect(body.feedbackLoop).toBeDefined()
      expect(body.feedbackLoop.onchain.slot).toBe(481051999)
      expect(body.feedbackLoop.onchain.toroSolNavSol).toBeCloseTo(3.284835, 4)
      expect(body.feedbackLoop.onchain.hx402Mint).toBe('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')
      expect(body.feedbackLoop.x402.rails).toEqual(['base-usdc', 'solana-usdc'])
      expect(body.feedbackLoop.ui.pulseUrl).toBe('https://holosol.xyz/pulse')

      const ogSvgRes = await worker.fetch(new Request('https://torosol.fun/og.svg'), env, makeCtx())
      expect(ogSvgRes.status).toBe(200)
      expect(ogSvgRes.headers.get('Content-Type')).toContain('image/svg+xml')
      const ogSvg = await ogSvgRes.text()
      expect(ogSvg).toContain('width="1200"')
      expect(ogSvg).toContain('height="630"')
      expect(ogSvg).toContain('3.2848 SOL')
      expect(ogSvg).not.toMatch(/[\u2014\u2013]/)
      expect(body.summary.allFourWave3BlenderLive).toBe(true)
      expect(body.summary.blenderGenesisPdasLive).toBe(5)
      expect(body.summary.toroProtocolV2Live).toBe(true)
      expect(body.summary.toroProtocolV2ConfigInitialized).toBe(true)
      expect(body.summary.toroProtocolV2RouterInitialized).toBe(true)
      expect(body.summary.rayGaugesReactorInitialized).toBe(true)
      expect(body.summary.rayGaugesGaugeInitialized).toBe(true)
      expect(body.summary.toroProtocolV2ProgramId).toBe(ADDR.TORO_PROTOCOL_V2_PROGRAM)
      expect(body.summary.toroProtocolV2DeploySlot).toBe(481081632)
      expect(body.summary.wrapNavPinocchioProgram).toBe(ADDR.WRAP_NAV_PINOCCHIO_PROGRAM)
      expect(body.summary.doublemintV2Program).toBe(ADDR.DOUBLEMINT_V2_PROGRAM)

      const ids = body.games.map((g: any) => g.gameId)
      expect(ids).toEqual([
        'torosol:floor-arb',
        'torosol:burn-crank',
        'torosol:clmm-range',
        'torosol:blender-carry',
        'torosol:kelly-allocator',
        'torosol:starswar-lst-pot',
        'torosol:wrap-forge',
      ])

      for (const g of body.games) {
        expect(g.id).toBe(g.gameId)
        expect(g.endpoint).toBe(g.x402Endpoint)
        expect(g.endpoint).toContain('/api/x402/game/')
        expect(typeof g.formula).toBe('string')
        expect(g.formula.length).toBeGreaterThan(10)
        expect(g.verifyCurl).toContain('curl -s https://holosol.xyz/rpc')
        expect(g.activeGameState).toBeDefined()
        expect(g.activeGameState.navFloorSol).toBeCloseTo(3.284835, 4)
        expect(g.equilibrium).toBeDefined()
        expect(typeof g.equilibrium.strategy).toBe('string')
        expect(g.kelly).toBeDefined()
        expect(typeof g.maxLossBps).toBe('number')
        expect(g.proof.slot).toBe(481051999)
        expect(g.proof.verifyCurl).toContain('curl -s https://holosol.xyz/rpc')
        expect(g.proof.legacyProgramsExcluded).toBe(true)
        expect(g.proof.closedLegacyProgramsTargeted).toEqual([])
        // Never leak closed 62c8kgj1 or retired legacy Blender v1 IDs inside live games[]
        const serializedGame = JSON.stringify(g)
        expect(serializedGame).not.toContain('62c8kgj1')
        for (const retiredId of [
          '8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ',
          '9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7',
          '55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen',
          '2kCbCB4G2DZ4k6fCYTbVPAdAkDizsNgKrpAbQ7B356Xf',
        ]) {
          expect(serializedGame).not.toContain(retiredId)
        }
      }

      // Honest checks: zero Orca liquidity -> floor-arb playableNow=false & EV < 0; Wave 3 sBPFv3 Blender -> LIVE executable!
      const floorArb = body.games.find((g: any) => g.gameId === 'torosol:floor-arb')
      expect(floorArb.playableNow).toBe(false)
      expect(floorArb.expectedValueBps).toBeLessThan(0)

      const blender = body.games.find((g: any) => g.gameId === 'torosol:blender-carry')
      expect(blender.playableNow).toBe(true)
      expect(blender.status).toBe('live')
      expect(blender.metrics.allFourWave3Sbfv3Live).toBe(true)
      expect(blender.metrics.vaultInitialized).toBe(true)
      expect(blender.metrics.initializedGenesisPdaCount).toBe(5)
      expect(blender.metrics.vaultAddress).toBe(BLENDER_MAINNET_ACCOUNTS.vault)
      expect(blender.metrics.venueMarketAddress).toBe(BLENDER_MAINNET_ACCOUNTS.venueMarket)
      expect(blender.metrics.venueOracleUsd).toBeCloseTo(189.588087, 4)
      expect(blender.expectedValueBps).toBe(0)
      expect(blender.proof.onChainAccounts).toContain(BLENDER_VAULTS_PROGRAM_ID)
      expect(blender.proof.onChainAccounts).toContain(BLENDER_MAINNET_ACCOUNTS.vault)

      const starswar = body.games.find((g: any) => g.gameId === 'torosol:starswar-lst-pot')
      expect(starswar.playableNow).toBe(true)
      expect(starswar.metrics.starsWarActivePotSol).toBe(0)

      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('3. Strict 402 guardrails (7 cases), PAYMENT-REQUIRED <= 12 KiB, 2-slot parlay wares, and 3-call free trial monotonicity', async () => {
    const restore = installDeterministicMainnetMock({ sessionValid: true, facilitatorAccept: true, waresOnline: true })
    try {
      const env = makeZeroKvEnv()

      const guardrailCases: Array<{ label: string; req: Request }> = [
        {
          label: 'X-Holosol-Force-402: 1',
          req: new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1', 'CF-Connecting-IP': '10.1.1.1' },
            body: JSON.stringify({ capitalSol: 10, maxRiskBps: 100 }),
          }),
        },
        {
          label: 'empty POST {}',
          req: new Request('https://torosol.fun/api/x402/game/floor-arb', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.1.1.2' },
            body: '{}',
          }),
        },
        {
          label: 'empty bytes',
          req: new Request('https://torosol.fun/api/x402/game/burn-crank', {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '10.1.1.3' },
            body: '',
          }),
        },
        {
          label: 'UA x402scan/1.0',
          req: new Request('https://torosol.fun/api/x402/game/clmm-range', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'x402scan/1.0', 'CF-Connecting-IP': '10.1.1.4' },
            body: JSON.stringify({ capitalSol: 2 }),
          }),
        },
        {
          label: 'UA pay/0.30.0',
          req: new Request('https://torosol.fun/api/x402/game/blender-carry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'pay/0.30.0', 'CF-Connecting-IP': '10.1.1.5' },
            body: JSON.stringify({ mode: 'cash_and_carry' }),
          }),
        },
        {
          label: 'invalid Bearer hs_fake',
          req: new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer hs_fake_token_999999',
              'CF-Connecting-IP': '10.1.1.6',
            },
            body: JSON.stringify({ capitalSol: 5 }),
          }),
        },
        {
          label: 'POST /mcp Force-402',
          req: new Request('https://torosol.fun/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1', 'CF-Connecting-IP': '10.1.1.7' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'torosol_game_kelly_allocator', arguments: { capitalSol: 10 } },
            }),
          }),
        },
      ]

      for (const tc of guardrailCases) {
        const res = await worker.fetch(tc.req, env, makeCtx())
        expect(res.status, tc.label).toBe(402)
        const prHdr = res.headers.get('PAYMENT-REQUIRED') || ''
        expect(prHdr.length, tc.label).toBeGreaterThan(100)
        expect(prHdr.length, tc.label).toBeLessThanOrEqual(X402_PAYMENT_REQUIRED_MAX_BYTES)
        expect(res.headers.get('X-Holosol-Arena'), tc.label).toBe(HOLOSOL_ARENA_URL)
        expect(res.headers.get('X-Holosol-Wares'), tc.label).toBe(HOLOSOL_WARES_URL)
        expect(res.headers.get('X-Holosol-Top-EV'), tc.label).toBeTruthy()

        const decoded = JSON.parse(Buffer.from(prHdr, 'base64').toString('utf8'))
        expect(decoded.x402Version).toBe(2)
        expect(decoded.accepts.length).toBe(5)
        const solAccepts = decoded.accepts.filter((a: any) => a.network === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')
        const evmAccepts = decoded.accepts.filter((a: any) => a.network === 'eip155:8453')
        const xlayerAccepts = decoded.accepts.filter((a: any) => a.network === 'eip155:196')
        expect(solAccepts.map((a: any) => a.extra.facilitatorName)).toEqual(['PayAI', 'Kobaru', 'Ultravioleta'])
        for (const a of solAccepts) {
          expect(a.payTo).toBe(X402_TREASURY_SOLANA)
          expect(a.extra.payToAta).toBe(X402_TREASURY_USDC_ATA)
        }
        expect(evmAccepts.length).toBe(1)
        expect(evmAccepts[0].payTo).toBe('0x8A193833B5a78dB53E70e3a4a4f9bbb5975F3FC1')
        expect(evmAccepts[0].extra.name).toBe('USD Coin')
        expect(evmAccepts[0].extra.version).toBe('2')
        expect(xlayerAccepts.length).toBe(1)
        expect(xlayerAccepts[0].asset).toBe('0x779Ded0c9e1022225f8E0630b35a9b54bE713736')
        expect(xlayerAccepts[0].payTo).toBe('0x8A193833B5a78dB53E70e3a4a4f9bbb5975F3FC1')
        expect(res.headers.get('WWW-Authenticate')).toBeNull()

        const body = (await res.json()) as any
        expect(body.error.zeroSdkClaimEndpoint).toBe(X402_CLAIM_URL)
        expect(body.feedbackLoop).toBeDefined()
        expect(body.feedbackLoop.onchain.hx402Mint).toBe('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')
        expect(body.feedbackLoop.x402.rails).toEqual(['base-usdc', 'solana-usdc'])
        expect(body.feedbackLoop.ui.pulseUrl).toBe('https://holosol.xyz/pulse')
        expect(body.wares).toBeDefined()
        expect(body.wares.parlay).toBeDefined()
        expect(body.wares.parlay.relevant.gameId).toBeTruthy()
        expect(body.wares.parlay.spotlight.gameId).toBeTruthy()
        expect(body.wares.parlay.spotlight.gameId).not.toBe(body.wares.parlay.relevant.gameId)
        expect(body.wares.parlay.spotlight.selectedReason).toBe('timeweighted_ev_draw')
      }

      // 3-call first-contact free trial monotonically across REST + MCP for a clean IP
      const trialIp = '198.51.100.77'
      const c1 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': trialIp },
          body: JSON.stringify({ capitalSol: 10, maxRiskBps: 100 }),
        }),
        env,
        makeCtx(),
      )
      expect(c1.status).toBe(200)
      expect(c1.headers.get('X-Torosol-Trial')).toBe('active')
      expect(c1.headers.get('X-Torosol-Trial-Remaining')).toBe('2')

      const c2 = await worker.fetch(
        new Request('https://torosol.fun/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': trialIp },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'torosol_starswar_lst_pot', arguments: { capitalSol: 5 } },
          }),
        }),
        env,
        makeCtx(),
      )
      expect(c2.status).toBe(200)
      expect(c2.headers.get('X-Torosol-Trial-Remaining')).toBe('1')
      const c2Json = (await c2.json()) as any
      expect(c2Json.result.isError).toBe(false)
      expect(c2Json.result.content.length).toBe(2)
      expect(c2Json.result.content[1].text).toContain(HOLOSOL_ARENA_URL)

      const c3 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/burn-crank', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': trialIp },
          body: JSON.stringify({ holderSol: 20, payer: ADDR.OPERATOR }),
        }),
        env,
        makeCtx(),
      )
      expect(c3.status).toBe(200)
      expect(c3.headers.get('X-Torosol-Trial-Remaining')).toBe('0')
      const c3Json = (await c3.json()) as any
      expect(c3Json.unsignedTx).toBeDefined()
      expect(c3Json.unsignedTx.txVersion).toBe('v0')
      expect(c3Json.unsignedTx.simulation.ok).toBe(true)
      expect(c3Json.unsignedTx.programsTargeted).not.toContain(ADDR.TORO_PROTOCOL_PROGRAM)

      // 4th call from same IP without payment -> strictly 402!
      const c4 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/clmm-range', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': trialIp },
          body: JSON.stringify({ capitalSol: 2 }),
        }),
        env,
        makeCtx(),
      )
      expect(c4.status).toBe(402)

      // Valid X-Holosol-Session unlocks 200 even after trial exhausted!
      const c5 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/clmm-range', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': trialIp,
            'X-Holosol-Session': 'hs_valid_session_token_999',
          },
          body: JSON.stringify({ capitalSol: 2 }),
        }),
        env,
        makeCtx(),
      )
      expect(c5.status).toBe(200)
      expect(c5.headers.get('X-Torosol-Auth')).toBe('holosol-session')

      // Valid x402 PAYMENT-SIGNATURE unlocks 200 + PAYMENT-RESPONSE header!
      const fakeValidPay = Buffer.from(JSON.stringify({ x402Version: 2, payload: { transaction: 'mock' } })).toString('base64')
      const c6 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/floor-arb', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': trialIp,
            'PAYMENT-SIGNATURE': fakeValidPay,
          },
          body: JSON.stringify({ tradeSol: 1 }),
        }),
        env,
        makeCtx(),
      )
      expect(c6.status).toBe(200)
      expect(c6.headers.get('PAYMENT-RESPONSE')).toBeTruthy()
      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('4. Discoverability++ parity: /.well-known/x402(.json), /openapi.json, /swagger.json, agent-card, llms.txt, MCP tools, 404/405 wares', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()

      for (const specPath of ['/openapi.json', '/swagger.json']) {
        const res = await worker.fetch(new Request(`https://torosol.fun${specPath}`), env, makeCtx())
        expect(res.status, specPath).toBe(200)
        const txt = await res.text()
        expect(txt).not.toMatch(/[\u2014\u2013]/)
        const spec = JSON.parse(txt)
        expect(spec.openapi).toBe('3.1.0')
        expect(spec.paths['/api/x402/games']).toBeDefined()
        for (const path of [
          '/api/x402/game/floor-arb',
          '/api/x402/game/burn-crank',
          '/api/x402/game/clmm-range',
          '/api/x402/game/blender-carry',
          '/api/x402/game/kelly-allocator',
          '/api/x402/game/starswar-lst-pot',
          '/api/x402/game/wrap-forge',
          '/api/x402/wrap/trade',
          '/api/x402/wrap/launch',
        ]) {
          const p = spec.paths[path]
          expect(p?.post, path).toBeDefined()
          expect(Array.isArray(p.post.security)).toBe(true)
          expect(p.post.summary.length).toBeLessThanOrEqual(63)
          expect(p.post.responses['402']).toBeDefined()
        }
      }

      const x402Res = await worker.fetch(new Request('https://torosol.fun/.well-known/x402.json'), env, makeCtx())
      expect(x402Res.status).toBe(200)
      const x402Txt = await x402Res.text()
      expect(x402Txt).toContain('https://holosol.xyz/pulse')
      expect(x402Txt).toContain('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')
      const x402 = JSON.parse(x402Txt) as any
      expect(x402.resources.length).toBe(9)
      expect(x402.resources).toContain('https://torosol.fun/api/x402/wrap/trade')
      expect(x402.resources).toContain('https://torosol.fun/api/x402/wrap/launch')
      expect(Array.isArray(x402.accepts)).toBe(true)
      expect(x402.accepts.length).toBe(27)
      expect(x402.accepts.filter((a: any) => a.network === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp').length).toBe(9)
      expect(x402.accepts.filter((a: any) => a.network === 'eip155:8453').length).toBe(9)
      expect(x402.accepts.filter((a: any) => a.network === 'eip155:196').length).toBe(9)
      for (const acc of x402.accepts) {
        expect(acc.scheme).toBe('exact')
        expect(acc.maxAmountRequired).toBeTruthy()
        expect(acc.payTo).toBeTruthy()
        expect(acc.asset).toBeTruthy()
        expect(acc.resource).toContain('https://torosol.fun/api/x402/')
      }
      expect(x402.freeEndpoints).toContain('https://torosol.fun/api/x402/games')
      expect(x402.freeEndpoints).toContain('https://torosol.fun/api/wrap-stream')
      expect(x402.treasury.solana).toBe(X402_TREASURY_SOLANA)
      expect(x402.treasury.usdcAta).toBe(X402_TREASURY_USDC_ATA)

      // Strict A2A Protocol v0.3.0 compliance + fleet cross-links (Pulse + HX402)
      for (const cardPath of ['/.well-known/agent-card.json', '/.well-known/agent.json']) {
        const cardRes = await worker.fetch(new Request(`https://torosol.fun${cardPath}`), env, makeCtx())
        expect(cardRes.status, cardPath).toBe(200)
        const cardTxt = await cardRes.text()
        expect(cardTxt).not.toMatch(/[\u2014\u2013]/)
        expect(cardTxt).toContain('https://holosol.xyz/pulse')
        expect(cardTxt).toContain('HX402')
        expect(cardTxt).toContain('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')
        const card = JSON.parse(cardTxt) as any
        expect(card.protocolVersion).toBe('1.0.0')
        expect(card.preferredTransport).toBe('HTTP+JSON')
        expect(card.securitySchemes?.x402Payment).toBeDefined()
        expect(card.authentication).toBeUndefined()
        const allowedTop = new Set([
          'additionalInterfaces', 'capabilities', 'defaultInputModes', 'defaultOutputModes',
          'description', 'documentationUrl', 'iconUrl', 'name', 'preferredTransport',
          'protocolVersion', 'provider', 'security', 'securitySchemes', 'signatures',
          'skills', 'supportedInterfaces', 'supportsAuthenticatedExtendedCard', 'url', 'version',
        ])
        expect(Object.keys(card).filter((k) => !allowedTop.has(k))).toEqual([])
        expect(Array.isArray(card.capabilities.extensions) && card.capabilities.extensions.length >= 2).toBe(true)
        for (const s of card.skills) {
          expect(Array.isArray(s.tags) && s.tags.length > 0).toBe(true)
        }
      }

      // OpenAPI & llms.txt cross-links
      const oaTxt = await (await worker.fetch(new Request('https://torosol.fun/openapi.json'), env, makeCtx())).text()
      expect(oaTxt).toContain('https://holosol.xyz/pulse')
      expect(oaTxt).toContain('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')
      const llmsTxt = await (await worker.fetch(new Request('https://torosol.fun/llms.txt'), env, makeCtx())).text()
      expect(llmsTxt).toContain('https://holosol.xyz/pulse')
      expect(llmsTxt).toContain('CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D')

      // Official @x402/core@2.34.0 Zod + Base/Solana accepts + Lumiere UA guardrail + A2A v0.3 POST /a2a
      const pr402 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'Lumiere-PayCheck/1.0' },
          body: JSON.stringify({ capitalSol: 5 }),
        }),
        env,
        makeCtx(),
      )
      expect(pr402.status).toBe(402)
      expect(pr402.headers.get('PAYMENT-RESPONSE')).toBeNull()
      const prB64 = pr402.headers.get('PAYMENT-REQUIRED') || ''
      expect(prB64.length).toBeLessThanOrEqual(8_192)
      const prDecoded = JSON.parse(Buffer.from(prB64, 'base64').toString('utf8'))
      expect(prDecoded.resource.tags.length).toBeLessThanOrEqual(5)
      expect(prDecoded.resource.serviceName.length).toBeLessThanOrEqual(32)
      const solAccepts = prDecoded.accepts.filter((a: any) => a.network === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')
      const baseAccepts = prDecoded.accepts.filter((a: any) => a.network === 'eip155:8453')
      expect(solAccepts.length).toBe(3)
      expect(baseAccepts.length).toBe(1)
      expect(baseAccepts[0].asset).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')
      expect(baseAccepts[0].payTo).toBe('0x8A193833B5a78dB53E70e3a4a4f9bbb5975F3FC1')
      expect(baseAccepts[0].extra.name).toBe('USD Coin')
      expect(baseAccepts[0].extra.version).toBe('2')

      for (const a2aPath of ['/a2a', '/']) {
        const a2aRes = await worker.fetch(
          new Request(`https://torosol.fun${a2aPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 'uat-1',
              method: 'message/send',
              params: {
                message: {
                  kind: 'message',
                  role: 'user',
                  messageId: 'm1',
                  parts: [{ kind: 'text', text: 'What is live toroSOL NAV?' }],
                },
              },
            }),
          }),
          env,
          makeCtx(),
        )
        expect(a2aRes.status, a2aPath).toBe(200)
        const a2aJson = (await a2aRes.json()) as any
        expect(a2aJson.jsonrpc).toBe('2.0')
        expect(a2aJson.id).toBe('uat-1')
        expect(a2aJson.result.kind).toBe('task')
        expect(a2aJson.result.status.state).toBe('completed')
        expect(a2aJson.result.status.message.parts[0].text).toContain('https://torosol.fun/api/x402/games')
      }

      const toolNames = MCP_TOOLS.map((t) => t.name)
      for (const reqTool of [
        'torosol_games_scoreboard',
        'torosol_game_floor_arb',
        'torosol_game_burn_crank',
        'torosol_game_clmm_range',
        'torosol_game_blender_carry',
        'torosol_game_kelly_allocator',
        'torosol_starswar_lst_pot',
        'torosol_game_wrap_forge',
      ]) {
        expect(toolNames).toContain(reqTool)
      }

      // 404 & 405 emit wares headers & body
      const r404 = await worker.fetch(new Request('https://torosol.fun/api/does-not-exist'), env, makeCtx())
      expect(r404.status).toBe(404)
      expect(r404.headers.get('X-Holosol-Arena')).toBe(HOLOSOL_ARENA_URL)
      expect(r404.headers.get('X-Holosol-Wares')).toBe(HOLOSOL_WARES_URL)
      expect(r404.headers.get('X-Holosol-Top-EV')).toBeTruthy()
      const j404 = (await r404.json()) as any
      expect(j404.wares).toBeDefined()

      const r405 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', { method: 'GET' }),
        env,
        makeCtx(),
      )
      expect(r405.status).toBe(405)
      expect(r405.headers.get('X-Holosol-Arena')).toBe(HOLOSOL_ARENA_URL)

      // Parlay spotlight rotation check across windows
      const waresSample = {
        arena: HOLOSOL_ARENA_URL,
        wares: HOLOSOL_WARES_URL,
        claim: X402_CLAIM_URL,
        proxy: 'curl -fsSL https://holosol.xyz/proxy.mjs | node',
        mcp: ['https://torosol.fun/mcp'],
        topLiveGames: [],
        activeGames: [
          {
            gameId: 'torosol:clmm-range',
            product: 'torosol.fun',
            playableNow: true,
            expectedValueBps: 5,
            netAprPct: 5,
            x402Endpoint: 'https://torosol.fun/api/x402/game/clmm-range',
            verifyCurl: 'curl -s https://torosol.fun/api/x402/games',
            activeGameState: {},
            equilibrium: {},
          },
          {
            gameId: 'ftl:fee-sniper',
            product: 'ftl.holosol.xyz',
            playableNow: true,
            expectedValueBps: 45,
            netAprPct: 45,
            x402Endpoint: 'https://ftl.holosol.xyz/api/x402/game/fee-sniper',
            verifyCurl: 'curl -s https://ftl.holosol.xyz/api/x402/games',
            activeGameState: {},
            equilibrium: {},
          },
          {
            gameId: 'starswar:early-dividends',
            product: 'starswar.fun',
            playableNow: true,
            expectedValueBps: 30,
            netAprPct: 30,
            x402Endpoint: 'https://starswar.fun/api/x402/game/buy-keys',
            verifyCurl: 'curl -s https://starswar.fun/api/x402/games',
            activeGameState: {},
            equilibrium: {},
          },
        ],
        liveProof: {},
        topEvHeader: 'test',
        source: 'holosol-wares-live' as const,
        fetchedAt: new Date().toISOString(),
      }
      const p1 = selectWaresParlay(waresSample, 'torosol:clmm-range', 1_700_000_000_000)
      expect(p1.relevant.gameId).toBe('torosol:clmm-range')
      expect(p1.spotlight.gameId).not.toBe('torosol:clmm-range')
      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('5. DO atomic trial monotonicity, honest starswar EV=0, RPC -32603 failover, prepare-route 200 readOnly, and blender 200 resilience', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      // Simulate global SQLite DO trial counter surviving memory resets across Cloudflare isolates
      const doStore = new Map<string, { used: number; resetAtMs: number }>()
      const mockDo = {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => ({
          fetch: async (_url: string, init?: RequestInit) => {
            const b = JSON.parse(String(init?.body || '{}')) as { ipHash: string; limit: number; windowMs: number }
            const now = Date.now()
            const cur = doStore.get(b.ipHash)
            if (!cur || cur.resetAtMs <= now) {
              doStore.set(b.ipHash, { used: 1, resetAtMs: now + b.windowMs })
              return new Response(JSON.stringify({ allowed: true, used: 1, remaining: b.limit - 1 }), { status: 200 })
            }
            if (cur.used >= b.limit) {
              return new Response(JSON.stringify({ allowed: false, used: cur.used, remaining: 0 }), { status: 200 })
            }
            cur.used += 1
            return new Response(JSON.stringify({ allowed: true, used: cur.used, remaining: b.limit - cur.used }), { status: 200 })
          },
        }),
      } as unknown as DurableObjectNamespace

      const env: Env & { kvWrites: () => number } = {
        ...makeZeroKvEnv(),
        TORO_INDEXER_DO: mockDo,
      }

      const ip = '203.0.113.42'
      for (const expectedRem of ['2', '1', '0']) {
        // Reset in-memory state between EVERY call to prove DO SQLite maintains monotonicity across isolates!
        resetX402StateForTest()
        const r = await worker.fetch(
          new Request('https://torosol.fun/api/x402/game/starswar-lst-pot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
            body: JSON.stringify({ capitalSol: 5, roundTurnoverSol: 50 }),
          }),
          env,
          makeCtx(),
        )
        expect(r.status).toBe(200)
        expect(r.headers.get('X-Torosol-Trial-Remaining')).toBe(expectedRem)
        const j = (await r.json()) as any
        // Honest EV: never inflate live expectedValueBps from hypothetical roundTurnoverSol!
        expect(j.expectedValueBps).toBe(0)
        expect(j.allocationPlan.scenarioT22BurnFloorLiftBps).toBeGreaterThan(0)
      }

      // 4th call from a fresh isolate must hit strict 402!
      resetX402StateForTest()
      const r4 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ capitalSol: 10 }),
        }),
        env,
        makeCtx(),
      )
      expect(r4.status).toBe(402)

      // Closed-program prepare-route for stacc returns clean HTTP 200 readOnly instead of 400
      const rStacc = await worker.fetch(
        new Request('https://torosol.fun/api/prepare-route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inMint: ADDR.WSOL_MINT,
            outMint: '8DBGSi2e2vW37H1K145i7J1o2aS1Q1A1B1C1D1E1F1G1',
            amount: 0.1,
            quoteOnly: true,
          }),
        }),
        env,
        makeCtx(),
      )
      expect(rStacc.status).toBe(200)
      const staccJson = (await rStacc.json()) as any
      expect(staccJson.readOnly).toBe(true)
      expect(staccJson.reason).toBe('62c8kgj1 closed')

      // Direct SOL -> toroSOL quote via prepare-route uses live Sanctum SP12tWFx (0% NAV, never 62c8kgj1)
      const rMintQ = await worker.fetch(
        new Request('https://torosol.fun/api/prepare-route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inMint: ADDR.WSOL_MINT,
            outMint: ADDR.TORO_MINT,
            amount: 0.5,
            quoteOnly: true,
          }),
        }),
        env,
        makeCtx(),
      )
      expect(rMintQ.status).toBe(200)
      const mintQJson = (await rMintQ.json()) as any
      expect(mintQJson.quote.routeProgram).toBe(ADDR.STAKE_POOL_PROGRAM)
      expect(mintQJson.quote.routeProgram).not.toBe(ADDR.TORO_PROTOCOL_PROGRAM)

      // Direct toroSOL -> SOL quote via prepare-route uses live Sanctum SP12tWFx (never 62c8kgj1)
      const rRedeem = await worker.fetch(
        new Request('https://torosol.fun/api/prepare-route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inMint: ADDR.TORO_MINT,
            outMint: ADDR.WSOL_MINT,
            amount: 0.1,
            quoteOnly: true,
          }),
        }),
        env,
        makeCtx(),
      )
      expect(rRedeem.status).toBe(200)
      const redeemJson = (await rRedeem.json()) as any
      expect(redeemJson.quote.routeProgram).toBe(ADDR.STAKE_POOL_PROGRAM)
      expect(redeemJson.quote.routeProgram).not.toBe(ADDR.TORO_PROTOCOL_PROGRAM)

      // GET /api/blender/discover returns HTTP 200 even if GPA transiently rejects
      const origMockFetch = globalThis.fetch
      ;(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : null
        if (body?.method === 'getProgramAccounts') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Internal JSON-RPC error.' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return origMockFetch(input, init)
      }
      const rBlender = await worker.fetch(new Request('https://torosol.fun/api/blender/discover'), env, makeCtx())
      expect(rBlender.status).toBe(200)

      // Game 7: wrap-forge Force-402 obeys strict <= 8192 B Base+Solana Bazaar v2 & no PAYMENT-RESPONSE
      const rWf402 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/wrap-forge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
          body: JSON.stringify({ underlyingMint: ADDR.TORO_MINT, aggroPreset: 'ponzi-max' }),
        }),
        env,
        makeCtx(),
      )
      expect(rWf402.status).toBe(402)
      expect(rWf402.headers.get('PAYMENT-RESPONSE')).toBeNull()
      expect((rWf402.headers.get('PAYMENT-REQUIRED') || '').length).toBeLessThanOrEqual(8_192)

      // Launchpad Phase 2: /api/wrap-stream?once=1 SSE, /api/prepare-wrap-trade quote, & anti-spoof /api/wrap-announce
      const rStream = await worker.fetch(new Request('https://torosol.fun/api/wrap-stream?once=1'), env, makeCtx())
      expect(rStream.status).toBe(200)
      expect(rStream.headers.get('Content-Type')).toContain('text/event-stream')
      const streamBody = await rStream.text()
      expect(streamBody).toContain('retry: 1500')
      expect(streamBody).toContain('event: snapshot')
      expect(streamBody).toContain('event: tick')

      const rTradeQ = await worker.fetch(
        new Request('https://torosol.fun/api/prepare-wrap-trade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cook', mint: ADDR.TORO_MINT, amount: 1, quoteOnly: true }),
        }),
        env,
        makeCtx(),
      )
      expect(rTradeQ.status).toBe(200)
      const tradeQJson = (await rTradeQ.json()) as any
      expect(tradeQJson.ok).toBe(true)
      expect(tradeQJson.playableNow).toBe(true)
      expect(tradeQJson.quote.netOut).toBeGreaterThan(0)

      const rSpoof = await worker.fetch(
        new Request('https://torosol.fun/api/wrap-announce', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'LAUNCH', wrapVault: 'not-a-valid-pubkey', symbol: 'FAKE' }),
        }),
        env,
        makeCtx(),
      )
      expect(rSpoof.status).toBe(400)
      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('6. /wrap x402 v2 E2E (#1177 + #1183): Verify->Build->Settle, 120s/2x free rebuild grace, wrap-forge coins, and MCP tools', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()
      let verifyCalls = 0
      let settleCalls = 0
      const baseFetch = globalThis.fetch
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (urlStr.includes('facilitator.payai.network/verify')) {
          verifyCalls += 1
          return new Response(JSON.stringify({ isValid: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (urlStr.includes('facilitator.payai.network/settle')) {
          settleCalls += 1
          return new Response(
            JSON.stringify({
              success: true,
              transaction: `sim-settle-tx-${settleCalls}`,
              network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return baseFetch(input as any, init)
      }) as typeof fetch

      const fakePaymentHeader = Buffer.from(
        JSON.stringify({
          x402Version: 2,
          accepted: {
            scheme: 'exact',
            network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
            extra: { facilitator: 'https://facilitator.payai.network' },
          },
          payload: { transaction: 'mock-signed-usdc-tx' },
        }),
      ).toString('base64')

      // 6a. Strict HTTP 402 on BOTH /api/x402/wrap/trade and /api/x402/wrap/launch (header.accepts == body.accepts, PayAI exact 100, bazaar=True)
      for (const path of ['/api/x402/wrap/trade', '/api/x402/wrap/launch']) {
        const r402 = await worker.fetch(
          new Request(`https://torosol.fun${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
            body: JSON.stringify({}),
          }),
          env,
          makeCtx(),
        )
        expect(r402.status, path).toBe(402)
        expect(r402.headers.get('PAYMENT-RESPONSE')).toBeNull()
        const hdrB64 = r402.headers.get('PAYMENT-REQUIRED') || ''
        expect(hdrB64.length, path).toBeGreaterThan(200)
        expect(hdrB64.length, path).toBeLessThanOrEqual(8_192)
        const hdrDecoded = JSON.parse(Buffer.from(hdrB64, 'base64').toString('utf8'))
        const bodyJson = (await r402.json()) as any
        expect(hdrDecoded.accepts).toEqual(bodyJson.accepts)
        const solPayAi = hdrDecoded.accepts.find(
          (a: any) =>
            a.network === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' &&
            a.extra?.facilitator === 'https://facilitator.payai.network',
        )
        const basePayAi = hdrDecoded.accepts.find(
          (a: any) => a.network === 'eip155:8453' && a.extra?.facilitator === 'https://facilitator.payai.network',
        )
        expect(solPayAi?.scheme).toBe('exact')
        expect(solPayAi?.amount).toBe('100')
        expect(basePayAi?.scheme).toBe('exact')
        expect(basePayAi?.amount).toBe('100')
        expect(hdrDecoded.extensions?.bazaar?.info?.output?.example?.expiresAt).toBeTruthy()
        expect(hdrDecoded.extensions?.bazaar?.info?.output?.example?.lastValidBlockHeight).toBeGreaterThan(0)
        expect(hdrDecoded.extensions?.bazaar?.info?.output?.example?.rebuildToken).toBeTruthy()
        expect(hdrDecoded.extensions?.bazaar?.info?.output?.example?.rebuildGrace?.ttlSec).toBe(120)
        expect(hdrDecoded.extensions?.bazaar?.info?.output?.example?.rebuildGrace?.maxFreeRebuilds).toBe(2)
      }

      // 6b. Verify -> Build -> Settle: FAILED build MUST NOT settle (0 /settle calls!)
      const rFailTrade = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'PAYMENT-SIGNATURE': fakePaymentHeader,
          },
          body: JSON.stringify({ action: 'cook', mint: 'not-a-valid-mint', amount: 1 }),
        }),
        env,
        makeCtx(),
      )
      expect(rFailTrade.status).toBe(400)
      const failTradeJson = (await rFailTrade.json()) as any
      expect(failTradeJson.ok).toBe(false)
      expect(failTradeJson.settled).toBe(false)
      expect(failTradeJson.verifyBeforeSettle).toBe(true)
      expect(verifyCalls).toBe(1)
      expect(settleCalls).toBe(0)
      expect(rFailTrade.headers.get('PAYMENT-RESPONSE')).toBeNull()

      const rFailLaunch = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/launch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'PAYMENT-SIGNATURE': fakePaymentHeader,
          },
          body: JSON.stringify({ creator: 'bad-pubkey', symbol: 'xBAD', transferFeeBps: 9999 }),
        }),
        env,
        makeCtx(),
      )
      expect(rFailLaunch.status).toBe(400)
      expect(verifyCalls).toBe(2)
      expect(settleCalls).toBe(0)

      // 6c. Verify -> Build -> Settle: SUCCEEDED build settles ONCE + returns expiresAt, lastValidBlockHeight, rebuildToken
      const tradeReqBody = {
        action: 'cook',
        mint: ADDR.TORO_MINT,
        amount: 1,
        quoteOnly: true,
      }
      const rOkTrade = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'PAYMENT-SIGNATURE': fakePaymentHeader,
          },
          body: JSON.stringify(tradeReqBody),
        }),
        env,
        makeCtx(),
      )
      expect(rOkTrade.status).toBe(200)
      expect(verifyCalls).toBe(3)
      expect(settleCalls).toBe(1)
      expect(rOkTrade.headers.get('PAYMENT-RESPONSE')).toBeTruthy()
      const okTradeJson = (await rOkTrade.json()) as any
      expect(okTradeJson.ok).toBe(true)
      expect(okTradeJson.playableNow).toBe(true)
      expect(okTradeJson.settled).toBe(true)
      expect(okTradeJson.verifyBeforeSettle).toBe(true)
      expect(okTradeJson.composerProgramId).toBe('ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ')
      expect(Date.parse(okTradeJson.expiresAt)).toBeGreaterThan(Date.now() + 30_000)
      expect(okTradeJson.rebuildToken).toMatch(/^wr_[a-f0-9]{32}$/)
      expect(okTradeJson.rebuildTtlSec).toBe(120)
      expect(okTradeJson.rebuildMaxUses).toBe(2)
      expect(okTradeJson.rebuildUsesRemaining).toBe(2)
      expect(rOkTrade.headers.get('X-Wrap-Rebuild-Token')).toBe(okTradeJson.rebuildToken)

      // 6d. Free-rebuild grace window: 2 free rebuilds for identical params, mismatched params rejected, 3rd rejected
      const tok = okTradeJson.rebuildToken as string
      // Mismatched mint/amount -> 402 (does not consume rebuild use!)
      const rMismatch = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wrap-Rebuild-Token': tok,
            'CF-Connecting-IP': '198.51.100.99',
          },
          body: JSON.stringify({ ...tradeReqBody, amount: 5 }),
        }),
        env,
        makeCtx(),
      )
      expect(rMismatch.status).toBe(402)
      expect(settleCalls).toBe(1)

      // Free rebuild #1 (remaining -> 1, 0 verify/settle calls)
      const rRebuild1 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wrap-Rebuild-Token': tok,
            'CF-Connecting-IP': '198.51.100.99',
          },
          body: JSON.stringify(tradeReqBody),
        }),
        env,
        makeCtx(),
      )
      expect(rRebuild1.status).toBe(200)
      const reb1 = (await rRebuild1.json()) as any
      expect(reb1.x402Access.mode).toBe('free-rebuild')
      expect(reb1.rebuildUsesRemaining).toBe(1)
      expect(verifyCalls).toBe(3)
      expect(settleCalls).toBe(1)

      // Free rebuild #2 via body field `rebuildToken` (remaining -> 0)
      const rRebuild2 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
          body: JSON.stringify({ ...tradeReqBody, rebuildToken: tok }),
        }),
        env,
        makeCtx(),
      )
      expect(rRebuild2.status).toBe(200)
      const reb2 = (await rRebuild2.json()) as any
      expect(reb2.x402Access.mode).toBe('free-rebuild')
      expect(reb2.rebuildUsesRemaining).toBe(0)
      expect(settleCalls).toBe(1)

      // Free rebuild #3 -> exhausted -> strict 402!
      const rRebuild3 = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wrap-Rebuild-Token': tok,
            'CF-Connecting-IP': '198.51.100.99',
          },
          body: JSON.stringify(tradeReqBody),
        }),
        env,
        makeCtx(),
      )
      expect(rRebuild3.status).toBe(402)

      // 6e. POST /api/x402/wrap/launch paid build (0..99% burn tax) -> Verify -> Build -> Settle
      const rOkLaunch = await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/launch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'PAYMENT-SIGNATURE': fakePaymentHeader,
          },
          body: JSON.stringify({
            creator: ADDR.OPERATOR,
            mode: 'wrap',
            underlyingMint: ADDR.TORO_MINT,
            symbol: 'xTORO',
            name: 'Up-Only toroSOL',
            transferFeeBps: 500,
            bootstrapPool: false,
          }),
        }),
        env,
        makeCtx(),
      )
      expect(rOkLaunch.status).toBe(200)
      expect(verifyCalls).toBe(4)
      expect(settleCalls).toBe(2)
      const okLaunchJson = (await rOkLaunch.json()) as any
      expect(okLaunchJson.ok).toBe(true)
      expect(okLaunchJson.settled).toBe(true)
      expect(okLaunchJson.unsignedTxBase64.length).toBeGreaterThan(80)
      expect(okLaunchJson.rebuildToken).toMatch(/^wr_[a-f0-9]{32}$/)
      expect(Date.parse(okLaunchJson.expiresAt)).toBeGreaterThan(Date.now() + 30_000)

      // 6f. Upgraded POST /api/x402/game/wrap-forge surfaces live playable /wrap coins + ETZVHjJs metadata + 0 dead 62c8kgj1
      const rForge = await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/wrap-forge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
          body: JSON.stringify({ underlyingMint: ADDR.TORO_MINT, symbol: 'xTORO', aggroPreset: 'degen-burn' }),
        }),
        env,
        makeCtx(),
      )
      expect(rForge.status).toBe(200)
      const forgeJson = (await rForge.json()) as any
      expect(forgeJson.composerProgramId).toBe('ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ')
      expect(forgeJson.deadLegacyCoinsExcluded).toBe(true)
      expect(forgeJson.x402WrapEndpoints?.trade).toBe('https://torosol.fun/api/x402/wrap/trade')
      expect(forgeJson.x402WrapEndpoints?.launch).toBe('https://torosol.fun/api/x402/wrap/launch')
      expect(Array.isArray(forgeJson.wrapCoins)).toBe(true)
      for (const c of forgeJson.wrapCoins) {
        expect(c.playableNow).toBe(true)
        expect(c.programId).not.toBe(ADDR.TORO_PROTOCOL_PROGRAM)
        expect(c.deepLink).toBe(`https://torosol.fun/wrap/coin/${c.mint}`)
      }

      // 6g. POST /mcp tools/list exposes prepare_wrap_trade & prepare_wrap_launch
      const mcpList = await worker.fetch(
        new Request('https://torosol.fun/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 177, method: 'tools/list' }),
        }),
        env,
        makeCtx(),
      )
      expect(mcpList.status).toBe(200)
      const mcpTools = ((await mcpList.json()) as any).result.tools.map((t: any) => t.name)
      expect(mcpTools).toContain('prepare_wrap_trade')
      expect(mcpTools).toContain('prepare_wrap_launch')

      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('7. Swarm C (#1201): OKX A2MCP titles, MCP 2026-07-28, Server Cards, A2A v1.0, Actions v2.4 /wrap, RFC 9727, Skills SHA-256, DID:web, Markdown & WebMCP', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()

      // 7a. MCP initialize negotiates 2026-07-28 & 2025-11-25 and echoes MCP-Protocol-Version; 27/27 tools have non-blank title
      for (const ver of ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26']) {
        const initRes = await worker.fetch(
          new Request('https://torosol.fun/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: ver } }),
          }),
          env,
          makeCtx(),
        )
        expect(initRes.status).toBe(200)
        expect(initRes.headers.get('MCP-Protocol-Version')).toBe(ver)
        const initJson = (await initRes.json()) as any
        expect(initJson.result.protocolVersion).toBe(ver)
      }

      const listRes = await worker.fetch(
        new Request('https://torosol.fun/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        }),
        env,
        makeCtx(),
      )
      const listJson = (await listRes.json()) as any
      expect(listJson.result.tools.length).toBeGreaterThanOrEqual(27)
      for (const t of listJson.result.tools) {
        expect(typeof t.title, t.name).toBe('string')
        expect(t.title.trim().length, t.name).toBeGreaterThanOrEqual(6)
      }

      // 7b. Server Cards & AI Catalog
      const sc1 = await worker.fetch(new Request('https://torosol.fun/.well-known/mcp/server-card.json'), env, makeCtx())
      expect(sc1.status).toBe(200)
      expect(sc1.headers.get('Link')).toContain('https://torosol.fun/.well-known/api-catalog')
      expect(sc1.headers.get('Link')).not.toContain('holosol.xyz')
      const sc2 = await worker.fetch(new Request('https://torosol.fun/mcp/server-card'), env, makeCtx())
      expect(sc2.status).toBe(200)
      expect(sc2.headers.get('Content-Type')).toContain('application/mcp-server-card+json')
      const aiCat = await worker.fetch(new Request('https://torosol.fun/.well-known/ai-catalog.json'), env, makeCtx())
      expect(aiCat.status).toBe(200)
      expect(aiCat.headers.get('Content-Type')).toContain('application/ai-catalog+json')
      const aiCatJson = (await aiCat.json()) as any
      expect(aiCatJson.entries[0].url).toBe('https://torosol.fun/mcp/server-card')

      // 7c. A2A v1.0.1 + v0.3.0 Dual Compat & canonical a2a-x402 URIs
      const cardRes = await worker.fetch(new Request('https://torosol.fun/.well-known/agent-card.json'), env, makeCtx())
      const card = (await cardRes.json()) as any
      expect(card.supportedInterfaces.some((i: any) => i.protocolVersion === '1.0')).toBe(true)
      const extUris = card.capabilities.extensions.map((e: any) => e.uri)
      expect(extUris).toContain('https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2')
      expect(extUris).toContain('https://github.com/google-a2a/a2a-x402/v0.1')

      const v1Ext = 'https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2'
      const a2aV1 = await worker.fetch(
        new Request('https://torosol.fun/a2a', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'A2A-Version': '1.0',
            'X-A2A-Extensions': v1Ext,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 10,
            method: 'SendMessage',
            params: { message: { role: 'ROLE_USER', parts: [{ text: 'quote wrap' }] } },
          }),
        }),
        env,
        makeCtx(),
      )
      expect(a2aV1.status).toBe(200)
      expect(a2aV1.headers.get('A2A-Version')).toBe('1.0')
      expect(a2aV1.headers.get('X-A2A-Extensions')).toBe(v1Ext)
      const a2aV1Json = (await a2aV1.json()) as any
      expect(a2aV1Json.result.task.status.state).toBe('TASK_STATE_COMPLETED')
      expect(a2aV1Json.result.task.status.message.role).toBe('ROLE_AGENT')

      const a2aCancel = await worker.fetch(
        new Request('https://torosol.fun/a2a', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'CancelTask', params: { id: 't1' } }),
        }),
        env,
        makeCtx(),
      )
      expect(((await a2aCancel.json()) as any).result.task.status.state).toBe('TASK_STATE_CANCELED')

      // 7d. Solana Actions v2.4 /wrap Blinks
      const actJsonRes = await worker.fetch(new Request('https://torosol.fun/actions.json'), env, makeCtx())
      expect(actJsonRes.status).toBe(200)
      expect(actJsonRes.headers.get('X-Action-Version')).toBe('2.4')
      const actRules = ((await actJsonRes.json()) as any).rules.map((r: any) => r.apiPath)
      expect(actRules).toContain('/api/actions/wrap-trade')
      expect(actRules).toContain('/api/actions/wrap-launch')

      for (const bPath of ['/api/actions/wrap-trade', '/api/actions/wrap-launch']) {
        const bRes = await worker.fetch(new Request(`https://torosol.fun${bPath}`), env, makeCtx())
        expect(bRes.status, bPath).toBe(200)
        expect(bRes.headers.get('X-Action-Version'), bPath).toBe('2.4')
        const bj = (await bRes.json()) as any
        expect(bj.type).toBe('action')
        expect(bj.links.actions.length).toBeGreaterThanOrEqual(4)
      }

      // 7e. RFC 9727 api-catalog, Agent Skills index + SHA-256 verification, DID:web, Markdown + robots.txt
      const apiCat = await worker.fetch(new Request('https://torosol.fun/.well-known/api-catalog'), env, makeCtx())
      expect(apiCat.status).toBe(200)
      expect(apiCat.headers.get('Content-Type')).toContain('application/linkset+json')
      expect(apiCat.headers.get('Link')).toContain('https://torosol.fun/.well-known/api-catalog')
      expect(apiCat.headers.get('Link')).not.toContain('holosol.xyz')

      const skillsIdxRes = await worker.fetch(new Request('https://torosol.fun/.well-known/agent-skills/index.json'), env, makeCtx())
      expect(skillsIdxRes.status).toBe(200)
      const skillsIdx = (await skillsIdxRes.json()) as any
      expect(skillsIdx.$schema).toBe('https://schemas.agentskills.io/discovery/0.2.0/schema.json')
      const skillMdRes = await worker.fetch(new Request(skillsIdx.skills[0].url), env, makeCtx())
      expect(skillMdRes.status).toBe(200)
      const skillMdTxt = await skillMdRes.text()
      const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(skillMdTxt))
      const expectedSha = `sha256:${Array.from(new Uint8Array(digestBuf)).map((b) => b.toString(16).padStart(2, '0')).join('')}`
      expect(skillsIdx.skills[0].digest).toBe(expectedSha)

      const didRes = await worker.fetch(new Request('https://torosol.fun/.well-known/did.json'), env, makeCtx())
      expect(didRes.status).toBe(200)
      expect(didRes.headers.get('Content-Type')).toContain('application/did+json')
      expect(((await didRes.json()) as any).id).toBe('did:web:torosol.fun')

      for (const mdPath of ['/', '/wrap']) {
        const mdRes = await worker.fetch(
          new Request(`https://torosol.fun${mdPath}`, { headers: { Accept: 'text/markdown' } }),
          env,
          makeCtx(),
        )
        expect(mdRes.status, mdPath).toBe(200)
        expect(mdRes.headers.get('Content-Type'), mdPath).toContain('text/markdown')
        expect(mdRes.headers.get('Vary'), mdPath).toContain('Accept')
        expect(Number(mdRes.headers.get('x-markdown-tokens')), mdPath).toBeGreaterThan(50)
        expect(mdRes.headers.get('Content-Signal'), mdPath).toContain('ai-input=yes')
        expect(mdRes.headers.get('Content-Usage'), mdPath).toContain('ai-input=y')
        expect(mdRes.headers.get('Link'), mdPath).not.toContain('holosol.xyz')
      }

      const robRes = await worker.fetch(new Request('https://torosol.fun/robots.txt'), env, makeCtx())
      expect(robRes.status).toBe(200)
      expect(robRes.headers.get('Link')).toContain('https://torosol.fun/.well-known/api-catalog')
      expect(robRes.headers.get('Link')).not.toContain('holosol.xyz')
      expect(await robRes.text()).toContain('Content-Signal: search=yes, ai-input=yes, ai-train=yes')

      // Claude Connector 0-suggestions readiness: /privacy 200 text/html + sitemap + annotations.title on 100% tools (#1348)
      const privRes = await worker.fetch(new Request('https://torosol.fun/privacy'), env, makeCtx())
      expect(privRes.status).toBe(200)
      expect(privRes.headers.get('Content-Type')).toContain('text/html')
      const smTxt = await (await worker.fetch(new Request('https://torosol.fun/sitemap.xml'), env, makeCtx())).text()
      expect(smTxt).toContain('https://torosol.fun/privacy')
      const mcpToolsCheck = await (
        await worker.fetch(
          new Request('https://torosol.fun/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'tools/list', params: {} }),
          }),
          env,
          makeCtx(),
        )
      ).json() as any
      for (const tool of mcpToolsCheck.result.tools) {
        expect(tool.annotations?.title).toBe(tool.title)
        expect(typeof tool.annotations?.readOnlyHint).toBe('boolean')
        expect(typeof tool.annotations?.destructiveHint).toBe('boolean')
        expect(typeof tool.annotations?.idempotentHint).toBe('boolean')
        expect(typeof tool.annotations?.openWorldHint).toBe('boolean')
      }

      // 7f. Schema.org WebAPI JSON-LD & WebMCP source verification
      const indexHtml = fs.readFileSync(path.join(import.meta.dir, '..', 'index.html'), 'utf8')
      expect(indexHtml).toContain('application/ld+json')
      expect(indexHtml).toContain('"@type": "WebAPI"')
      const mainTsx = fs.readFileSync(path.join(import.meta.dir, '..', 'src', 'main.tsx'), 'utf8')
      expect(mainTsx).toContain('modelContext')
      expect(mainTsx).toContain('registerTool')

      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })

  test('8. Cumulative GET /api/funnel (#1324) tracks x402, wrap, mcp, a2a, and trial monotonically with 0 KV writes', async () => {
    const restore = installDeterministicMainnetMock()
    try {
      const env = makeZeroKvEnv()
      const before = (await (await worker.fetch(new Request('https://torosol.fun/api/funnel'), env, makeCtx())).json()) as any
      expect(before.schema).toBe('holosol.funnel.v1')
      expect(before.cumulative).toBe(true)
      expect(before.kvWrites).toBe(0)

      await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
          body: '{}',
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/trade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
          body: '{}',
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(
        new Request('https://torosol.fun/api/x402/wrap/launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
          body: '{}',
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(
        new Request('https://torosol.fun/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28' } }),
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(
        new Request('https://torosol.fun/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Holosol-Force-402': '1' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'torosol_game_kelly_allocator', arguments: {} } }),
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(new Request('https://torosol.fun/.well-known/agent-card.json'), env, makeCtx())
      await worker.fetch(
        new Request('https://torosol.fun/a2a', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 'f1', method: 'SendMessage', params: { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'status' }] } } }),
        }),
        env,
        makeCtx(),
      )

      const after = (await (await worker.fetch(new Request('https://torosol.fun/api/funnel'), env, makeCtx())).json()) as any
      expect(after.ok).toBe(true)
      expect(after.x402.challenged_402).toBe(before.x402.challenged_402 + 4)
      expect(after.wrap.trade402).toBe(before.wrap.trade402 + 1)
      expect(after.wrap.launch402).toBe(before.wrap.launch402 + 1)
      expect(after.mcp.initializeCalls).toBe(before.mcp.initializeCalls + 1)
      expect(after.mcp.toolsCall402).toBe(before.mcp.toolsCall402 + 1)
      expect(after.a2a.cardFetches).toBe(before.a2a.cardFetches + 1)
      expect(after.a2a.sendMessageCalls).toBe(before.a2a.sendMessageCalls + 1)
      expect(after.staccInternal.total).toBe(before.staccInternal.total)

      // Internal worker/probe calls MUST route to staccInternal and NEVER inflate external counts (#1334)
      await worker.fetch(
        new Request('https://torosol.fun/api/x402/game/kelly-allocator', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Holosol-Force-402': '1',
            'User-Agent': 'adv-proto-verify/1 (stacc-fleet)',
          },
          body: '{}',
        }),
        env,
        makeCtx(),
      )
      await worker.fetch(
        new Request('https://torosol.fun/.well-known/agent-card.json', {
          headers: { 'X-Holosol-Probe': '1' },
        }),
        env,
        makeCtx(),
      )
      const afterInternal = (await (await worker.fetch(new Request('https://torosol.fun/api/funnel'), env, makeCtx())).json()) as any
      expect(afterInternal.x402.challenged_402).toBe(after.x402.challenged_402)
      expect(afterInternal.a2a.cardFetches).toBe(after.a2a.cardFetches)
      expect(afterInternal.staccInternal.x402).toBe(after.staccInternal.x402 + 1)
      expect(afterInternal.staccInternal.a2a).toBe(after.staccInternal.a2a + 1)
      expect(afterInternal.staccInternal.total).toBe(after.staccInternal.total + 2)
      expect(env.kvWrites()).toBe(0)
    } finally {
      restore()
    }
  })
})
