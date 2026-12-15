import { useEffect, useRef, useState } from 'react'

export interface LivePulsePlay {
  key: string
  actor: string
  action: string
  detail: string
  agoSec: number
  tsMs: number
  href: string
  origin?: string
  txSig?: string
  fresh?: boolean
}

export interface PulseSseState {
  connected: boolean
  reconnecting: boolean
  slot: number
  slotDelta: number
  toroSolNavSol: number
  live402PerHr: number | null
  rps: number | null
  settledExt: number
  syncCount: number
  tickSeq: number
  playFlashSeq: number
  lastTickMs: number
  livePlays: LivePulsePlay[]
}

const PULSE_SSE_URL = 'https://holosol.xyz/pulse/sse'
const PULSE_LOOP_URL = 'https://holosol.xyz/pulse/api/loop'
const PULSE_HOME_URL = 'https://holosol.xyz/pulse'

function shortPub(s: string): string {
  const clean = s.trim()
  if (clean.length <= 13) return clean
  return `${clean.slice(0, 4)}..${clean.slice(-4)}`
}

function originToLabel(origin?: string): string {
  if (!origin) return 'FLEET'
  return origin
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./i, '')
    .slice(0, 14)
}

function normalizePlayItem(raw: any, idx: number, isLivePush: boolean): LivePulsePlay | null {
  if (!raw || typeof raw !== 'object') return null
  const inner = raw.play ?? raw.event ?? raw
  if (!inner || typeof inner !== 'object') return null

  const txSig = typeof inner.txSig === 'string' && inner.txSig.trim() ? inner.txSig.trim() : ''
  const originStr = typeof inner.origin === 'string' ? inner.origin.trim() : ''
  const originUrl = originStr.startsWith('http') ? originStr : originStr ? `https://${originStr}` : PULSE_HOME_URL
  const href = txSig && txSig.length >= 16 ? `https://solscan.io/tx/${txSig}` : originUrl

  const rawActor =
    typeof inner.player === 'string' && inner.player.trim()
      ? inner.player.trim()
      : typeof inner.actor === 'string' && inner.actor.trim()
        ? inner.actor.trim()
        : originToLabel(originStr)

  const actor = rawActor.length > 15 ? shortPub(rawActor) : rawActor
  const rawAction =
    typeof inner.action === 'string' && inner.action.trim()
      ? inner.action.trim()
      : typeof inner.kind === 'string' && inner.kind.trim()
        ? inner.kind.trim().toUpperCase().replace(/_/g, ' ')
        : typeof inner.game === 'string' && inner.game.trim()
          ? inner.game.trim()
          : 'LIVE PLAY'
  const action = rawAction.slice(0, 16)

  const evBps = typeof inner.evBps === 'number' && Number.isFinite(inner.evBps) ? inner.evBps : null
  const detail =
    typeof inner.amount === 'string' && inner.amount.trim()
      ? inner.amount.trim().slice(0, 16)
      : evBps !== null && evBps > 0
        ? `+${Math.round(evBps)}bp`
        : typeof inner.slot === 'number' && inner.slot > 0
          ? `#${inner.slot}`
          : 'LIVE'

  const parsedTs =
    typeof inner.ts === 'number'
      ? inner.ts
      : typeof inner.ts === 'string' && Date.parse(inner.ts)
        ? Date.parse(inner.ts)
        : Date.now()
  const agoSec =
    typeof inner.agoSec === 'number' && Number.isFinite(inner.agoSec) && inner.agoSec >= 0
      ? inner.agoSec
      : Math.max(0, Math.round((Date.now() - parsedTs) / 1000))

  const idPart =
    inner.id !== undefined && inner.id !== null
      ? String(inner.id)
      : txSig
        ? txSig.slice(0, 16)
        : `${originStr}:${actor}:${action}:${inner.slot ?? idx}:${isLivePush ? Date.now() : 's'}`

  return {
    key: `sse-${idPart}`,
    actor,
    action,
    detail,
    agoSec: isLivePush ? 0 : agoSec,
    tsMs: isLivePush ? Date.now() : parsedTs,
    href,
    origin: originStr || undefined,
    txSig: txSig || undefined,
    fresh: isLivePush,
  }
}

function mergePlays(incoming: LivePulsePlay[], prev: LivePulsePlay[], maxLen = 8): LivePulsePlay[] {
  const out: LivePulsePlay[] = []
  const seen = new Set<string>()
  for (const item of [...incoming, ...prev]) {
    const dedupeKey = item.txSig ? `tx:${item.txSig}` : item.key
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    out.push(item)
    if (out.length >= maxLen) break
  }
  return out
}

export function usePulseSse(): PulseSseState {
  const [state, setState] = useState<PulseSseState>({
    connected: false,
    reconnecting: false,
    slot: 0,
    slotDelta: 0,
    toroSolNavSol: 0,
    live402PerHr: null,
    rps: null,
    settledExt: 0,
    syncCount: 0, // unknown until the feed reports it
    tickSeq: 0,
    playFlashSeq: 0,
    lastTickMs: 0,
    livePlays: [],
  })

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    let closed = false
    let es: EventSource | null = null
    let reconnectTimer: number | null = null
    let fallbackTimer: number | null = null
    let backoffMs = 1500
    let receivedAnyFrame = false

    const applySnapshotPayload = (d: any) => {
      if (!d || typeof d !== 'object') return
      const nextSlot = Number(
        d.slot ?? d.onchain?.solanaSlot ?? d.threeWaySync?.slot ?? 0,
      )
      const nextNav = Number(
        d.toroSolNavSol ?? d.onchain?.toroSol?.navSol ?? d.threeWaySync?.toroSolNavSol ?? 0,
      )
      const raw402 =
        d.live402PerHr ?? d.x402?.challenges402PerHr ?? d.threeWaySync?.live402PerHr
      const next402 = typeof raw402 === 'number' && Number.isFinite(raw402) ? raw402 : null
      const rawRps = d.rps ?? d.x402?.rps
      const nextRps = typeof rawRps === 'number' && Number.isFinite(rawRps) ? rawRps : null
      const rawExt =
        d.settledExt ?? d.x402?.externalPaidConversions ?? d.players?.outsideOnchainCount ?? d.threeWaySync?.settledExt
      const nextExt = typeof rawExt === 'number' && Number.isFinite(rawExt) ? rawExt : null
      const rawSync = d.syncCount ?? d.threeWaySync?.syncCount ?? d.originsCount
      const nextSync = typeof rawSync === 'number' && rawSync > 0 ? rawSync : null

      const rawPlays: any[] = []
      if (Array.isArray(d.recentPlays)) rawPlays.push(...d.recentPlays)
      if (Array.isArray(d.threeWaySync?.recentPlays)) rawPlays.push(...d.threeWaySync.recentPlays)
      if (Array.isArray(d.recentEvents)) rawPlays.push(...d.recentEvents.slice(0, 6))
      if (Array.isArray(d.threeWaySync?.recentEvents)) rawPlays.push(...d.threeWaySync.recentEvents.slice(0, 6))

      const normalized = rawPlays
        .map((item, i) => normalizePlayItem(item, i, false))
        .filter((x): x is LivePulsePlay => x !== null)

      setState((prev) => ({
        ...prev,
        slot: nextSlot > 0 ? Math.max(prev.slot, nextSlot) : prev.slot,
        toroSolNavSol: nextNav > 0 ? nextNav : prev.toroSolNavSol,
        live402PerHr: next402 !== null ? next402 : prev.live402PerHr,
        rps: nextRps !== null ? nextRps : prev.rps,
        settledExt: nextExt !== null ? nextExt : prev.settledExt,
        syncCount: nextSync !== null ? nextSync : prev.syncCount,
        livePlays: normalized.length > 0 ? mergePlays(prev.livePlays, normalized) : prev.livePlays,
      }))
    }

    const applyTickPayload = (d: any) => {
      if (!d || typeof d !== 'object') return
      const nextSlot = Number(d.slot ?? 0)
      const nextDelta = Number(d.slotDelta ?? 0)
      const nextNav = Number(d.toroSolNavSol ?? 0)
      const next402 = typeof d.live402PerHr === 'number' && Number.isFinite(d.live402PerHr) ? d.live402PerHr : null
      const nextRps = typeof d.rps === 'number' && Number.isFinite(d.rps) ? d.rps : null
      const nextSync = typeof d.syncCount === 'number' && d.syncCount > 0 ? d.syncCount : null

      setState((prev) => ({
        ...prev,
        connected: true,
        reconnecting: false,
        slot: nextSlot > 0 ? Math.max(prev.slot, nextSlot) : prev.slot,
        slotDelta: Number.isFinite(nextDelta) ? nextDelta : prev.slotDelta,
        toroSolNavSol: nextNav > 0 ? nextNav : prev.toroSolNavSol,
        live402PerHr: next402 !== null ? next402 : prev.live402PerHr,
        rps: nextRps !== null ? nextRps : prev.rps,
        syncCount: nextSync !== null ? nextSync : prev.syncCount,
        tickSeq: prev.tickSeq + 1,
        lastTickMs: Date.now(),
      }))
    }

    const applyPlayPayload = (d: any) => {
      if (!d || typeof d !== 'object') return
      const incomingList: LivePulsePlay[] = []

      // Single play/event push from POST /pulse/api/ingest fan-out
      const single = normalizePlayItem(d, 0, true)
      if (single && (d.origin || d.kind || d.txSig || d.player || d.action || d.play || d.event)) {
        incomingList.push(single)
      }
      // Or loop bundle carrying recentPlays / recentEvents
      if (Array.isArray(d.recentPlays)) {
        for (let i = 0; i < Math.min(4, d.recentPlays.length); i++) {
          const item = normalizePlayItem(d.recentPlays[i], i, true)
          if (item) incomingList.push(item)
        }
      }
      if (Array.isArray(d.recentEvents)) {
        for (let i = 0; i < Math.min(3, d.recentEvents.length); i++) {
          const item = normalizePlayItem(d.recentEvents[i], i, true)
          if (item) incomingList.push(item)
        }
      }

      const evSlot = Number(d.slot ?? d.event?.slot ?? d.play?.slot ?? 0)
      const next402 = typeof d.live402PerHr === 'number' && Number.isFinite(d.live402PerHr) ? d.live402PerHr : null
      const nextExt = typeof d.settledExt === 'number' && Number.isFinite(d.settledExt) ? d.settledExt : null

      setState((prev) => ({
        ...prev,
        slot: evSlot > 0 ? Math.max(prev.slot, evSlot) : prev.slot,
        live402PerHr: next402 !== null ? next402 : prev.live402PerHr,
        settledExt: nextExt !== null ? nextExt : prev.settledExt,
        playFlashSeq: incomingList.length > 0 ? prev.playFlashSeq + 1 : prev.playFlashSeq,
        livePlays: incomingList.length > 0 ? mergePlays(incomingList, prev.livePlays) : prev.livePlays,
      }))
    }

    const loadFallbackLoop = async () => {
      if (closed) return
      try {
        const res = await fetch(PULSE_LOOP_URL, { headers: { Accept: 'application/json' } })
        if (!res.ok || closed) return
        const data = await res.json()
        applySnapshotPayload(data)
      } catch {
        // Non-fatal fallback
      }
    }

    const closeEs = () => {
      if (es) {
        try {
          es.close()
        } catch {}
        es = null
      }
    }

    const connect = () => {
      if (closed) return
      if (typeof EventSource === 'undefined') {
        void loadFallbackLoop()
        return
      }
      closeEs()
      try {
        es = new EventSource(PULSE_SSE_URL)
      } catch {
        void loadFallbackLoop()
        return
      }

      es.onopen = () => {
        if (closed) return
        backoffMs = 1500
        setState((prev) => ({ ...prev, connected: true, reconnecting: false }))
      }

      es.addEventListener('snapshot', (ev: MessageEvent) => {
        if (closed) return
        receivedAnyFrame = true
        try {
          applySnapshotPayload(JSON.parse(ev.data))
        } catch {}
      })

      es.addEventListener('tick', (ev: MessageEvent) => {
        if (closed) return
        receivedAnyFrame = true
        try {
          applyTickPayload(JSON.parse(ev.data))
        } catch {}
      })

      es.addEventListener('play', (ev: MessageEvent) => {
        if (closed) return
        receivedAnyFrame = true
        try {
          applyPlayPayload(JSON.parse(ev.data))
        } catch {}
      })

      es.addEventListener('loop', (ev: MessageEvent) => {
        if (closed) return
        receivedAnyFrame = true
        try {
          const parsed = JSON.parse(ev.data)
          applySnapshotPayload(parsed)
          applyPlayPayload(parsed)
        } catch {}
      })

      es.onmessage = (ev: MessageEvent) => {
        if (closed) return
        receivedAnyFrame = true
        try {
          const parsed = JSON.parse(ev.data)
          if (parsed?.slot && !parsed?.schema) applyTickPayload(parsed)
          else applySnapshotPayload(parsed)
        } catch {}
      }

      es.onerror = () => {
        if (closed) return
        closeEs()
        setState((prev) => ({ ...prev, connected: false, reconnecting: true }))
        void loadFallbackLoop()
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null
          connect()
        }, backoffMs)
        backoffMs = Math.min(15_000, Math.round(backoffMs * 1.8))
      }
    }

    connect()
    fallbackTimer = window.setTimeout(() => {
      if (!receivedAnyFrame && !closed) void loadFallbackLoop()
    }, 2400)

    const handleBeforeUnload = () => {
      closed = true
      closeEs()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      closed = true
      window.removeEventListener('beforeunload', handleBeforeUnload)
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
      closeEs()
    }
  }, [])

  return state
}

export function useAnimatedNumber(target: number, durationMs = 360): number {
  const [display, setDisplay] = useState<number>(target)
  const currentRef = useRef<number>(target)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    if (!Number.isFinite(target)) return undefined
    const from = currentRef.current
    if (!Number.isFinite(from) || from === 0 || Math.abs(target - from) < 1e-9) {
      currentRef.current = target
      setDisplay(target)
      return undefined
    }
    if (
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      currentRef.current = target
      setDisplay(target)
      return undefined
    }

    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      const eased = 1 - Math.pow(1 - t, 3)
      const val = from + (target - from) * eased
      currentRef.current = val
      setDisplay(val)
      if (t < 1) {
        rafRef.current = window.requestAnimationFrame(step)
      } else {
        currentRef.current = target
        setDisplay(target)
        rafRef.current = null
      }
    }

    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
    rafRef.current = window.requestAnimationFrame(step)
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [target, durationMs])

  return display
}
