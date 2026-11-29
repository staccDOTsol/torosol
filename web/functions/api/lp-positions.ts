import { PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  jsonResponse,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  computeAmountsForLiquidity,
  derivePositionPda,
  deriveTickArrayPda,
  getStartTickIndex,
  isSplashPool,
  ixUpdateFeesAndRewardsEdge,
  KNOWN_MINTS_EDGE,
  OUR_CONFIG_SET_EDGE,
  parseMintEdge,
  parsePositionEdge,
  parseWhirlpoolEdge,
  sqrtPriceX64ToPrice,
  tickIndexToPrice,
} from './_orca'

type RpcTokenAcc = { pubkey: string; account: { data: [string, string]; owner: string } }
type RpcAccountInfo = { data: [string, string]; owner: string } | null

export async function handleLpPositions(env: WorkerEnv, ownerStr: string) {
  const ownerPk = new PublicKey(ownerStr.trim())

  const [splRes, t22Res, epochInfo, bhRes] = await Promise.all([
    rpcCall<{ value: RpcTokenAcc[] }>(env, 'getTokenAccountsByOwner', [
      ownerPk.toBase58(),
      { programId: ADDR.TOKEN_PROGRAM },
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ value: RpcTokenAcc[] }>(env, 'getTokenAccountsByOwner', [
      ownerPk.toBase58(),
      { programId: ADDR.TOKEN_2022_PROGRAM },
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const candidates: Array<{
    positionPda: PublicKey
    positionMint: PublicKey
    positionTokenAccount: PublicKey
    positionTokenProgram: string
    isToken2022Position: boolean
  }> = []

  const scanList = (rows: RpcTokenAcc[] | undefined, prog: string, isT22: boolean) => {
    for (const row of rows ?? []) {
      const b = base64ToBytes(row.account.data[0])
      if (b.length < 72) continue
      const amount = readU64LE(b, 64)
      if (amount !== 1n) continue
      const mint = new PublicKey(b.subarray(0, 32))
      candidates.push({
        positionPda: derivePositionPda(mint),
        positionMint: mint,
        positionTokenAccount: new PublicKey(row.pubkey),
        positionTokenProgram: prog,
        isToken2022Position: isT22,
      })
    }
  }

  scanList(t22Res?.value, ADDR.TOKEN_2022_PROGRAM, true)
  scanList(splRes?.value, ADDR.TOKEN_PROGRAM, false)

  if (candidates.length === 0) return { owner: ownerPk.toBase58(), positions: [] }

  // Batch lookup Position PDAs in chunks of 100
  const found: Array<{
    meta: (typeof candidates)[number]
    pos: ReturnType<typeof parsePositionEdge>
  }> = []

  for (let i = 0; i < candidates.length; i += 100) {
    const slice = candidates.slice(i, i + 100)
    const res = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      slice.map((c) => c.positionPda.toBase58()),
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    slice.forEach((meta, idx) => {
      const acc = res?.value?.[idx]
      if (!acc || acc.owner !== ADDR.ORCA_PROGRAM || !acc.data?.[0]) return
      const bytes = base64ToBytes(acc.data[0])
      if (bytes.length < 216) return
      found.push({ meta, pos: parsePositionEdge(bytes) })
    })
  }

  if (found.length === 0) return { owner: ownerPk.toBase58(), positions: [] }

  // Fetch all unique whirlpools
  const wpAddrs = Array.from(new Set(found.map((f) => f.pos.whirlpool.toBase58())))
  const wpRes = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
    wpAddrs,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const wpMap = new Map<string, ReturnType<typeof parseWhirlpoolEdge>>()
  wpAddrs.forEach((a, i) => {
    const raw = wpRes?.value?.[i]?.data?.[0]
    if (raw) wpMap.set(a, parseWhirlpoolEdge(base64ToBytes(raw)))
  })

  // Fetch all unique mints for decimals
  const mintSet = new Set<string>()
  for (const wp of wpMap.values()) {
    mintSet.add(wp.tokenMintA.toBase58())
    mintSet.add(wp.tokenMintB.toBase58())
  }
  const mintArr = Array.from(mintSet)
  const mintRes = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
    mintArr,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const mintDecMap = new Map<string, number>()
  mintArr.forEach((m, i) => {
    const acc = mintRes?.value?.[i]
    if (acc?.data?.[0]) {
      mintDecMap.set(m, parseMintEdge(acc.owner, base64ToBytes(acc.data[0]), epochInfo.epoch).decimals)
    }
  })

  // Simulate updateFeesAndRewards for up to 12 active positions so displayed fees are 100% live!
  const positions = await Promise.all(
    found.slice(0, 24).map(async ({ meta, pos }, idx) => {
      const wpAddr = pos.whirlpool.toBase58()
      const wp = wpMap.get(wpAddr)
      if (!wp) return null

      const mA = wp.tokenMintA.toBase58()
      const mB = wp.tokenMintB.toBase58()
      const decA = mintDecMap.get(mA) ?? 9
      const decB = mintDecMap.get(mB) ?? 9
      const symA = KNOWN_MINTS_EDGE[mA] ?? mA.slice(0, 6)
      const symB = KNOWN_MINTS_EDGE[mB] ?? mB.slice(0, 6)

      let feeOwedA = pos.feeOwedA
      let feeOwedB = pos.feeOwedB

      if (pos.liquidity > 0n && idx < 12) {
        try {
          const taLow = deriveTickArrayPda(pos.whirlpool, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
          const taUp = deriveTickArrayPda(pos.whirlpool, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
          const ix = ixUpdateFeesAndRewardsEdge(pos.whirlpool, meta.positionPda, taLow, taUp)
          const msg = new TransactionMessage({
            payerKey: ownerPk,
            recentBlockhash: bhRes.value.blockhash,
            instructions: [ix],
          }).compileToV0Message()
          const vtx = new VersionedTransaction(msg)
          const sim = await rpcCall<{
            value: { err: unknown; accounts?: Array<{ data?: [string, string] } | null> }
          }>(env, 'simulateTransaction', [
            bytesToBase64(vtx.serialize()),
            {
              encoding: 'base64',
              sigVerify: false,
              replaceRecentBlockhash: true,
              commitment: 'confirmed',
              accounts: { encoding: 'base64', addresses: [meta.positionPda.toBase58()] },
            },
          ])
          const postData = sim?.value?.accounts?.[0]?.data?.[0]
          if (sim?.value?.err === null && postData) {
            const updated = parsePositionEdge(base64ToBytes(postData))
            feeOwedA = updated.feeOwedA
            feeOwedB = updated.feeOwedB
          }
        } catch {
          // keep on-chain checkpoint feeOwedA/B
        }
      }

      const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
      const inRange = wp.tickCurrentIndex >= pos.tickLowerIndex && wp.tickCurrentIndex < pos.tickUpperIndex
      const splash = isSplashPool(wp.tickSpacing)
      const isToroQuote = mB === ADDR.TORO_MINT && (mA === ADDR.WSOL_MINT || mA === ADDR.USDC_MINT)
      const rawSpot = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
      const rawLow = tickIndexToPrice(pos.tickLowerIndex, decA, decB)
      const rawHigh = tickIndexToPrice(pos.tickUpperIndex, decA, decB)

      return {
        positionPda: meta.positionPda.toBase58(),
        positionMint: meta.positionMint.toBase58(),
        positionTokenAccount: meta.positionTokenAccount.toBase58(),
        positionTokenProgram: meta.positionTokenProgram,
        isToken2022Position: meta.isToken2022Position,
        whirlpool: wpAddr,
        config: wp.whirlpoolsConfig.toBase58(),
        isOurConfig: OUR_CONFIG_SET_EDGE.has(wp.whirlpoolsConfig.toBase58()),
        pair: `${symA} / ${symB}`,
        symbolA: symA,
        symbolB: symB,
        mintA: mA,
        mintB: mB,
        decimalsA: decA,
        decimalsB: decB,
        tickSpacing: wp.tickSpacing,
        isSplash: splash,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange,
        liquidity: pos.liquidity.toString(),
        amountA: Number(reqA) / Math.pow(10, decA),
        amountB: Number(reqB) / Math.pow(10, decB),
        feeOwedA: Number(feeOwedA) / Math.pow(10, decA),
        feeOwedB: Number(feeOwedB) / Math.pow(10, decB),
        feeOwedRawA: feeOwedA.toString(),
        feeOwedRawB: feeOwedB.toString(),
        minHumanPrice: splash ? 0 : isToroQuote ? 1 / rawHigh : rawLow,
        maxHumanPrice: splash ? Infinity : isToroQuote ? 1 / rawLow : rawHigh,
        spotHumanPrice: isToroQuote ? (rawSpot > 0 ? 1 / rawSpot : 0) : rawSpot,
      }
    }),
  )

  const clean = positions
    .filter((p): p is NonNullable<typeof p> => p !== null)
    .sort((a, b) => Number(b.isOurConfig) - Number(a.isOurConfig) || Number(BigInt(b.liquidity) > 0n) - Number(BigInt(a.liquidity) > 0n))

  return { owner: ownerPk.toBase58(), positions: clean }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const owner = url.searchParams.get('owner')
    if (!owner) return jsonResponse({ error: 'Missing owner query param', positions: [] }, 400)
    const result = await handleLpPositions(env, owner)
    return jsonResponse(result, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'lp-positions failed', positions: [] }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
