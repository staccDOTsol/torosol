import {
  HOLOSOL_DEFAULT_WS_URL,
  fetchHolosolWsTicketUrl,
  maybeTriggerHolosolHealthRefresh,
  resolveWsEndpoints,
  tripWsEndpoint,
  type WorkerEnv,
} from './_shared'

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const upgrade = request.headers.get('Upgrade')
  if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 })
  }

  let upstream: WebSocket | undefined

  // 1. Primary: Holosol WebSocket (direct fleet-token Bearer auth when HOLOSOL_FLEET_TOKEN is set, else x402 v2 ticket)
  const holosolTicketWs = await fetchHolosolWsTicketUrl(env)
  if (holosolTicketWs) {
    try {
      const httpUrl = holosolTicketWs.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:')
      const fleetToken = (env.HOLOSOL_FLEET_TOKEN || '').trim()
      const wsHeaders: Record<string, string> = { Upgrade: 'websocket' }
      if (fleetToken && !holosolTicketWs.includes('ticket=')) {
        wsHeaders['Authorization'] = `Bearer ${fleetToken}`
        wsHeaders['X-Holosol-App'] = 'torosol.fun'
      }
      const upstreamRes = await fetch(httpUrl, {
        headers: wsHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      })
      const sock = (upstreamRes as any).webSocket as WebSocket | undefined
      if (upstreamRes.status === 101 && sock) {
        upstream = sock
      } else {
        tripWsEndpoint(HOLOSOL_DEFAULT_WS_URL, `WS HTTP ${upstreamRes.status}`, upstreamRes.status)
        try {
          await upstreamRes.body?.cancel()
        } catch {}
      }
    } catch (e: any) {
      tripWsEndpoint(HOLOSOL_DEFAULT_WS_URL, e?.message || 'Holosol WS connect failed')
    }
  }

  // 2. Failover: non-default public WSS pool (wss://solana-rpc.publicnode.com -> last-resort fallback)
  if (!upstream) {
    maybeTriggerHolosolHealthRefresh(env)
    const wsUrls = resolveWsEndpoints(env)
    for (const wsUrl of wsUrls) {
      try {
        const httpUrl = wsUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:')
        const upstreamRes = await fetch(httpUrl, {
          headers: { Upgrade: 'websocket' },
          redirect: 'manual',
          signal: AbortSignal.timeout(5_000),
        })
        const sock = (upstreamRes as any).webSocket as WebSocket | undefined
        if (upstreamRes.status === 101 && sock) {
          upstream = sock
          break
        }
        tripWsEndpoint(wsUrl, `WS HTTP ${upstreamRes.status}`, upstreamRes.status)
        try {
          await upstreamRes.body?.cancel()
        } catch {}
      } catch (e: any) {
        tripWsEndpoint(wsUrl, e?.message || 'WS connect failed')
      }
    }
  }

  if (!upstream) {
    return new Response('Upstream WebSocket unavailable', { status: 502 })
  }

  const pair = new WebSocketPair()
  const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
  ;(server as any).accept()
  ;(upstream as any).accept()

  server.addEventListener('message', (ev) => {
    try {
      upstream!.send(ev.data as string)
    } catch {}
  })
  upstream.addEventListener('message', (ev) => {
    try {
      server.send(ev.data as string)
    } catch {}
  })
  server.addEventListener('close', () => {
    try {
      upstream!.close()
    } catch {}
  })
  upstream.addEventListener('close', () => {
    try {
      server.close()
    } catch {}
  })

  return new Response(null, { status: 101, webSocket: client } as any)
}
