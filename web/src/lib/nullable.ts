// Missing on-chain values are `null`. Zero always means a measured zero.

/** Finite number or null. Never coerces null, undefined or '' to 0 (Number(null) === 0). */
export function finiteOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

type Known<T extends readonly unknown[]> = { [K in keyof T]: NonNullable<T[K]> }

/** Runs `fn` only when every input is known; otherwise the result is unknown too. */
export function derive<const T extends readonly (number | null | undefined)[]>(
  inputs: T,
  fn: (...args: Known<T>) => number,
): number | null {
  if (inputs.some((x) => x === null || x === undefined || !Number.isFinite(x))) return null
  const out = fn(...(inputs as unknown as Known<T>))
  return Number.isFinite(out) ? out : null
}

/** Text for a known value, a dash for an unknown one. A real zero is formatted as zero. */
export function show(v: number | null | undefined, fmt: (n: number) => string, missing = '—'): string {
  return v === null || v === undefined || !Number.isFinite(v) ? missing : fmt(v)
}

/** A fee in percent without padding zeros, or a dash when it has not been read. */
export function feePct(bps: number | null | undefined): string {
  return show(bps, (n) => `${Number((n / 100).toFixed(2))}%`)
}

/** First known value. Unlike `||`, a real zero wins over later candidates. */
export function firstKnown(...vals: Array<number | null | undefined>): number | null {
  for (const v of vals) if (v !== null && v !== undefined && Number.isFinite(v)) return v
  return null
}

/** Descending order with unknowns last. */
export function byKnownDesc(a: number | null | undefined, b: number | null | undefined): number {
  const x = a ?? null
  const y = b ?? null
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
  return y - x
}
