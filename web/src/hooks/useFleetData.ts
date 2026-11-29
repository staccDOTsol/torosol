import { useCallback, useEffect, useState } from 'react'
import type { FleetTelemetryPayload } from '../lib/types'

export function useFleetData() {
  const [fleet, setFleet] = useState<FleetTelemetryPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/fleet', { cache: 'no-store' })
      if (!r.ok) throw new Error(`Fleet HTTP ${r.status}`)
      const data = (await r.json()) as FleetTelemetryPayload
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

  return { fleet, loading, error, refresh }
}
