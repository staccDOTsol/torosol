import { describe, expect, test } from 'bun:test'
import zlib from 'zlib'
import {
  ACTION_SPEC_VERSION,
  ACTIONS_JSON_PAYLOAD,
  BLINK_ICON_SIZE,
  handleActionsCrank,
  handleActionsJson,
  handleActionsLaunch,
  handleActionsMint,
  handleActionsSwap,
  MAX_BLINK_TX_BYTES,
  renderBlinkSquareIconPng,
  resetActionHeroCacheForTest,
  SOLANA_MAINNET_CAIP2,
} from '../functions/api/_actions'
import { ADDR, base64ToBytes, type WorkerEnv } from '../functions/api/_shared'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import worker, { type Env } from '../src/worker'

const TEST_WALLET = ADDR.OPERATOR
const PAID_RPC = process.env.HELIUS_RPC_URL || process.env.RPC_URL || ''

function makeStrictZeroKvEnv(): Env {
  const forbiddenKv = {
    get: async () => null,
    put: async () => {
      throw new Error('FORBIDDEN: KV write detected!')
    },
    delete: async () => {
      throw new Error('FORBIDDEN: KV delete detected!')
    },
  } as unknown as KVNamespace

  return {
    PUBLIC_ORIGIN: 'https://torosol.fun',
    ...(PAID_RPC ? { HELIUS_RPC_URL: PAID_RPC } : {}),
    TOROSOL_KV: forbiddenKv,
    ASSETS: { fetch: async () => new Response('<html><head></head><body>ok</body></html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher,
  }
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext
}

function assertSpecV22Headers(res: Response) {
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
  expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST')
  expect(res.headers.get('Access-Control-Allow-Methods')).toContain('OPTIONS')
  const allowHeaders = res.headers.get('Access-Control-Allow-Headers') || ''
  expect(allowHeaders).toContain('Content-Type')
  expect(allowHeaders).toContain('Authorization')
  expect(allowHeaders).toContain('X-Accept-Action-Version')
  expect(allowHeaders).toContain('X-Accept-Blockchain-Ids')
  const exposeHeaders = res.headers.get('Access-Control-Expose-Headers') || ''
  expect(exposeHeaders).toContain('X-Action-Version')
  expect(exposeHeaders).toContain('X-Blockchain-Ids')
  expect(res.headers.get('X-Action-Version')).toBe(ACTION_SPEC_VERSION)
  expect(res.headers.get('X-Blockchain-Ids')).toBe(SOLANA_MAINNET_CAIP2)
}

describe('Solana Actions v2.2 & Dialect Blinks Compliance (0 KV writes, 0 em dashes)', () => {
  const env = makeStrictZeroKvEnv()

  test('1. /actions.json & /.well-known/actions.json via Worker comply with Spec v2.2 & CORS', async () => {
    const optRes = handleActionsJson('OPTIONS')
    expect(optRes.status).toBe(204)
    assertSpecV22Headers(optRes)

    for (const path of ['/actions.json', '/.well-known/actions.json']) {
      const getRes = await worker.fetch(new Request(`https://torosol.fun${path}`), env, makeCtx())
      expect(getRes.status).toBe(200)
      assertSpecV22Headers(getRes)
      const raw = await getRes.text()
      expect(raw).not.toContain('\u2014')
      const json = JSON.parse(raw)
      expect(Array.isArray(json.rules)).toBe(true)
      expect(json.rules.length).toBe(ACTIONS_JSON_PAYLOAD.rules.length)
      expect(json.rules.some((r: any) => r.pathPattern === '/mint' && r.apiPath === '/api/actions/mint')).toBe(true)
      expect(json.rules.some((r: any) => r.pathPattern === '/token/*' && r.apiPath === '/api/actions/mint/*')).toBe(true)
    }
  })

  test('2. All 4 Action GET & OPTIONS endpoints return valid v2.2 cards with live copy, 0 em dashes, 0 KV writes', async () => {
    resetActionHeroCacheForTest()
    const cases = [
      { path: '/api/actions/mint' },
      { path: '/api/actions/mint/stacc' },
      { path: '/api/actions/swap' },
      { path: '/api/actions/crank' },
      { path: '/api/actions/launch' },
    ]

    for (const c of cases) {
      const opt = await worker.fetch(new Request(`https://torosol.fun${c.path}`, { method: 'OPTIONS' }), env, makeCtx())
      expect(opt.status).toBe(204)
      assertSpecV22Headers(opt)

      const res = await worker.fetch(new Request(`https://torosol.fun${c.path}`), env, makeCtx())
      expect(res.status).toBe(200)
      assertSpecV22Headers(res)
      const text = await res.text()
      expect(text).not.toContain('\u2014')
      expect(text).not.toContain('\u2013')

      const body = JSON.parse(text)
      expect(body.type).toBe('action')
      expect(body.icon).toStartWith('https://torosol.fun/api/og/blink/')
      expect(body.description).toContain('100% on-chain backed')
      expect(Array.isArray(body.links?.actions)).toBe(true)
      expect(body.links.actions.length).toBeGreaterThan(0)
    }
  }, 20_000)

  test('3. ActionError returns spec-compliant { message } JSON + v2.2 headers on invalid account', async () => {
    const badReq = new Request('https://torosol.fun/api/actions/mint?amount=0.1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: 'not-a-valid-pubkey' }),
    })
    const res = await handleActionsMint(badReq, env as WorkerEnv)
    expect(res.status).toBe(400)
    assertSpecV22Headers(res)
    const errJson = (await res.json()) as { message?: string; error?: string }
    expect(typeof errJson.message).toBe('string')
    expect(errJson.error).toBeUndefined()
  })

  test('4. prepare-create deterministic nonceHex keeps identical pubkeys across chained LST steps + 1-tx Wrap', async () => {
    if (!PAID_RPC) return
    const nonce = 'a1b2c3d4e5'
    const c1 = await handlePrepareCreate(env, {
      creator: TEST_WALLET,
      mode: 'lst',
      name: 'Chain Test SOL',
      symbol: 'chnSOL',
      seedSol: 0.1,
      bootstrapPool: false,
      nonceHex: nonce,
    })
    const c2 = await handlePrepareCreate(env, {
      creator: TEST_WALLET,
      mode: 'lst',
      name: 'Chain Test SOL',
      symbol: 'chnSOL',
      seedSol: 0.1,
      bootstrapPool: false,
      nonceHex: nonce,
    })
    expect(c1.mint).toBe(c2.mint)
    expect(c1.launchStatePda).toBe(c2.launchStatePda)

    const wrapReq = new Request(
      `https://torosol.fun/api/actions/launch?mode=wrap&underlying=${ADDR.USDC_MINT}&symbol=toroTEST&name=Toro%20Test%20Wrap&aggro=most-aggro`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: TEST_WALLET }),
      },
    )
    const wrapRes = await handleActionsLaunch(wrapReq, env)
    expect(wrapRes.status).toBe(200)
    assertSpecV22Headers(wrapRes)
    const wrapJson = (await wrapRes.json()) as any
    expect(wrapJson.type).toBe('transaction')
    expect(base64ToBytes(wrapJson.transaction).length).toBeLessThanOrEqual(MAX_BLINK_TX_BYTES)

    const lstReq = new Request(
      `https://torosol.fun/api/actions/launch?mode=lst&step=1&nonce=${nonce}&symbol=bullSOL&name=Bull%20Staked%20SOL&seedSol=0.1&aggro=most-aggro`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: TEST_WALLET }),
      },
    )
    const lstRes = await handleActionsLaunch(lstReq, env)
    expect(lstRes.status).toBe(200)
    const lstJson = (await lstRes.json()) as any
    expect(lstJson.links?.next?.type).toBe('post')
    expect(lstJson.links?.next?.href).toContain(`/api/actions/launch/next?mode=lst&step=2&nonce=${nonce}`)
  }, 25_000)

  test('5. Live Mainnet POST /api/actions/mint & /swap build real <= 1232B wallet-safe txs', async () => {
    if (!PAID_RPC) return
    const mintRes = await handleActionsMint(
      new Request('https://torosol.fun/api/actions/mint?mint=torosol&amount=0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: TEST_WALLET }),
      }),
      env,
    )
    expect(mintRes.status).toBe(200)
    assertSpecV22Headers(mintRes)
    const mintJson = (await mintRes.json()) as any
    expect(base64ToBytes(mintJson.transaction).length).toBeLessThanOrEqual(MAX_BLINK_TX_BYTES)

    const swapRes = await handleActionsSwap(
      new Request('https://torosol.fun/api/actions/swap?in=SOL&out=toroSOL&amount=0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: TEST_WALLET }),
      }),
      env,
    )
    expect(swapRes.status).toBe(200)
    assertSpecV22Headers(swapRes)
    const swapJson = (await swapRes.json()) as any
    expect(base64ToBytes(swapJson.transaction).length).toBeLessThanOrEqual(MAX_BLINK_TX_BYTES)
  }, 25_000)

  test('6. 640x640 Blink Square PNG Icons serve via Worker < 100KB with CORS * and valid RFC 1950 PNG', async () => {
    const png = await renderBlinkSquareIconPng({
      accentRgb: [16, 185, 129],
      sparkline: [1.0, 1.25, 1.65, 2.04, 2.362],
    })
    expect(png.length).toBeGreaterThan(1000)
    expect(png.length).toBeLessThan(100_000)
    const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
    expect(dv.getUint32(16, false)).toBe(BLINK_ICON_SIZE)
    expect(dv.getUint32(20, false)).toBe(BLINK_ICON_SIZE)
    const idatLen = dv.getUint32(33, false)
    const inflated = zlib.inflateSync(Buffer.from(png.subarray(41, 41 + idatLen)))
    expect(inflated.length).toBe(BLINK_ICON_SIZE * (1 + BLINK_ICON_SIZE * 4))

    const res = await worker.fetch(new Request('https://torosol.fun/api/og/blink/mint.png'), env, makeCtx())
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const buf = new Uint8Array(await res.arrayBuffer())
    expect(buf.length).toBeLessThan(100_000)
  }, 15_000)
})
