import { expect, test } from 'bun:test'
import { simulationFailed } from '../functions/api/x402-games'

test('a failed simulation blocks settlement; a passing or absent one does not', () => {
  expect(simulationFailed({ simulation: { ok: false, err: 'UnsupportedProgramId' } })).toBe(true)
  expect(simulationFailed({ simulation: { ok: true, err: null } })).toBe(false)
  expect(simulationFailed({ ok: true })).toBe(false)
  expect(simulationFailed(null)).toBe(false)
})
