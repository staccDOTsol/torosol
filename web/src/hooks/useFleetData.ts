import { useCallback, useEffect, useState } from 'react'
import { clockOffset } from '../lib/fleetDisplay'
import type { FleetTelemetryPayload } from '../lib/types'

export function useFleetData() {
  const [fleet, setFleet] = useState<FleetTelemetryPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [clockOffsetMs, setClockOffsetMs] = useState(0)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/fleet', { cache: 'no-store', signal: AbortSignal.timeout(20_000) })
      const offset = clockOffset(r.headers.get('date'), Date.now())
      if (offset !== null) setClockOffsetMs(offset)
      if (!r.ok) throw new Error(`Fleet HTTP ${r.status}`)
      const data = (await r.json()) as FleetTelemetryPayload
      // Other views read fleet.summary directly, so an incomplete reply must not replace the last good one.
      if (!data?.summary || !data.kingmaker) throw new Error('Fleet reply incomplete')
      setFleet(data)
      setError(null)
    } catch (e: any) {
      setError(e?.message || 'Fleet telemetry unavailable')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => window.clearInterval(timer)
  }, [refresh])

  return { fleet, loading, error, refresh, clockOffsetMs }
}
