import { describe, expect, test } from 'bun:test'
import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  assertNoForbiddenAccounts,
  buildForbiddenAccountSets,
  computeRedepositAllocations,
  FLAGSHIP_POOL_STR,
  FLAGSHIP_POS_STR,
  HARD_MAX_PULL_PCT,
  JUP_MAX_ACCOUNTS_RETRY_LADDER,
  KEEPER_USDC_POOL_STR,
  parseOrcaBorrowCli,
  selectMultiRigPullPlan,
  writeManifestAtomic,
  type BorrowManifest,
  type BorrowManifestEntry,
  type EligibleOrcaRig,
} from '../src/60_orca_v22_buffer_borrow'
import os from 'node:os'
import {
  buildAcceptManagerTxInstructions,
  buildAcceptStakePoolManagerIx,
  deriveEventAuthorityPda,
  deriveLaunchedLstPda,
  DISC_ACCEPT_STAKE_POOL_MANAGER,
  parseAcceptManagersCli,
} from '../src/61_v22_accept_managers'
import { SANCTUM_STAKE_POOL_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL_MINT } from '../src/config'
import { deriveAta } from '../src/whirlpool'
import { TORO_PROTOCOL_PROGRAM_ID } from '../src/lib/underlying_safety'

describe('60_orca_v22_buffer_borrow — Iron-Law Guardrails, CLI & Multi-Rig Planner (#1042)', () => {
  test('fail-closed CLI rejects missing mode, conflicting modes, NaN/out-of-range caps, unknown flags, and --execute without DRY_RUN=0', () => {
    expect(() => parseOrcaBorrowCli([], { DRY_RUN: '1' })).toThrow(/Missing required mode/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--redeposit'], { DRY_RUN: '1' })).toThrow(/exactly one/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '0'], { DRY_RUN: '1' })).toThrow(/Invalid --pull-sol/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', 'NaN'], { DRY_RUN: '1' })).toThrow(/Invalid --pull-sol/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '9.9'], { DRY_RUN: '1' })).toThrow(/Invalid --pull-sol/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--max-pull-pct', '0.95'], { DRY_RUN: '1' })).toThrow(/Invalid --max-pull-pct/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--floor-sol', '0.10'], { DRY_RUN: '1' })).toThrow(/Invalid --floor-sol/)
    expect(() => parseOrcaBorrowCli(['--redeposit', '--keep-12n-sol', '0.10'], { DRY_RUN: '1' })).toThrow(/Invalid --keep-12n-sol/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--bogus'], { DRY_RUN: '1' })).toThrow(/Unknown CLI flag/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--execute'], { DRY_RUN: '1' })).toThrow(/without DRY_RUN=0/)
    expect(() => parseOrcaBorrowCli(['--pull-sol', '4.55', '--execute'], {})).toThrow(/without DRY_RUN=0/)

    const okDry = parseOrcaBorrowCli(['--pull-sol', '4.55'], { DRY_RUN: '1' })
    expect(okDry.mode).toBe('pull')
    expect(okDry.pullSol).toBe(4.55)
    expect(okDry.execute).toBe(false)
    expect(okDry.maxPullPct).toBe(0.75)

    const okLive = parseOrcaBorrowCli(['--pull-sol', '4.55', '--execute'], { DRY_RUN: '0' })
    expect(okLive.execute).toBe(true)

    const okRedep = parseOrcaBorrowCli(['--redeposit', '--execute'], { DRY_RUN: '0' })
    expect(okRedep.mode).toBe('redeposit')
    expect(okRedep.execute).toBe(true)
    expect(okRedep.keep12nSol).toBe(0.36)
  })

  test('assertNoForbiddenAccounts hard-blocks DrfWXM7a canonical WSOL ATA, Flagship, 559rsvoX, ReserveStake', () => {
    const mgr = Keypair.generate().publicKey
    const canonWsol = deriveAta(mgr, WSOL_MINT, TOKEN_PROGRAM)
    const reserveStake = Keypair.generate().publicKey
    const forbidden = new Set<string>([FLAGSHIP_POOL_STR, FLAGSHIP_POS_STR, KEEPER_USDC_POOL_STR, reserveStake.toBase58()])

    const makeIx = (pk: PublicKey) =>
      new TransactionInstruction({
        programId: Keypair.generate().publicKey,
        keys: [{ pubkey: pk, isSigner: false, isWritable: true }],
        data: Buffer.alloc(0),
      })

    expect(() => assertNoForbiddenAccounts([makeIx(canonWsol)], forbidden, canonWsol, 't1')).toThrow(/canonical WSOL ATA/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(FLAGSHIP_POOL_STR))], forbidden, canonWsol, 't2')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(KEEPER_USDC_POOL_STR))], forbidden, canonWsol, 't3')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(reserveStake)], forbidden, canonWsol, 't4')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(Keypair.generate().publicKey)], forbidden, canonWsol, 't5')).not.toThrow()
  })

  test('selectMultiRigPullPlan respects <= 75% cap (ZERO emptied pools), prioritizes WSOL/LST & low toroFrac first', () => {
    const mkRig = (tier: number, nonToroSolEq: number, toroSolEq: number): EligibleOrcaRig => {
      const tot = nonToroSolEq + toroSolEq
      return {
        whirlpool: Keypair.generate().publicKey,
        position: Keypair.generate().publicKey,
        positionMint: Keypair.generate().publicKey,
        positionTokenProgram: TOKEN_2022_PROGRAM,
        positionTokenAccount: Keypair.generate().publicKey,
        wp: {} as any,
        pos: { liquidity: 100_000_000n } as any,
        toroIsA: false,
        nonToroMint: tier === 0 ? WSOL_MINT : Keypair.generate().publicKey,
        nonToroTokenProgram: TOKEN_PROGRAM,
        nonToroAtoms: 1_000_000_000n,
        toroAtoms: toroSolEq > 0 ? 100_000_000n : 0n,
        nonToroSolEq,
        toroSolEq,
        toroFrac: tot > 0 ? toroSolEq / tot : 1,
        tier,
      }
    }

    const rigs: EligibleOrcaRig[] = [
      mkRig(3, 0.30, 0.15), // high toroFrac (33%)
      mkRig(3, 0.35, 0.01), // low toroFrac (3%)
      mkRig(0, 0.12, 0.0), // WSOL zero-toro
      mkRig(2, 0.16, 0.0), // LST zero-toro
    ]

    const { plan, totalEstNonToroSol } = selectMultiRigPullPlan({
      rigs,
      targetPullSol: 0.45,
      maxPullPct: 0.75,
      maxRigs: 10,
    })

    expect(plan.length).toBe(3) // WSOL (0.09) + LST (0.12) + low-toro SPL (0.2625) = 0.4725 >= 0.45 * 1.035!
    expect(plan[0]!.rig.tier).toBe(0) // WSOL first
    expect(plan[1]!.rig.tier).toBe(2) // LST second
    expect(plan[2]!.rig.toroFrac).toBeLessThan(0.1) // low-toro SPL third
    for (const p of plan) {
      expect(p.pullFrac).toBeLessThanOrEqual(HARD_MAX_PULL_PCT)
      expect(p.deltaLiquidity).toBeLessThan(p.rig.pos.liquidity)
      expect(p.deltaLiquidity).toBeGreaterThan(0n)
    }
    expect(totalEstNonToroSol).toBeGreaterThanOrEqual(0.45)
  })

  test('computeRedepositAllocations splits refunded SOL strictly proportionally and skips already-redeposited entries', () => {
    const entries: BorrowManifestEntry[] = [
      {
        whirlpool: 'A',
        position: 'pA',
        positionMint: 'mA',
        positionTokenProgram: TOKEN_2022_PROGRAM.toBase58(),
        nonToroMint: WSOL_MINT.toBase58(),
        nonToroTokenProgram: TOKEN_PROGRAM.toBase58(),
        toroIsA: false,
        liquidityBefore: '100',
        deltaLiquidityPulled: '75',
        pullFrac: 0.75,
        actualNonToroAtomsPulled: '100',
        solRaisedTo12N: 1.0,
        decreaseTxSig: 'sig1',
        swapTxSig: null,
      },
      {
        whirlpool: 'B',
        position: 'pB',
        positionMint: 'mB',
        positionTokenProgram: TOKEN_2022_PROGRAM.toBase58(),
        nonToroMint: WSOL_MINT.toBase58(),
        nonToroTokenProgram: TOKEN_PROGRAM.toBase58(),
        toroIsA: false,
        liquidityBefore: '100',
        deltaLiquidityPulled: '75',
        pullFrac: 0.75,
        actualNonToroAtomsPulled: '300',
        solRaisedTo12N: 3.0,
        decreaseTxSig: 'sig2',
        swapTxSig: 'sig3',
      },
      {
        whirlpool: 'C',
        position: 'pC',
        positionMint: 'mC',
        positionTokenProgram: TOKEN_2022_PROGRAM.toBase58(),
        nonToroMint: WSOL_MINT.toBase58(),
        nonToroTokenProgram: TOKEN_PROGRAM.toBase58(),
        toroIsA: false,
        liquidityBefore: '100',
        deltaLiquidityPulled: '75',
        pullFrac: 0.75,
        actualNonToroAtomsPulled: '100',
        solRaisedTo12N: 1.0,
        decreaseTxSig: 'sig4',
        swapTxSig: null,
        redeposited: true,
      },
    ]

    const allocs = computeRedepositAllocations({ entries, availableSolToDeploy: 4.0 })
    expect(allocs.length).toBe(2)
    expect(allocs[0]!.entry.whirlpool).toBe('A')
    expect(allocs[0]!.allocSol).toBeCloseTo(1.0, 6)
    expect(allocs[1]!.entry.whirlpool).toBe('B')
    expect(allocs[1]!.allocSol).toBeCloseTo(3.0, 6)
  })

  test('buildForbiddenAccountSets splits LP vs Swap guards so Jupiter --redeposit can route via 3m5V1Ufe without touching 88MWfACM/ReserveStake/DrfWXM7a (#1046 Fix #1)', () => {
    const mgr = Keypair.generate().publicKey
    const canonWsol = deriveAta(mgr, WSOL_MINT, TOKEN_PROGRAM)
    const dep = {
      whirlpool: FLAGSHIP_POOL_STR,
      position: FLAGSHIP_POS_STR,
      stakePool: Keypair.generate().publicKey.toBase58(),
      reserveStake: Keypair.generate().publicKey.toBase58(),
      validatorList: Keypair.generate().publicKey.toBase58(),
    }
    const protoPool = Keypair.generate().publicKey.toBase58()
    const { forbiddenLpAccounts, forbiddenSwapAccounts } = buildForbiddenAccountSets({
      protectedPools: new Set([FLAGSHIP_POOL_STR, KEEPER_USDC_POOL_STR, protoPool]),
      canonicalWsolAta331: canonWsol,
      dep,
    })

    const makeIx = (pk: PublicKey) =>
      new TransactionInstruction({
        programId: Keypair.generate().publicKey,
        keys: [{ pubkey: pk, isSigner: false, isWritable: true }],
        data: Buffer.alloc(0),
      })

    // LP guard hard-blocks Flagship pool, Keeper USDC pool, protocol pools, position, StakePool, ReserveStake, DrfWXM7a
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(FLAGSHIP_POOL_STR))], forbiddenLpAccounts, canonWsol, 'lp1')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(KEEPER_USDC_POOL_STR))], forbiddenLpAccounts, canonWsol, 'lp2')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(protoPool))], forbiddenLpAccounts, canonWsol, 'lp3')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(dep.reserveStake))], forbiddenLpAccounts, canonWsol, 'lp4')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(canonWsol)], forbiddenLpAccounts, canonWsol, 'lp5')).toThrow(/canonical WSOL ATA/)

    // Swap guard ALLOWS Jupiter routing via 3m5V1Ufe / 559rsvoX, while STILL hard-blocking 88MWfACM, StakePool, ReserveStake, ValidatorList, DrfWXM7a
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(FLAGSHIP_POOL_STR))], forbiddenSwapAccounts, canonWsol, 'sw1')).not.toThrow()
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(KEEPER_USDC_POOL_STR))], forbiddenSwapAccounts, canonWsol, 'sw2')).not.toThrow()
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(FLAGSHIP_POS_STR))], forbiddenSwapAccounts, canonWsol, 'sw3')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(dep.stakePool))], forbiddenSwapAccounts, canonWsol, 'sw4')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(dep.reserveStake))], forbiddenSwapAccounts, canonWsol, 'sw5')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(new PublicKey(dep.validatorList))], forbiddenSwapAccounts, canonWsol, 'sw6')).toThrow(/protected account/)
    expect(() => assertNoForbiddenAccounts([makeIx(canonWsol)], forbiddenSwapAccounts, canonWsol, 'sw7')).toThrow(/canonical WSOL ATA/)
  })

  test('writeManifestAtomic persists JSON atomically via renameSync with zero leftover tmp files and retry ladder is [44, 34, 24] (#1046 Fixes #2 & #3)', () => {
    expect([...JUP_MAX_ACCOUNTS_RETRY_LADDER]).toEqual([44, 34, 24])
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-borrow-test-'))
    const manifestPath = path.join(tmpDir, 'manifest.json')
    try {
      const sample: BorrowManifest = {
        version: '1.0',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
        targetPullSol: 4.55,
        totalSolRaisedTo12N: 4.62,
        pre12NSol: 0.365,
        postPull12NSol: 4.985,
        entries: [
          {
            whirlpool: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
            position: '2SSXAncb111111111111111111111111111111111111',
            positionMint: 'mint1111111111111111111111111111111111111111',
            positionTokenProgram: TOKEN_2022_PROGRAM.toBase58(),
            nonToroMint: WSOL_MINT.toBase58(),
            nonToroTokenProgram: TOKEN_PROGRAM.toBase58(),
            toroIsA: false,
            liquidityBefore: '1630000000',
            deltaLiquidityPulled: '1222500000',
            pullFrac: 0.75,
            actualNonToroAtomsPulled: '85700000',
            solRaisedTo12N: 0.0857,
            decreaseTxSig: 'sigWsol1',
            swapTxSig: null,
          },
        ],
      }
      writeManifestAtomic(manifestPath, sample)
      const files = fs.readdirSync(tmpDir)
      expect(files).toEqual(['manifest.json'])
      const reloaded = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BorrowManifest
      expect(reloaded.entries.length).toBe(1)
      expect(reloaded.entries[0]!.swapTxSig).toBeNull()
      expect(reloaded.totalSolRaisedTo12N).toBeCloseTo(4.62, 6)

      // Verify --redeposit proportional allocation reads the persisted manifest cleanly
      const allocs = computeRedepositAllocations({ entries: reloaded.entries, availableSolToDeploy: 4.08 })
      expect(allocs.length).toBe(1)
      expect(allocs[0]!.allocSol).toBeCloseTo(4.08, 6)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('source hygiene: 60_orca_v22_buffer_borrow NEVER imports ixWithdrawSol or ixDepositSol and uses atomic writes', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/60_orca_v22_buffer_borrow.ts'), 'utf8')
    expect(src).not.toContain('ixWithdrawSol')
    expect(src).not.toContain('ixDepositSol')
    expect(src).not.toContain('/Users/')
    expect(src).toContain('renameSync')
    expect(src).toContain('NonNativeHasBalance')
    expect(src).toContain('redep-buy-toro')
  })
})

describe('61_v22_accept_managers — Exact 7-Account disc 56 Wire Spec & Fail-Closed CLI (#1003 / #1034)', () => {
  test('fail-closed CLI rejects unknown flags, invalid mint pubkey, low floor, and --execute without DRY_RUN=0', () => {
    expect(() => parseAcceptManagersCli(['--unknown'], { DRY_RUN: '1' })).toThrow(/Unknown CLI flag/)
    expect(() => parseAcceptManagersCli(['--mint', 'not-a-pubkey'], { DRY_RUN: '1' })).toThrow(/Invalid --mint/)
    expect(() => parseAcceptManagersCli(['--floor-sol', '0.15'], { DRY_RUN: '1' })).toThrow(/Invalid --floor-sol/)
    expect(() => parseAcceptManagersCli(['--execute'], { DRY_RUN: '1' })).toThrow(/without DRY_RUN=0/)

    const ok = parseAcceptManagersCli(['--execute'], { DRY_RUN: '0' })
    expect(ok.execute).toBe(true)
    expect(ok.floorSol).toBe(0.25)
  })

  test('deriveLaunchedLstPda matches live mainnet stacc & toroLST-ARpP PDAs bit-exactly', () => {
    const staccMint = new PublicKey('8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq')
    const arppMint = new PublicKey('ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av')
    expect(deriveLaunchedLstPda(staccMint).toBase58()).toBe('GKezbAuppu8KsHwEqxT3ygDwssRGfxSfoahjNgmxNPHJ')
    expect(deriveLaunchedLstPda(arppMint).toBase58()).toBe('CVMAcNmYUkDAJG6Zo2n2imxiXkurhWhUvVbWmZcjkzYS')
  })

  test('buildAcceptStakePoolManagerIx encodes exact 1-byte disc 56 and 7 accounts matching launchpad.rs:2905-2922', () => {
    const curMgr = Keypair.generate().publicKey
    const lstMint = new PublicKey('8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq')
    const lstPda = deriveLaunchedLstPda(lstMint)
    const lstSp = new PublicKey('3xuoskUu4hoQXeokyzn7XhtzRFJaJGCKKn1DG9dxDxwB')
    const feeAta = deriveAta(lstPda, lstMint, TOKEN_2022_PROGRAM)
    const ea = deriveEventAuthorityPda(TORO_PROTOCOL_PROGRAM_ID)

    const ix = buildAcceptStakePoolManagerIx({
      currentManager: curMgr,
      launchedLstPda: lstPda,
      lstStakePoolProgram: SANCTUM_STAKE_POOL_PROGRAM,
      lstStakePool: lstSp,
      newManagerFeeAta: feeAta,
    })

    expect(ix.programId.equals(TORO_PROTOCOL_PROGRAM_ID)).toBe(true)
    expect(ix.data.length).toBe(1)
    expect(ix.data[0]).toBe(DISC_ACCEPT_STAKE_POOL_MANAGER)
    expect(ix.keys.length).toBe(7)
    expect(ix.keys[0]).toEqual({ pubkey: curMgr, isSigner: true, isWritable: false })
    expect(ix.keys[1]).toEqual({ pubkey: lstPda, isSigner: false, isWritable: true })
    expect(ix.keys[2]).toEqual({ pubkey: SANCTUM_STAKE_POOL_PROGRAM, isSigner: false, isWritable: false })
    expect(ix.keys[3]).toEqual({ pubkey: lstSp, isSigner: false, isWritable: true })
    expect(ix.keys[4]).toEqual({ pubkey: feeAta, isSigner: false, isWritable: false })
    expect(ix.keys[5]).toEqual({ pubkey: ea, isSigner: false, isWritable: false })
    expect(ix.keys[6]).toEqual({ pubkey: TORO_PROTOCOL_PROGRAM_ID, isSigner: false, isWritable: false })

    // Full tx includes compute budget + idempotent T22 ATA creation + disc 56
    const txBundle = buildAcceptManagerTxInstructions({
      payer: Keypair.generate().publicKey,
      currentManager: curMgr,
      lstMint,
      launchedLstPda: lstPda,
      lstStakePoolProgram: SANCTUM_STAKE_POOL_PROGRAM,
      lstStakePool: lstSp,
      prioMicroLamports: 5_000,
    })
    expect(txBundle.ixs.length).toBe(4)
    expect(txBundle.newManagerFeeAta.equals(feeAta)).toBe(true)
  })
})
