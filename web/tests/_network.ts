/** Every request fails at once, so a test cannot depend on public RPC speed. Returns a restore function. */
export function noNetwork(): () => void {
  const real = globalThis.fetch
  globalThis.fetch = (async () => { throw new Error('down') }) as unknown as typeof fetch
  return () => { globalThis.fetch = real }
}
