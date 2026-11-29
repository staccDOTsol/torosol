import { type WorkerEnv } from './_shared'

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const upgrade = request.headers.get('Upgrade')
  if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 })
  }

  const wsUrl =
    env.WS_RPC_URL ||
    (env.RPC_URL ? env.RPC_URL.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') : 'wss://api.mainnet-beta.solana.com')

  const upstreamRes = await fetch(wsUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), {
    headers: { Upgrade: 'websocket' },
  })
  const upstream = (upstreamRes as any).webSocket as WebSocket | undefined
  if (!upstream) {
    return new Response('Upstream WebSocket unavailable', { status: 502 })
  }

  const pair = new WebSocketPair()
  const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
  ;(server as any).accept()
  ;(upstream as any).accept()

  server.addEventListener('message', (ev) => {
    try {
      upstream.send(ev.data as string)
    } catch {}
  })
  upstream.addEventListener('message', (ev) => {
    try {
      server.send(ev.data as string)
    } catch {}
  })
  server.addEventListener('close', () => {
    try {
      upstream.close()
    } catch {}
  })
  upstream.addEventListener('close', () => {
    try {
      server.close()
    } catch {}
  })

  return new Response(null, { status: 101, webSocket: client } as any)
}
