import { useEffect, useRef, useState } from 'react'
import { useFxEnabled } from '../lib/fxContext'

export function Odometer({
  value,
  className = '',
  flashTrigger = 0,
}: {
  value: string
  className?: string
  flashTrigger?: number
}) {
  const fxEnabled = useFxEnabled()
  const prevRef = useRef(value)
  const [hotSet, setHotSet] = useState<Set<number>>(new Set())

  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = value
    if (!fxEnabled) {
      setHotSet(new Set())
      return
    }
    const changed = new Set<number>()
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== prev[i]) changed.add(i)
    }
    if (changed.size > 0 || flashTrigger > 0) {
      setHotSet(changed.size > 0 ? changed : new Set(value.split('').map((_, idx) => idx)))
      const t = window.setTimeout(() => setHotSet(new Set()), 850)
      return () => window.clearTimeout(t)
    }
  }, [value, flashTrigger, fxEnabled])

  if (!fxEnabled) {
    return (
      <span className={`odometer odometer-static ${className}`} aria-label={value}>
        {value}
      </span>
    )
  }

  return (
    <span className={`odometer ${className}`} aria-label={value}>
      {value.split('').map((ch, idx) => {
        const isDigit = ch >= '0' && ch <= '9'
        if (!isDigit) {
          return (
            <span key={`${idx}-sep`} className="odo-sep">
              {ch}
            </span>
          )
        }
        const digit = Number(ch)
        return (
          <span key={`${idx}-d`} className={`odo-col ${hotSet.has(idx) ? 'odo-hot' : ''}`}>
            <span className="odo-track" style={{ transform: `translateY(${-digit * 10}%)` }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <span key={d} className="odo-digit">
                  {d}
                </span>
              ))}
            </span>
          </span>
        )
      })}
    </span>
  )
}
