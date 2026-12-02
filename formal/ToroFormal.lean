/-
  ToroFormal.lean
  Root module for machine-checked Lean 4 formal proofs of `torosol` off-chain economics,
  anti-deadlock / zero-ping-pong inventory policies, Epoch 1103/1104 dynamic fee & band
  break-even math, 60/40 burn+redeem NAV monotonicity, CLMM tight-vs-wide liquidity
  concentration, Deadzone sizing, Sanctum/Launch-Muleta/Cross-LST bounds, T22 flywheel
  conservation, and security red-team bounds.
  Zero sorry, zero custom axioms.
-/
import ToroFormal.RatHelpers
import ToroFormal.KeeperInventory
import ToroFormal.EpochFeeMath
import ToroFormal.ClmmAndDeadzone
import ToroFormal.SanctumAndRedTeam
import ToroFormal.T22Flywheel
import ToroFormal.BlenderInterop
