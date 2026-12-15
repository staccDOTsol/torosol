import { ADDR } from '../functions/api/_shared'

/** A Token-2022 mint with a transfer fee of `older` until `newerEpoch`, then `newer`. */
export function feeMint(older: number, newer = older, newerEpoch = 0): Uint8Array {
  const d = new Uint8Array(166 + 4 + 108)
  const v = new DataView(d.buffer)
  v.setBigUint64(36, 10_000_000_000n, true)
  d[44] = 9
  d[45] = 1
  d[165] = 1
  v.setUint16(166, 1, true)
  v.setUint16(168, 108, true)
  const base = 170
  v.setBigUint64(base + 72, 0n, true)
  v.setUint16(base + 88, older, true)
  v.setBigUint64(base + 90, BigInt(newerEpoch), true)
  v.setUint16(base + 106, newer, true)
  return d
}

export function clock(epoch: number): Uint8Array {
  const d = new Uint8Array(40)
  new DataView(d.buffer).setBigUint64(16, BigInt(epoch), true)
  return d
}

const b64 = (d: Uint8Array): [string, string] => [Buffer.from(d).toString('base64'), 'base64']

/** Answers only the live toroSOL fee read; every other request fails. Returns a restore function. */
export function serveToroFee(mint = feeMint(500), epoch = 1114): () => void {
  const real = globalThis.fetch
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? 'null'))
    if (body?.method !== 'getMultipleAccounts' || body.params?.[0]?.[0] !== ADDR.TORO_MINT || body.params[0].length !== 2) throw new Error('down')
    return Response.json({
      jsonrpc: '2.0', id: body.id,
      result: { context: { slot: 1 }, value: [
        { owner: ADDR.TOKEN_2022_PROGRAM, data: b64(mint) },
        { owner: 'Sysvar1111111111111111111111111111111111111', data: b64(clock(epoch)) },
      ] },
    })
  }) as unknown as typeof fetch
  return () => { globalThis.fetch = real }
}
