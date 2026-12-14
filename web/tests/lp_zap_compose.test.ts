import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADDR, concatBytes, writeU64LE } from '../functions/api/_shared'
import { PublicKey, TransactionInstruction } from '../functions/api/_sol'
import {
  LP_ZAP_COMPOSER_PK,
  LP_ZAP_COMPOSER_PROGRAM_ID,
  LP_ZAP_FEE_RECIPIENT_ID,
  TAG_COMPOSE,
  afterComposerFee,
  composeInstructions,
  composerFee,
  composerFeeAta,
  decodeCompose,
  encodeCompose,
  findVerifiedJupiterInAmountOffset,
  relaxJupiterQuotedOutForCompose,
} from '../functions/api/_lpZapCompose'

describe('ETZVHjJs Output-As-Input Single-Approval Composer (#1111)', () => {
  it('encodes and decodes ComposeDescription bit-for-bit identically with 1 bp fee math', () => {
    expect(LP_ZAP_COMPOSER_PROGRAM_ID).toBe('ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ')
    expect(LP_ZAP_FEE_RECIPIENT_ID).toBe('331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth')
    expect(composerFee(1_000_000n)).toBe(100n)
    expect(afterComposerFee(1_000_000n)).toBe(999_900n)
    expect(composerFee(0n)).toBe(0n)

    const payer = new PublicKey('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const usdcMint = new PublicKey(ADDR.USDC_MINT)
    const usdcAta = composerFeeAta(usdcMint)
    const progA = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
    const progB = new PublicKey(ADDR.WRAP_NAV_PINOCCHIO_PROGRAM)

    const ix0 = new TransactionInstruction({
      programId: progA,
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: usdcAta, isSigner: false, isWritable: true },
      ],
      data: concatBytes(Uint8Array.of(14), writeU64LE(50_000_000n)),
    })
    const ix1 = new TransactionInstruction({
      programId: progB,
      keys: [
        { pubkey: usdcAta, isSigner: false, isWritable: true },
        { pubkey: payer, isSigner: true, isWritable: false },
      ],
      data: concatBytes(Uint8Array.of(1), writeU64LE(0n), Uint8Array.of(255)),
    })

    const composed = composeInstructions({
      payer,
      steps: [
        { instruction: ix0, fee: { watch: usdcAta, mint: usdcMint } },
        {
          instruction: ix1,
          patches: [{ dataOffset: 1, watch: usdcAta, fromStep: 0, mode: 0 }],
        },
      ],
      checks: [{ watch: usdcAta, kind: 'min', bound: 1n }],
    })

    expect(composed.programId.equals(LP_ZAP_COMPOSER_PK)).toBe(true)
    expect(composed.keys[0]!.pubkey.equals(payer)).toBe(true)
    expect(composed.keys[0]!.isSigner).toBe(true)
    expect(composed.keys[0]!.isWritable).toBe(true)
    expect(composed.data[0]).toBe(TAG_COMPOSE)

    const decoded = decodeCompose(composed.data)
    expect(decoded.steps.length).toBe(2)
    expect(decoded.steps[0]!.fee).not.toBeNull()
    expect(decoded.steps[1]!.patches.length).toBe(1)
    expect(decoded.steps[1]!.patches[0]!.dataOffset).toBe(1)
    expect(decoded.steps[1]!.patches[0]!.fromStep).toBe(0)
    expect(decoded.checks.length).toBe(1)
    expect(decoded.checks[0]!.bound).toBe(1n)

    // Re-encoding must be byte-for-byte identical
    const reencoded = encodeCompose(decoded)
    expect(Array.from(reencoded)).toEqual(Array.from(composed.data))
  })

  it('verifies Jupiter v6 shared_accounts_route & route in_amount offset strictly without guessing', () => {
    const jupProg = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
    const discShared = Uint8Array.from([193, 32, 155, 51, 65, 214, 156, 129])
    const body = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const inAmt = 5_000_000n
    const quotedOut = 87_745_371n
    const tail = concatBytes(writeU64LE(inAmt), writeU64LE(quotedOut), Uint8Array.from([150, 0, 0]))
    const fullData = concatBytes(discShared, body, tail)

    const hit = findVerifiedJupiterInAmountOffset(jupProg, fullData, inAmt)
    expect(hit).toEqual({ inAmountOffset: fullData.length - 19, quotedOutOffset: fullData.length - 11 })

    // Mismatched amount or unknown discriminator MUST return null (never guess!)
    expect(findVerifiedJupiterInAmountOffset(jupProg, fullData, 999n)).toBeNull()
    expect(findVerifiedJupiterInAmountOffset('11111111111111111111111111111111', fullData, inAmt)).toBeNull()

    const relaxed = relaxJupiterQuotedOutForCompose(
      new TransactionInstruction({ programId: new PublicKey(jupProg), keys: [], data: fullData }),
      hit!.quotedOutOffset,
      1n,
    )
    const dv = new DataView(relaxed.data.buffer, relaxed.data.byteOffset, relaxed.data.byteLength)
    expect(dv.getBigUint64(hit!.inAmountOffset, true)).toBe(inAmt)
    expect(dv.getBigUint64(hit!.quotedOutOffset, true)).toBe(1n)
  })

  it('eliminates all multi-popup signTransaction loops in UI launch and wrap trade components (#1111)', () => {
    const createSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'CreateLaunchpadView.tsx'), 'utf8')
    const viewsSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'WrapLaunchpadViews.tsx'), 'utf8')
    const walletSrc = readFileSync(join(import.meta.dir, '..', 'src', 'hooks', 'useSolanaWallet.ts'), 'utf8')

    expect(walletSrc).toContain('signAndBroadcastBatch')
    expect(walletSrc).toContain('signAllTransactions')
    expect(createSrc).toContain('onSignAndBroadcastBatch')
    expect(viewsSrc).toContain('onSignAndBroadcastBatch')
    // Must NEVER loop per-tx human approval popups!
    expect(createSrc).not.toContain('for (const stepTx of json.walletTransactions)')
    expect(viewsSrc).not.toContain('for (const st of steps)')
    expect(createSrc).not.toContain('2 txs')
  })
})
