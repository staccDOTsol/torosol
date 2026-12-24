import { ADDR, base64ToBytes, parseMintT22, readU16LE, readU64LE, rpcCall, type WorkerEnv } from './_shared'
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from './_sol'
import type { ParsedWrapVaultOnChain } from './prepare-wrap-trade'
import type { ParsedPinocchioBackpointer } from './_pinocchioWrap'

// Source layout (toro-common / toro-protocol) is not independently matched to
// the deployed binary. Consequently these are code-derived fee-cap scenarios,
// never executable minima nor promised maximum investment loss.
const fee = (n: bigint, bps: number) => (n * BigInt(bps) + 9999n) / 10000n
const keyAt = (d: Uint8Array, off: number) => new PublicKey(d.subarray(off, off + 32)).toBase58()
type Acc = { owner: string; executable: boolean; data: [string, string] }

function transferFee(n: bigint, mint: Uint8Array, epoch: bigint, owner: string): bigint {
  if (owner === ADDR.TOKEN_PROGRAM) return 0n
  if (owner !== ADDR.TOKEN_2022_PROGRAM) throw new Error('Unsupported underlying token program')
  if (mint.length === 82) return 0n
  if (mint.length < 166 || mint[165] !== 1) throw new Error('Invalid underlying mint')
  for (let o = 166; o + 4 <= mint.length;) {
    const typ = readU16LE(mint, o), len = readU16LE(mint, o + 2), off = o + 4
    if (typ === 0) break
    if (off + len > mint.length) throw new Error('Invalid underlying mint extension')
    if (typ === 1) {
      if (len !== 108) throw new Error('Invalid transfer fee extension')
      const newer = epoch >= readU64LE(mint, off + 90)
      const bps = readU16LE(mint, off + (newer ? 106 : 88))
      const max = readU64LE(mint, off + (newer ? 98 : 80))
      if (bps > 10000) throw new Error('Invalid transfer fee rate')
      const charge = fee(n, bps)
      return charge > max ? max : charge
    }
    o = off + len
  }
  return 0n
}

export async function quoteBackingRoundTrip(env: WorkerEnv, mint: string, amount: number, v: ParsedWrapVaultOnChain | null, bp: ParsedPinocchioBackpointer | null) {
  const wrapper = v?.programId === ADDR.TORO_PROTOCOL_V2_PROGRAM ? v : bp
  if (!wrapper || wrapper.wrappedMint !== mint) throw new Error('No active wrapping route identified')
  const pinocchio = wrapper === bp
  const program = pinocchio ? ADDR.WRAP_NAV_PINOCCHIO_PROGRAM : ADDR.TORO_PROTOCOL_V2_PROGRAM
  const keys = [wrapper.pda, mint, wrapper.unwrappedMint, wrapper.escrow, program, SYSVAR_CLOCK_PUBKEY.toBase58()]
  const state = await rpcCall<{ context:{slot:number}; value:Array<Acc|null> }>(env,'getMultipleAccounts',[keys,{encoding:'base64',commitment:'confirmed'}])
  const [vault, wrapped, underlying, escrow, executable, clock] = state.value
  if (!vault || !wrapped || !underlying || !escrow || !clock || !executable?.executable ||
    vault.owner !== program || wrapped.owner !== ADDR.TOKEN_2022_PROGRAM ||
    underlying.owner !== wrapper.unwrappedTokenProgram || escrow.owner !== underlying.owner ||
    clock.owner !== 'Sysvar1111111111111111111111111111111111111') throw new Error('Live wrapper account ownership/executable check failed')
  const vd = base64ToBytes(vault.data[0]), md = base64ToBytes(wrapped.data[0]), ud = base64ToBytes(underlying.data[0]), ed = base64ToBytes(escrow.data[0]), cd = base64ToBytes(clock.data[0])
  if (md.length < 82 || ud.length < 82 || ed.length < 72 || cd.length !== 40 ||
      md[45] !== 1 || ud[45] !== 1 || keyAt(ed,0) !== wrapper.unwrappedMint ||
      md[44] !== ud[44] || ud[44]! > 9) throw new Error('Invalid live backing/mint account')
  const epoch = readU64LE(cd,16), decimals = ud[44]!, scale = 10 ** decimals
  const supply = readU64LE(md,36), escrowAtoms = readU64LE(ed,64)
  if (supply <= 0n || escrowAtoms <= 0n) throw new Error('No live nonzero wrapper backing')
  const n = BigInt(Math.floor(amount * scale))
  if (n <= 0n || n > 0xffffffffffffffffn) throw new Error('Invalid underlying amount')
  if (pinocchio && (vd.length < 136 || keyAt(vd,0) !== wrapper.unwrappedMint || keyAt(vd,32) !== wrapper.escrow || keyAt(vd,64) !== wrapper.unwrappedTokenProgram)) throw new Error('Live backpointer layout mismatch')
  let buyBps = 0, sellBps = 0
  if (!pinocchio) {
    if (vd.length !== 1744 || keyAt(vd,8) !== wrapper.unwrappedMint || keyAt(vd,72) !== mint || keyAt(vd,104) !== wrapper.escrow) throw new Error('Live vault layout mismatch')
    const flags = vd[1737]!, current = readU16LE(vd,1738), configuredMax = readU16LE(vd,1742)
    const unwrapCurrent = readU16LE(vd,512), unwrapMax = readU16LE(vd,516)
    const slotEnabled = vd[644] !== 0
    const slotCap = slotEnabled ? Math.max(readU16LE(vd,634),readU16LE(vd,640)) : 0
    if ([current,configuredMax,unwrapCurrent,unwrapMax].some(x => x > 1000) || slotCap > 10000) throw new Error('Unsupported live vault fee configuration')
    buyBps = Math.min(5000, ((flags & 1) ? Math.max(current,configuredMax) : 0) + slotCap)
    sellBps = Math.min(5000, Math.max(unwrapCurrent,unwrapMax) + slotCap)
  }
  const tIn = transferFee(n,ud,epoch,underlying.owner)
  const received = n - tIn
  const mintFee = fee(received,buyBps)
  const shares = (received-mintFee)*supply/escrowAtoms
  // Monotonic backing-floor lower bound at the observed pre-trade ratio.
  // The actual post-mint floor may improve; no wrapped T22 transfer occurs
  // when the route mints to the recipient then burns directly from them.
  const grossReturn = shares*escrowAtoms/supply
  const exitFee = fee(grossReturn,sellBps)
  const beforeTransfer = grossReturn-exitFee
  const transferOut = transferFee(beforeTransfer,ud,epoch,underlying.owner)
  const returned = beforeTransfer-transferOut
  if (shares <= 0n || returned <= 0n) throw new Error('Amount too small for positive round trip')
  const baseSymbol = wrapper.unwrappedMint === ADDR.WSOL_MINT ? 'SOL' : wrapper.unwrappedMint === ADDR.USDC_MINT ? 'USDC' : wrapper.unwrappedMint === ADDR.TORO_MINT ? 'toroSOL' : wrapper.unwrappedMint.slice(0,4)+'…'
  return { ok:true, quoteOnly:true, riskSnapshot:{source:'mainnet-backing-and-code-derived-fee-scenario',slot:state.context.slot,program,mint,baseMint:wrapper.unwrappedMint,baseSymbol,input:Number(n)/scale,returned:Number(returned)/scale,loss:Number(n-returned)/scale,buyBps,sellBps,underlyingTransferIn:Number(tIn)/scale,underlyingTransferOut:Number(transferOut)/scale,wrappedTransferFeeBps:parseMintT22(md,Number(epoch)).transferFeeBps, note:'Direct underlying wrap → burn/redeem only. On-chain backing and fee fields observed; source-to-deployed binary match unverified. Network/rent, market conversion, protocol and underlying risk excluded.'} }
}
