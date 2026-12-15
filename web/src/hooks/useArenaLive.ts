import { useCallback, useEffect, useRef, useState } from 'react'
import { CHAIN } from '../lib/constants'
import type { ArenaEvent, ArenaEventKind, ArenaState, Vol24hBreakdown } from '../lib/types'

const WS_REFRESH_COOLDOWN_MS = 4_500
const STATE_MAX_AGE_MS = 15 * 60_000

export function useArenaLive(args: {
  onDetonate: (ev: ArenaEvent, combo: number) => void
  onSlotBeat: (slot: number) => void
}) {
  const [state, setState] = useState<ArenaState | null>(null)
  const [events, setEvents] = useState<ArenaEvent[]>([])
  const [wsStatus, setWsStatus] = useState<'CONNECTING' | 'LIVE' | 'RECONNECTING'>('CONNECTING')
  const [liveSlot, setLiveSlot] = useState(0)
  const [combo, setCombo] = useState(0)
  const [heat, setHeat] = useState(0)
  const [wsHits, setWsHits] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const seenSigs = useRef(new Set<string>())
  const comboRef = useRef(0)
  const comboTimer = useRef<number | null>(null)
  const lastRefreshMs = useRef(0)
  const pendingRefresh = useRef<number | null>(null)
  const lastGoodVolRef = useRef<{ usd: number; breakdown?: Vol24hBreakdown } | null>(null)

  const onDetonateRef = useRef(args.onDetonate)
  const onSlotBeatRef = useRef(args.onSlotBeat)
  onDetonateRef.current = args.onDetonate
  onSlotBeatRef.current = args.onSlotBeat

  const pushFirehoseEvent = useCallback((ev: ArenaEvent) => {
    const nextCombo = Math.min(12, comboRef.current + 1)
    comboRef.current = nextCombo
    setCombo(nextCombo)
    setHeat((h) => Math.min(100, h + (ev.kind === 'BURN_CRANK' || ev.kind === 'BURN_TO_NAV' ? 38 : 24)))
    if (comboTimer.current) window.clearTimeout(comboTimer.current)
    comboTimer.current = window.setTimeout(() => {
      comboRef.current = 0
      setCombo(0)
    }, 14_000)
    seenSigs.current.add(ev.signature)
    setEvents((prev) => [{ ...ev, id: ev.id || ev.signature, isNew: true }, ...prev.filter((p) => p.signature !== ev.signature)].slice(0, 35))
    onDetonateRef.current(ev, nextCombo)
  }, [])

  const refreshNow = useCallback(async () => {
    lastRefreshMs.current = Date.now()
    try {
      const res = await fetch('/api/state', { cache: 'no-store' })
      if (!res.ok) throw new Error(`State HTTP ${res.status}`)
      const next = (await res.json()) as ArenaState & { stale?: boolean }
      if (next.prices.vol24hSource === 'unavailable') next.prices.vol24hUsd = null

      // Client-side retention guard: NEVER let a transient 0 or degraded response wipe a good 24h DEX volume!
      if (next.prices.vol24hUsd !== null && next.prices.vol24hUsd > 0 && next.prices.vol24hSource !== 'unavailable') {
        lastGoodVolRef.current = {
          usd: next.prices.vol24hUsd,
          breakdown: next.prices.vol24hBreakdown,
        }
      } else if (lastGoodVolRef.current && lastGoodVolRef.current.usd > 0) {
        next.prices.vol24hUsd = lastGoodVolRef.current.usd
        next.prices.vol24hSource = 'stale-retained'
        if (lastGoodVolRef.current.breakdown) {
          next.prices.vol24hBreakdown = {
            ...lastGoodVolRef.current.breakdown,
            source: 'stale-retained',
          }
        }
      }

      setState(next)
      setError(next.stale ? 'showing the last measured values' : null)
      if (next.epoch.slot > 0) setLiveSlot((s) => Math.max(s, next.epoch.slot))

      setEvents((prev) => {
        if (prev.length === 0) {
          for (const e of next.recentEvents) seenSigs.current.add(e.signature)
          return next.recentEvents.map((e) => ({ ...e, id: e.signature }))
        }
        const existing = new Set(prev.map((e) => e.signature))
        const incoming = next.recentEvents
          .filter((e) => !existing.has(e.signature))
          .map((e) => ({ ...e, id: e.signature, isNew: true }))
        for (const e of incoming) seenSigs.current.add(e.signature)
        return incoming.length > 0 ? [...incoming, ...prev].slice(0, 35) : prev
      })
    } catch (e: any) {
      setError(e?.message || 'RPC sync paused')
      // Values older than this are no longer shown as the current floor.
      setState((prev) => (prev && Date.now() - Date.parse(prev.fetchedAt) < STATE_MAX_AGE_MS ? prev : null))
    }
  }, [])

  // Debounced WS-triggered refresh (fixes the unthrottled WS -> /api/state -> GeckoTerminal 429 storm!)
  const scheduleRefresh = useCallback(() => {
    const elapsed = Date.now() - lastRefreshMs.current
    if (elapsed >= WS_REFRESH_COOLDOWN_MS) {
      void refreshNow()
      return
    }
    if (pendingRefresh.current !== null) return
    pendingRefresh.current = window.setTimeout(() => {
      pendingRefresh.current = null
      void refreshNow()
    }, WS_REFRESH_COOLDOWN_MS - elapsed)
  }, [refreshNow])

  // Heat decay
  useEffect(() => {
    const t = window.setInterval(() => {
      setHeat((h) => (h > 0 ? Math.max(0, h - 2.2) : 0))
    }, 500)
    return () => window.clearInterval(t)
  }, [])

  // Periodic state poll (18s)
  useEffect(() => {
    void refreshNow()
    const t = window.setInterval(() => void refreshNow(), 18_000)
    return () => {
      window.clearInterval(t)
      if (pendingRefresh.current !== null) window.clearTimeout(pendingRefresh.current)
    }
  }, [refreshNow])

  // WebSocket firehose
  useEffect(() => {
    let ws: WebSocket | null = null
    let closed = false
    let backoff = 1500
    let reconnectTimer: number | null = null

    const hydrateSignature = async (sig: string, fallbackKind: ArenaEventKind, fallbackLabel: string) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 1200 * attempt))
        try {
          const r = await fetch(`/api/tx?sig=${encodeURIComponent(sig)}`)
          if (r.status === 200) {
            const parsed = (await r.json()) as ArenaEvent
            pushFirehoseEvent({ ...parsed, id: sig })
            scheduleRefresh()
            return
          }
        } catch {}
      }
      pushFirehoseEvent({
        id: sig,
        signature: sig,
        blockTime: Math.floor(Date.now() / 1000),
        slot: liveSlot,
        kind: fallbackKind,
        label: fallbackLabel,
        detail: 'Live mainnet transaction detected over Solana WebSocket',
        toroDelta: 0,
        solDelta: 0,
        actor: '',
        err: false,
      })
      scheduleRefresh()
    }

    const connectWs = () => {
      if (closed) return
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const url = `${proto}//${window.location.host}/api/ws`
      setWsStatus((s) => (s === 'LIVE' ? 'RECONNECTING' : 'CONNECTING'))
      try {
        ws = new WebSocket(url)
      } catch {
        setWsStatus('RECONNECTING')
        return
      }

      ws.onopen = () => {
        backoff = 1500
        setWsStatus('LIVE')
        const subs = [
          { jsonrpc: '2.0', id: 1, method: 'slotSubscribe', params: [] },
          { jsonrpc: '2.0', id: 2, method: 'logsSubscribe', params: [{ mentions: [CHAIN.STAKE_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 3, method: 'logsSubscribe', params: [{ mentions: [CHAIN.TORO_MINT] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 4, method: 'logsSubscribe', params: [{ mentions: [CHAIN.ORCA_SOL_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 5, method: 'logsSubscribe', params: [{ mentions: [CHAIN.ORCA_USDC_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 6, method: 'logsSubscribe', params: [{ mentions: [CHAIN.ORCA_TIER0_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 7, method: 'logsSubscribe', params: [{ mentions: [CHAIN.ORCA_TIER2_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 8, method: 'logsSubscribe', params: [{ mentions: [CHAIN.ORCA_TIER4_JITOSOL_POOL] }, { commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 9, method: 'accountSubscribe', params: [CHAIN.STAKE_POOL, { encoding: 'base64', commitment: 'confirmed' }] },
          { jsonrpc: '2.0', id: 10, method: 'accountSubscribe', params: [CHAIN.ORCA_SOL_POOL, { encoding: 'base64', commitment: 'confirmed' }] },
        ]
        for (const msg of subs) ws?.send(JSON.stringify(msg))
      }

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '')
          if (msg.method === 'slotNotification') {
            const slot = Number(msg.params?.result?.slot ?? 0)
            if (slot > 0) {
              setLiveSlot(slot)
              onSlotBeatRef.current(slot)
            }
            return
          }
          if (msg.method === 'accountNotification') {
            setWsHits((h) => h + 1)
            scheduleRefresh()
            return
          }
          if (msg.method === 'logsNotification') {
            const val = msg.params?.result?.value
            const sig = val?.signature
            if (!sig || seenSigs.current.has(sig)) return
            seenSigs.current.add(sig)
            setWsHits((h) => h + 1)
            const logText = (val?.logs ?? []).join('\n')
            let kind: ArenaEventKind = 'TRANSFER'
            let label = 'MAINNET PULSE'
            if (logText.includes('Burn') || logText.includes('WithdrawWithheld')) {
              kind = 'BURN_CRANK'
              label = 'T22 FEE BURN + NAV UP'
            } else if (logText.includes('Swap')) {
              kind = 'ORCA_BUY'
              label = 'ORCA WHIRLPOOL HIT'
            } else if (logText.includes(CHAIN.STAKE_POOL_PROGRAM)) {
              kind = 'MINT_NAV'
              label = 'SANCTUM POOL EVENT'
            }
            void hydrateSignature(sig, kind, label)
          }
        } catch {}
      }

      ws.onclose = () => {
        if (closed) return
        setWsStatus('RECONNECTING')
        reconnectTimer = window.setTimeout(connectWs, backoff)
        backoff = Math.min(20_000, Math.floor(backoff * 1.6))
      }

      ws.onerror = () => {
        ws?.close()
      }
    }

    connectWs()
    return () => {
      closed = true
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      ws?.close()
    }
  }, [pushFirehoseEvent, scheduleRefresh])

  return {
    state,
    events,
    wsStatus,
    liveSlot,
    combo,
    heat,
    wsHits,
    error,
    refresh: refreshNow,
    injectLocalEvent: pushFirehoseEvent,
  }
}
