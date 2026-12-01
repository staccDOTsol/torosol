import { describe, expect, test } from 'bun:test'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { RPC_URL, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT } from '../src/config'
import {
  checkUnderlyingSafety,
  deriveLaunchedLstPda,
  deriveWrapSubPdas,
  discoverProtocolSnapshot,
  EXPLICIT_UNDERLYING_WHITELIST,
  parseSplMintAndT22Extensions,
  TORO_PROTOCOL_PROGRAM_ID,
  type DecodedWrapVaultInfo,
  type ProtocolDiscoverySnapshot,
} from '../src/lib/underlying_safety'

// =============================================================================
// Mock Account Builders for Deterministic Security Unit Tests
// =============================================================================

function buildSplMintBytes(opts: {
  mintAuthority?: PublicKey | null
  freezeAuthority?: PublicKey | null
  supply: bigint
  decimals: number
  isToken2022?: boolean
  extensions?: Array<{ type: number; payload: Buffer }>
}): Buffer {
  const base = Buffer.alloc(82)
  if (opts.mintAuthority) {
    base.writeUInt32LE(1, 0)
    opts.mintAuthority.toBuffer().copy(base, 4)
  }
  base.writeBigUInt64LE(opts.supply, 36)
  base.writeUInt8(opts.decimals, 44)
  base.writeUInt8(1, 45) // isInitialized
  if (opts.freezeAuthority) {
    base.writeUInt32LE(1, 46)
    opts.freezeAuthority.toBuffer().copy(base, 50)
  }
  if (!opts.isToken2022 || !opts.extensions || opts.extensions.length === 0) {
    return base
  }
  const padTo165 = Buffer.alloc(165 - 82)
  const accType = Buffer.from([1]) // AccountType::Mint
  const tlvs = opts.extensions.map((ext) => {
    const hdr = Buffer.alloc(4)
    hdr.writeUInt16LE(ext.type, 0)
    hdr.writeUInt16LE(ext.payload.length, 2)
    return Buffer.concat([hdr, ext.payload])
  })
  return Buffer.concat([base, padTo165, accType, ...tlvs])
}

function buildTokenAccountBytes(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const buf = Buffer.alloc(165)
  mint.toBuffer().copy(buf, 0)
  owner.toBuffer().copy(buf, 32)
  buf.writeBigUInt64LE(amount, 64)
  buf.writeUInt8(1, 108) // initialized
  return buf
}

function emptySnapshot(): ProtocolDiscoverySnapshot {
  return {
    wrapVaultByWrappedMint: new Map(),
    launchedLstByMint: new Map(),
    managedPairByAssetMint: new Map(),
    fetchedAtMs: Date.now(),
  }
}

const dummyConn = {} as Connection

describe('underlying_safety — Explicit Whitelist & Fail-Closed Security Unit Tests', () => {
  test('explicit whitelist has all 20 verified Tier-1 mints', () => {
    expect(EXPLICIT_UNDERLYING_WHITELIST.size).toBe(20)
    expect(EXPLICIT_UNDERLYING_WHITELIST.has(WSOL_MINT.toBase58())).toBe(true)
    expect(EXPLICIT_UNDERLYING_WHITELIST.has(USDC_MINT.toBase58())).toBe(true)
    expect(EXPLICIT_UNDERLYING_WHITELIST.has('Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt')).toBe(true)
  })

  test('HARD REJECTS arbitrary high-priced meme mint (even with clean authorities & deep mock liquidity)', async () => {
    const fakeMeme = Keypair.generate().publicKey
    const mintBuf = buildSplMintBytes({
      mintAuthority: null,
      freezeAuthority: null,
      supply: 1_000_000_000_000n,
      decimals: 6,
    })
    const rep = await checkUnderlyingSafety(dummyConn, fakeMeme, {
      protocolSnapshot: emptySnapshot(),
      solUsdPrice: 80,
      getAccountInfo: async () => ({ data: mintBuf, owner: TOKEN_PROGRAM }),
      fetchJupQuote: async (_in, _out, amt) => ({ ok: true, outAmount: amt }),
    })
    expect(rep.whitelisted).toBe(false)
    expect(rep.safe).toBe(false)
    expect(rep.allowedForCapitalSeeding).toBe(false)
    expect(rep.allowedForFlashDetonation).toBe(false)
    expect(rep.allowedForZeroCapitalCrank).toBe(true)
    expect(rep.tier).toBe('CRANK_ONLY_UNSAFE')
    expect(rep.reasons.some((r) => r.startsWith('NON_WHITELISTED_UNDERLYING'))).toBe(true)
  })

  test('HARD REJECTS wrapped meme (toroMEME -> MEME) after recursive canonical unwrap', async () => {
    const memeMint = Keypair.generate().publicKey
    const pdas = deriveWrapSubPdas(memeMint, 0n, TORO_PROTOCOL_PROGRAM_ID)
    const snap = emptySnapshot()
    snap.wrapVaultByWrappedMint.set(pdas.wrappedMint.toBase58(), {
      address: pdas.wrapVault,
      unwrappedMint: memeMint,
      unwrappedTokenProgram: TOKEN_PROGRAM,
      wrappedMint: pdas.wrappedMint,
      escrow: pdas.escrow,
      feeVault: pdas.feeVault,
      protocolFeeTreasury: pdas.protocolFeeTreasury,
      managedPair: PublicKey.default,
      vaultId: 0n,
      unwrappedDecimals: 6,
      wrapDepth: 1,
    })

    const wrappedBuf = buildSplMintBytes({
      mintAuthority: pdas.wrapVault,
      freezeAuthority: null,
      supply: 1_000_000n,
      decimals: 6,
      isToken2022: true,
    })
    const escrowBuf = buildTokenAccountBytes(memeMint, pdas.wrapVault, 1_020_000n)
    const accounts = new Map<string, { data: Buffer; owner: PublicKey }>([
      [pdas.wrappedMint.toBase58(), { data: wrappedBuf, owner: TOKEN_2022_PROGRAM }],
      [pdas.escrow.toBase58(), { data: escrowBuf, owner: TOKEN_PROGRAM }],
    ])

    const rep = await checkUnderlyingSafety(dummyConn, pdas.wrappedMint, {
      protocolSnapshot: snap,
      solUsdPrice: 80,
      getMultipleAccountsInfo: async (pks) => pks.map((p) => accounts.get(p.toBase58()) ?? null),
      getAccountInfo: async (pk) => accounts.get(pk.toBase58()) ?? null,
    })

    expect(rep.assetKind).toBe('WRAP_VAULT')
    expect(rep.wrapChain.length).toBe(1)
    expect(rep.rootUnderlying).toBe(memeMint.toBase58())
    expect(rep.whitelisted).toBe(false)
    expect(rep.safe).toBe(false)
    expect(rep.allowedForCapitalSeeding).toBe(false)
    expect(rep.reasons.some((r) => r.startsWith('NON_WHITELISTED_UNDERLYING'))).toBe(true)
  })

  test('HARD REJECTS recursive wrap cycle & depth > 8', async () => {
    const mintA = Keypair.generate().publicKey
    const pdasA = deriveWrapSubPdas(mintA, 1n, TORO_PROTOCOL_PROGRAM_ID)
    const snapCycle = emptySnapshot()
    // Cycle: wrappedMint points back to itself via spoofed link
    snapCycle.wrapVaultByWrappedMint.set(pdasA.wrappedMint.toBase58(), {
      address: pdasA.wrapVault,
      unwrappedMint: pdasA.wrappedMint,
      unwrappedTokenProgram: TOKEN_2022_PROGRAM,
      wrappedMint: pdasA.wrappedMint,
      escrow: pdasA.escrow,
      feeVault: pdasA.feeVault,
      protocolFeeTreasury: pdasA.protocolFeeTreasury,
      managedPair: PublicKey.default,
      vaultId: 1n,
      unwrappedDecimals: 6,
      wrapDepth: 1,
    })
    const repCycle = await checkUnderlyingSafety(dummyConn, pdasA.wrappedMint, {
      protocolSnapshot: snapCycle,
      getMultipleAccountsInfo: async () => [],
    })
    expect(repCycle.safe).toBe(false)
    expect(repCycle.reasons.some((r) => r.includes('NON_CANONICAL_WRAP_VAULT_PDA'))).toBe(true)

    // Depth 9 chain (exceeds MAX_WRAP_DEPTH = 8)
    const snapDeep = emptySnapshot()
    const accounts = new Map<string, { data: Buffer; owner: PublicKey }>()
    let prevMint = USDC_MINT
    for (let d = 1; d <= 9; d++) {
      const p = deriveWrapSubPdas(prevMint, BigInt(d), TORO_PROTOCOL_PROGRAM_ID)
      const info: DecodedWrapVaultInfo = {
        address: p.wrapVault,
        unwrappedMint: prevMint,
        unwrappedTokenProgram: d === 1 ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
        wrappedMint: p.wrappedMint,
        escrow: p.escrow,
        feeVault: p.feeVault,
        protocolFeeTreasury: p.protocolFeeTreasury,
        managedPair: PublicKey.default,
        vaultId: BigInt(d),
        unwrappedDecimals: 6,
        wrapDepth: d,
      }
      snapDeep.wrapVaultByWrappedMint.set(p.wrappedMint.toBase58(), info)
      accounts.set(p.wrappedMint.toBase58(), {
        data: buildSplMintBytes({ mintAuthority: p.wrapVault, supply: 1_000_000n, decimals: 6, isToken2022: true }),
        owner: TOKEN_2022_PROGRAM,
      })
      accounts.set(p.escrow.toBase58(), {
        data: buildTokenAccountBytes(prevMint, p.wrapVault, 1_000_000n),
        owner: d === 1 ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
      })
      prevMint = p.wrappedMint
    }
    const repDeep = await checkUnderlyingSafety(dummyConn, prevMint, {
      protocolSnapshot: snapDeep,
      getMultipleAccountsInfo: async (pks) => pks.map((p) => accounts.get(p.toBase58()) ?? null),
    })
    expect(repDeep.safe).toBe(false)
    expect(repDeep.reasons).toContain('SAFETY_REJECTED:WRAP_DEPTH_EXCEEDS_MAX_8')
  })

  test('HARD REJECTS non-canonical StakePool program on LaunchedLst', async () => {
    const fakeLstMint = Keypair.generate().publicKey
    const fakeSp = Keypair.generate().publicKey
    const fakeSpProg = Keypair.generate().publicKey
    const [lstPda] = deriveLaunchedLstPda(fakeLstMint, TORO_PROTOCOL_PROGRAM_ID)
    const snap = emptySnapshot()
    snap.launchedLstByMint.set(fakeLstMint.toBase58(), {
      address: lstPda,
      mint: fakeLstMint,
      stakePool: fakeSp,
      stakePoolProgram: fakeSpProg,
      withdrawAuthority: Keypair.generate().publicKey,
      reserveStake: Keypair.generate().publicKey,
      managerFeeAccount: Keypair.generate().publicKey,
      managedPairPda: PublicKey.default,
      transferFeeBps: 200,
      decimals: 9,
    })

    const rep = await checkUnderlyingSafety(dummyConn, fakeLstMint, {
      protocolSnapshot: snap,
    })
    expect(rep.safe).toBe(false)
    expect(rep.reasons.some((r) => r.startsWith('SAFETY_REJECTED:NON_CANONICAL_STAKE_POOL_PROGRAM'))).toBe(true)
  })

  test('HARD REJECTS hostile T22 TransferHook & Attack C oracle spread >= 1.5% even on WL mint', async () => {
    const hookProg = Keypair.generate().publicKey
    const hookPayload = Buffer.concat([Buffer.alloc(32), hookProg.toBuffer()])
    const badUsdcBuf = buildSplMintBytes({
      mintAuthority: null,
      freezeAuthority: null,
      supply: 1_000_000_000n,
      decimals: 6,
      isToken2022: true,
      extensions: [{ type: 14, payload: hookPayload }],
    })
    const parsed = parseSplMintAndT22Extensions(badUsdcBuf, TOKEN_2022_PROGRAM)
    expect(parsed.t22TransferHookProgramId).toBe(hookProg.toBase58())

    const repHook = await checkUnderlyingSafety(dummyConn, USDC_MINT, {
      protocolSnapshot: emptySnapshot(),
      solUsdPrice: 80,
      getAccountInfo: async () => ({ data: badUsdcBuf, owner: TOKEN_2022_PROGRAM }),
      fetchJupQuote: async (inM, outM, amt) => {
        if (inM === WSOL_MINT.toBase58()) return { ok: true, outAmount: (amt * 80n) / 1000n }
        return { ok: true, outAmount: (amt * 1000n) / 80n }
      },
    })
    expect(repHook.safe).toBe(false)
    expect(repHook.reasons.some((r) => r.startsWith('SAFETY_REJECTED:ROOT_ACTIVE_TRANSFER_HOOK'))).toBe(true)

    // Attack C: clean USDC mint, but $500 round-trip loses 3.0% (>= 1.5% threshold) -> blocks flash detonation!
    const cleanUsdcBuf = buildSplMintBytes({
      mintAuthority: null,
      freezeAuthority: null,
      supply: 1_000_000_000_000n,
      decimals: 6,
    })
    const repSpread = await checkUnderlyingSafety(dummyConn, USDC_MINT, {
      protocolSnapshot: emptySnapshot(),
      solUsdPrice: 80,
      getAccountInfo: async () => ({ data: cleanUsdcBuf, owner: TOKEN_PROGRAM }),
      fetchJupQuote: async (inM, _outM, amt) => {
        if (inM === WSOL_MINT.toBase58()) return { ok: true, outAmount: (amt * 80n) / 1000n }
        // Return 3% less SOL on sell leg
        return { ok: true, outAmount: ((amt * 1000n) / 80n) * 97n / 100n }
      },
    })
    expect(repSpread.safe).toBe(false)
    expect(repSpread.allowedForFlashDetonation).toBe(false)
    expect(repSpread.reasons.some((r) => r.startsWith('SAFETY_REJECTED:ORACLE_DEPTH_SPREAD_WIDENED'))).toBe(true)
  })
})

describe('underlying_safety — Live Mainnet Verification (toroUSDC, toro2USDC, toroLST-ARpP, non-WL BONK)', () => {
  test('verifies all 3 live toroWtvp... launches PASS and non-WL BONK is HARD REJECTED', async () => {
    const conn = new Connection(RPC_URL, 'confirmed')
    const snapshot = await discoverProtocolSnapshot(conn)
    expect(snapshot.wrapVaultByWrappedMint.size).toBeGreaterThanOrEqual(2)
    expect(snapshot.launchedLstByMint.size).toBeGreaterThanOrEqual(1)

    const repToroUsdc = await checkUnderlyingSafety(conn, 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4', { protocolSnapshot: snapshot })
    const repToro2Usdc = await checkUnderlyingSafety(conn, '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde', { protocolSnapshot: snapshot })
    const repToroLst = await checkUnderlyingSafety(conn, 'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av', { protocolSnapshot: snapshot })
    const repBonk = await checkUnderlyingSafety(conn, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', { protocolSnapshot: snapshot })

    // 1. toroUSDC (depth 1 -> USDC)
    expect(repToroUsdc.safe).toBe(true)
    expect(repToroUsdc.whitelisted).toBe(true)
    expect(repToroUsdc.assetKind).toBe('WRAP_VAULT')
    expect(repToroUsdc.rootUnderlying).toBe(USDC_MINT.toBase58())
    expect(repToroUsdc.wrapChain.length).toBe(1)
    expect(repToroUsdc.stackedFloorMultiplier).toBeGreaterThan(1.01)
    expect(repToroUsdc.allowedForCapitalSeeding).toBe(true)
    expect(repToroUsdc.allowedForFlashDetonation).toBe(true)

    // 2. toro2USDC (depth 2 -> toroUSDC -> USDC)
    expect(repToro2Usdc.safe).toBe(true)
    expect(repToro2Usdc.whitelisted).toBe(true)
    expect(repToro2Usdc.assetKind).toBe('WRAP_VAULT')
    expect(repToro2Usdc.rootUnderlying).toBe(USDC_MINT.toBase58())
    expect(repToro2Usdc.wrapChain.length).toBe(2)
    expect(repToro2Usdc.stackedFloorMultiplier).toBeGreaterThan(1.028)
    expect(repToro2Usdc.allowedForCapitalSeeding).toBe(true)
    expect(repToro2Usdc.allowedForFlashDetonation).toBe(true)

    // 3. toroLST-ARpP (canonical SP12t StakePool -> WSOL)
    expect(repToroLst.safe).toBe(true)
    expect(repToroLst.whitelisted).toBe(true)
    expect(repToroLst.assetKind).toBe('LAUNCHED_LST')
    expect(repToroLst.rootUnderlying).toBe(WSOL_MINT.toBase58())
    expect(repToroLst.stakePoolNavSol!).toBeGreaterThan(1.015)
    expect(repToroLst.allowedForCapitalSeeding).toBe(true)
    expect(repToroLst.allowedForFlashDetonation).toBe(true)

    // 4. BONK (popular meme NOT on explicit whitelist -> HARD REJECTED for capital!)
    expect(repBonk.whitelisted).toBe(false)
    expect(repBonk.safe).toBe(false)
    expect(repBonk.allowedForCapitalSeeding).toBe(false)
    expect(repBonk.allowedForFlashDetonation).toBe(false)
    expect(repBonk.allowedForZeroCapitalCrank).toBe(true)
    expect(repBonk.reasons.some((r) => r.startsWith('NON_WHITELISTED_UNDERLYING'))).toBe(true)
  }, 30_000)
})
