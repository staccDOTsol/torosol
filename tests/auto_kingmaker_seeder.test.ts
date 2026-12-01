import { describe, expect, test } from 'bun:test'
import { Connection, PublicKey, TransactionInstruction } from '@solana/web3.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  RPC_URL,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from '../src/config'
import { deriveAta } from '../src/whirlpool'
import {
  TOROSOL_MINT_PK,
  checkUnderlyingSafety,
  type UnderlyingSafetyReport,
} from '../src/lib/underlying_safety'
import {
  KINGMAKER_CONFIG,
  PROTECTED_FLAGSHIP_POOL,
  PROTECTED_FLAGSHIP_POS,
  PROTECTED_RESERVE_STAKE,
  PROTECTED_VALIDATOR_LIST,
  assertNoCanonicalWsolTouch,
  assertNoProtectedPoolTouch,
  autoKingmakeNewLaunches,
  bootstrapMissingManagedPairs,
  buildProtectedAccountSet,
  checkBudgetCap,
  decodeOnChainMintSymbolAndDecimals,
  ixBootstrapMandatoryToroSolPool,
  planAnchorPoolsForLaunch,
} from '../src/lib/auto_kingmaker_seeder'
import { parseAutoSeederCli } from '../src/57_kingmake_auto_seeder'

const STACC_MINT = new PublicKey('8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq')
const BONK_MINT = new PublicKey('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')

describe('auto_kingmaker_seeder — unit guardrails', () => {
  test('enforces $15–$20 per-launch cap and $100 cumulative global cap fail-closed', () => {
    expect(
      checkBudgetCap({ ledgerTotalDeployedUsd: 0, plannedUsd: 18, globalCapUsd: 100, perLaunchBudgetUsd: 18 }).ok,
    ).toBe(true)
    expect(
      checkBudgetCap({ ledgerTotalDeployedUsd: 82, plannedUsd: 18, globalCapUsd: 100, perLaunchBudgetUsd: 18 }).ok,
    ).toBe(true)
    const overGlobal = checkBudgetCap({
      ledgerTotalDeployedUsd: 90,
      plannedUsd: 18,
      globalCapUsd: 100,
      perLaunchBudgetUsd: 18,
    })
    expect(overGlobal.ok).toBe(false)
    expect(overGlobal.reason).toContain('GLOBAL_CAP_EXCEEDED')

    const overPerLaunch = checkBudgetCap({
      ledgerTotalDeployedUsd: 0,
      plannedUsd: 25,
      globalCapUsd: 100,
      perLaunchBudgetUsd: 18,
    })
    expect(overPerLaunch.ok).toBe(false)
    expect(overPerLaunch.reason).toContain('PER_LAUNCH_CAP_EXCEEDED')
  })

  test('returns ZERO pools ($0 capital) for non-whitelisted meme launches', () => {
    const fakeMemeReport: UnderlyingSafetyReport = {
      inputMint: BONK_MINT.toBase58(),
      rootUnderlying: BONK_MINT.toBase58(),
      rootSymbol: null,
      whitelistCategory: null,
      whitelisted: false,
      assetKind: 'WRAP_VAULT',
      wrapChain: [],
      stackedFloorMultiplier: 1,
      stakePool: null,
      stakePoolProgram: null,
      stakePoolNavSol: null,
      tier: 'NON_WHITELISTED',
      safe: false,
      allowedForCapitalSeeding: false,
      allowedForFlashDetonation: false,
      allowedForZeroCapitalCrank: false,
      oracleTrusted: false,
      referenceRoundTripLossPct: null,
      rootUsdPrice: 0.00001,
      fairValueUsd: 0.00001,
      reasons: ['NON_WHITELISTED_UNDERLYING'],
      metrics: { roundTrip500Pct: null, mintAuthority: null, freezeAuthority: null, hostileT22Extensions: [] },
      checkedAtUtc: new Date().toISOString(),
    }
    const planned = planAnchorPoolsForLaunch({
      targetMint: BONK_MINT,
      targetSymbol: 'toroBONK',
      targetDecimals: 5,
      targetTokenProgram: TOKEN_2022_PROGRAM,
      targetT22Bps: 200,
      report: fakeMemeReport,
      solUsdPrice: 73.5,
      toroSolNavSol: 2.18,
      toroSolT22Bps: 200,
      budgetUsd: 18,
    })
    expect(planned.length).toBe(0)
  })

  test('plans exact $18 DN SOL/<lst> + <lst>/toroSOL anchors on 2JFwRaPC ts=8 for verified LaunchedLst', () => {
    const lstReport: UnderlyingSafetyReport = {
      inputMint: STACC_MINT.toBase58(),
      rootUnderlying: WSOL_MINT.toBase58(),
      rootSymbol: 'WSOL',
      whitelistCategory: 'native',
      whitelisted: true,
      assetKind: 'LAUNCHED_LST',
      wrapChain: [],
      stackedFloorMultiplier: 1,
      stakePool: '3xuoskUu4hoQXeokyzn7XhtzRFJaJGCKKn1DG9dxDxwB',
      stakePoolProgram: 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
      stakePoolNavSol: 1,
      tier: 'EXPLICIT_WHITELIST',
      safe: true,
      allowedForCapitalSeeding: true,
      allowedForFlashDetonation: true,
      allowedForZeroCapitalCrank: true,
      oracleTrusted: true,
      referenceRoundTripLossPct: 0,
      rootUsdPrice: 73.5,
      fairValueUsd: 73.5,
      reasons: [],
      metrics: { roundTrip500Pct: null, mintAuthority: null, freezeAuthority: null, hostileT22Extensions: [] },
      checkedAtUtc: new Date().toISOString(),
    }
    const planned = planAnchorPoolsForLaunch({
      targetMint: STACC_MINT,
      targetSymbol: 'stacc',
      targetDecimals: 9,
      targetTokenProgram: TOKEN_2022_PROGRAM,
      targetT22Bps: 200,
      report: lstReport,
      solUsdPrice: 73.5,
      toroSolNavSol: 2.18,
      toroSolT22Bps: 200,
      budgetUsd: 18,
    })
    expect(planned.length).toBe(2)
    expect(planned[0]!.pair).toBe('SOL / stacc')
    expect(planned[0]!.whirlpool.toBase58()).toBe('HjMozQ1AbMFLGPiqicKEwYfuB2kv9wgDy22qHsz2v61v')
    expect(planned[0]!.calmFeeRate).toBe(10_000)
    expect(planned[1]!.pair).toBe('stacc / toroSOL')
    expect(planned[1]!.whirlpool.toBase58()).toBe('EB6gqgSxgAbN1jf6jN9DHdhz7be8e1r7Lxivy8qkLt9D')
    expect(planned[1]!.calmFeeRate).toBe(10_000)
    const totalUsd = planned.reduce((s, p) => s + p.targetUsdA + p.targetUsdB, 0)
    expect(Math.round(totalUsd)).toBe(18)
  })

  test('hard-blocks canonical WSOL ATA and all protected Flagship/ReserveStake/Holosol accounts', () => {
    const managerPk = new PublicKey('331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth')
    const canonicalWsol = deriveAta(managerPk, WSOL_MINT, TOKEN_PROGRAM)
    const protectedSet = buildProtectedAccountSet()

    const badWsolIx = new TransactionInstruction({
      programId: TOKEN_PROGRAM,
      keys: [{ pubkey: canonicalWsol, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0),
    })
    expect(() => assertNoCanonicalWsolTouch([badWsolIx], canonicalWsol, 'test')).toThrow(/canonical 331n WSOL ATA/)

    for (const addr of [
      PROTECTED_FLAGSHIP_POOL,
      PROTECTED_FLAGSHIP_POS,
      PROTECTED_VALIDATOR_LIST,
      PROTECTED_RESERVE_STAKE,
    ]) {
      const badIx = new TransactionInstruction({
        programId: KINGMAKER_CONFIG,
        keys: [{ pubkey: new PublicKey(addr), isSigner: false, isWritable: true }],
        data: Buffer.alloc(0),
      })
      expect(() => assertNoProtectedPoolTouch([badIx], 'test', protectedSet)).toThrow(/protected account/)
    }

    // #916 Fix #3: ReserveStake allowed ONLY for DepositSol (variant 14); WithdrawSol (16) MUST hard-block!
    const allowed = new Set<string>([PROTECTED_RESERVE_STAKE])
    const withdrawReserveIx = new TransactionInstruction({
      programId: KINGMAKER_CONFIG,
      keys: [{ pubkey: new PublicKey(PROTECTED_RESERVE_STAKE), isSigner: false, isWritable: true }],
      data: Buffer.from([16]),
    })
    expect(() => assertNoProtectedPoolTouch([withdrawReserveIx], 'test', protectedSet, allowed)).toThrow(
      /DepositSol\(14\)/,
    )
    const depositReserveIx = new TransactionInstruction({
      programId: KINGMAKER_CONFIG,
      keys: [{ pubkey: new PublicKey(PROTECTED_RESERVE_STAKE), isSigner: false, isWritable: true }],
      data: Buffer.from([14, 0, 0, 0, 0, 0, 0, 0, 0]),
    })
    expect(() => assertNoProtectedPoolTouch([depositReserveIx], 'test', protectedSet, allowed)).not.toThrow()
  })

  test('fail-closed parseAutoSeederCli rejects NaN, unknown flags, out-of-range caps, and --execute without DRY_RUN=0 (#916 Fix #1)', () => {
    expect(() => parseAutoSeederCli(['--floor-sol', 'NaN'], '1')).toThrow(/non-finite/)
    expect(() => parseAutoSeederCli(['--floor-sol', '0.10'], '1')).toThrow(/hard minimum 0.25/)
    expect(() => parseAutoSeederCli(['--budget-usd', 'NaN'], '1')).toThrow(/non-finite/)
    expect(() => parseAutoSeederCli(['--budget-usd', '50'], '1')).toThrow(/out of safe bounds/)
    expect(() => parseAutoSeederCli(['--global-cap-usd', 'NaN'], '1')).toThrow(/non-finite/)
    expect(() => parseAutoSeederCli(['--unknown-flag'], '1')).toThrow(/unrecognized/)
    expect(() => parseAutoSeederCli(['positional-arg'], '1')).toThrow(/unrecognized/)
    expect(() => parseAutoSeederCli(['--execute'], undefined)).toThrow(/DRY_RUN=0/)
    expect(() => parseAutoSeederCli(['--execute'], '1')).toThrow(/DRY_RUN=0/)
    expect(() => parseAutoSeederCli(['--mint', 'not-a-pubkey'], '1')).toThrow(/invalid Solana pubkey/)
    expect(checkBudgetCap({ ledgerTotalDeployedUsd: 0, plannedUsd: 18, globalCapUsd: NaN, perLaunchBudgetUsd: 18 }).ok).toBe(false)

    const valid = parseAutoSeederCli(['--execute', '--mint', STACC_MINT.toBase58(), '--bootstrap-managed-pairs'], '0')
    expect(valid.execute).toBe(true)
    expect(valid.onlyMint).toBe(STACC_MINT.toBase58())
    expect(valid.bootstrapManagedPairs).toBe(true)
  })

  test('encodes exact 54-byte disc 20 bootstrap_mandatory_torosol_pool ix with 60/40 + graph-expand flags (#910)', () => {
    const payer = new PublicKey('12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2')
    const ix = ixBootstrapMandatoryToroSolPool({
      payer,
      creator: PublicKey.default,
      torosolStakePool: new PublicKey('3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp'),
      assetMint: STACC_MINT,
      backingAccount: new PublicKey('3xuoskUu4hoQXeokyzn7XhtzRFJaJGCKKn1DG9dxDxwB'),
      whirlpool: new PublicKey('EB6gqgSxgAbN1jf6jN9DHdhz7be8e1r7Lxivy8qkLt9D'),
      position: STACC_MINT,
      positionTokenAccount: STACC_MINT,
      pairAssetAta: STACC_MINT,
      pairTorosolAta: STACC_MINT,
      tickSpacing: 8,
      pairKind: 0,
    })
    expect(ix.data.length).toBe(54)
    expect(ix.data[0]).toBe(20)
    expect(ix.data[1]).toBe(0) // StakePoolLst
    expect(ix.data[2]).toBe(2) // MostAggro
    expect(ix.data.readUInt16LE(5)).toBe(6000) // 60/40 Burn/Auto-LP
    expect(ix.data.readUInt32LE(49)).toBe(9) // FLOOR_HARD_BOUND | ENABLE_GRAPH_EXPAND
    expect(ix.keys.length).toBe(17) // 15 accounts + 2 event_cpi
  })

  test('verifies ZERO static protocol launch mints hardcoded in auto_kingmaker_seeder or 08_fleet_inducer', () => {
    const seederSrc = fs.readFileSync(path.join(import.meta.dir, '../src/lib/auto_kingmaker_seeder.ts'), 'utf8')
    const fleetSrc = fs.readFileSync(path.join(import.meta.dir, '../src/08_fleet_inducer.ts'), 'utf8')
    for (const staticMint of [
      'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4',
      '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde',
      'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av',
      '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq',
    ]) {
      expect(seederSrc).not.toContain(staticMint)
      expect(fleetSrc).not.toContain(staticMint)
    }
  })
})

describe('auto_kingmaker_seeder — live mainnet integration (DRY-RUN)', () => {
  const conn = new Connection(RPC_URL, 'confirmed')

  test('dynamically verifies live stacc LaunchedLst & decodes on-chain T22 TokenMetadata symbol', async () => {
    const [rep, mintAcc] = await Promise.all([
      checkUnderlyingSafety(conn, STACC_MINT),
      conn.getAccountInfo(STACC_MINT, 'confirmed'),
    ])
    expect(rep.safe).toBe(true)
    expect(rep.whitelisted).toBe(true)
    expect(rep.assetKind).toBe('LAUNCHED_LST')
    expect(rep.rootUnderlying).toBe(WSOL_MINT.toBase58())
    expect(rep.allowedForCapitalSeeding).toBe(true)
    expect(rep.oracleTrusted).toBe(true)
    expect(mintAcc).not.toBeNull()
    const dec = decodeOnChainMintSymbolAndDecimals(Buffer.from(mintAcc!.data), mintAcc!.owner)
    expect(dec.decimals).toBe(9)
    expect(dec.symbol).toBe('stacc')
  }, 20_000)

  test('hard-rejects non-whitelisted BONK with $0 capital in dry-run seeder', async () => {
    const manager = loadManagerKeypair()
    const orcaAuth = loadOrcaAuthKeypair()
    const tmpLedger = path.join(os.tmpdir(), `ak-test-ledger-${Date.now()}.json`)
    const summary = await autoKingmakeNewLaunches({
      conn,
      manager,
      orcaAuth,
      execute: false,
      solUsdPrice: 73.5,
      onlyMint: BONK_MINT.toBase58(),
      ledgerFile: tmpLedger,
    })
    expect(summary.seededPoolsCount).toBe(0)
    expect(summary.totalDeployedUsdThisRun).toBe(0)
    expect(summary.results[0]?.status).toBe('rejected_safety')
    expect(summary.results[0]?.plannedUsd).toBe(0)
    expect(fs.existsSync(tmpLedger)).toBe(false)
  }, 20_000)

  test('dry-run simulates stacc SOL/stacc + stacc/toroSOL with sigVerify=true & wallet floors >= 0.25', async () => {
    const manager = loadManagerKeypair()
    const orcaAuth = loadOrcaAuthKeypair()
    const tmpLedger = path.join(os.tmpdir(), `ak-stacc-ledger-${Date.now()}.json`)
    const summary = await autoKingmakeNewLaunches({
      conn,
      manager,
      orcaAuth,
      execute: false,
      solUsdPrice: 73.5,
      onlyMint: STACC_MINT.toBase58(),
      ledgerFile: tmpLedger,
    })
    expect(summary.end331nSol).toBeGreaterThanOrEqual(0.25)
    expect(summary.end12NSol).toBeGreaterThanOrEqual(0.25)
    const r = summary.results[0]!
    expect(['dry_run_ok', 'already_seeded']).toContain(r.status)
    if (r.status === 'dry_run_ok') {
      expect(r.pools.length).toBe(2)
      expect(r.plannedUsd).toBe(18)
    }
    expect(fs.existsSync(tmpLedger)).toBe(false)
  }, 30_000)
})
