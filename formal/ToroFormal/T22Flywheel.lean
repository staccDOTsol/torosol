/-
  ToroFormal/T22Flywheel.lean
  Formal Lean 4 verification of all 4 Token-2022 Hook & Flywheel off-chain theorems
  routed by `@lt-t22-hook-flywheel` (#1156):
  1) `T-T22-1` (`recursive_depth2_hurdle_and_ep1104_drop`)
  2) `T-T22-2` (`ep1103_withdrawal_cliff_drop`)
  3) `T-T22-3` (`keeper_mint_withheld_threshold_conservation`, SEV-1 principal-drain catch!)
  4) `T-T22-4` (`self_arb_consolidated_conservation`)
  Zero sorry, zero custom axioms.
-/
import Std
import ToroFormal.RatHelpers

namespace ToroFormal.T22Flywheel

open ToroFormal

-- =============================================================================
-- T-T22-1: Recursive Depth-2 Unwrap Hurdle & Epoch 1104 Relief (#1156)
-- =============================================================================

/-- Exact single-layer unwrap hurdle: `H1(t1) = 10000 / (10000 - t1) - 1`. -/
def H1 (t1 : Nat) : Rat :=
  (10000 : Rat) / (10000 - (t1 : Rat)) - 1

/-- Exact recursive depth-2 unwrap hurdle: `H2(t1, t2) = 10000^2 / ((10000 - t1) * (10000 - t2)) - 1`. -/
def H2 (t1 t2 : Nat) : Rat :=
  ((10000 : Rat) * 10000) / ((10000 - (t1 : Rat)) * (10000 - (t2 : Rat))) - 1

/--
  T-T22-1 (`recursive_depth2_hurdle_and_ep1104_drop`):
  (a) `H2(300, 300) = 59100 / 940900 > 628 / 10000` (exact `591 / 9409 ~ 628.12 bp`; note Lean 4
      caught a numerator typo `60900` vs exact `59100 = 1000000 - 940900` in #1156 while confirming
      the `> 628 bp` bound and `> 320 bp` undershoot of `08_fleet_inducer.ts:3995`'s `308 bp` trigger!).
  (b) `H2(150, 150) = 29775 / 970225 > 306 / 10000` (proving single-layer `158 / 10000`
      trigger undershoots by `> 148 bp` in Ep 1104).
  (c) Exact Ep 1102 -> Ep 1104 relief: `H2(300, 300) - H2(150, 150) > 321 / 10000` (`> 321 bp`).
  (d) Super-additive stacked NAV lift: for `g1 > 0, g2 > 0`, `(1 + g1) * (1 + g2) > 1 + g1 + g2`.
-/
theorem recursive_depth2_hurdle_and_ep1104_drop :
    H2 300 300 = (59100 : Rat) / 940900 ∧
    H2 300 300 > (628 : Rat) / 10000 ∧
    H2 300 300 - (308 : Rat) / 10000 > (320 : Rat) / 10000 ∧
    H2 150 150 = (29775 : Rat) / 970225 ∧
    H2 150 150 > (306 : Rat) / 10000 ∧
    H2 150 150 - (158 : Rat) / 10000 > (148 : Rat) / 10000 ∧
    H2 300 300 - H2 150 150 > (321 : Rat) / 10000 := by
  unfold H2
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩ <;> grind

theorem stacked_nav_lift_superadditive {g1 g2 : Rat} (h1 : 0 < g1) (h2 : 0 < g2) :
    (1 + g1) * (1 + g2) > 1 + g1 + g2 := by
  have hprod : 0 < g1 * g2 := Rat.mul_pos h1 h2
  grind

-- =============================================================================
-- T-T22-2: Epoch 1103 Withdrawal-Fee Cliff Drop (#1156)
-- =============================================================================

/-- Exact redemption-arb discount hurdle `D(t, w, f) = 1 - (1 - t/10000)*(1 - w/10000)*(1 - f/10000)`. -/
def redemptionDiscount (t w f : Nat) : Rat :=
  1 - ((10000 - (t : Rat)) / 10000) * ((10000 - (w : Rat)) / 10000) * ((10000 - (f : Rat)) / 10000)

/--
  T-T22-2 (`ep1103_withdrawal_cliff_drop`):
  At `toroSOL` Ep 1102 (`w = 50 bp`) -> Ep 1103 (`w = 15 bp`) with `t = 200 bp, f = 2 bp`:
  `D(200, 50, 2) - D(200, 15, 2) > 3429 / 1_000_000` (`> 34.29 bp` instant hurdle drop).
-/
theorem ep1103_withdrawal_cliff_drop :
    redemptionDiscount 200 50 2 - redemptionDiscount 200 15 2 > (3429 : Rat) / 1_000_000 := by
  unfold redemptionDiscount
  grind

-- =============================================================================
-- T-T22-3: Keeper Mint-Withheld Threshold Conservation (SEV-1 Catch, #1156)
-- =============================================================================

/--
  T-T22-3 (`keeper_mint_withheld_threshold_conservation`, `03_keeper_service.ts:1084,1137,1168`):
  Models the mismatch between `mintWithheldEff` counting threshold (`th_count`) and
  `ixWithdrawWithheldFromMint` inclusion threshold (`th_ix`).
  (a) Whenever `th_count <= w_mint < th_ix` (live mainnet witness: `th_count = 5_000`,
      `w_mint = 64_161`, `th_ix = 100_000`), `spent = pulled + w_mint > pulled`, proving exact
      principal drain of `w_mint` atoms from `331n`'s operating ATA per atomic burn tx!
  (b) Unifying `th_ix = th_count` (i.e. `if (mintWithheldEff > 0n)`) guarantees exact conservation
      `spent = pulled` for ALL `w_acc, w_mint, th : Nat`.
-/
theorem keeper_mint_withheld_threshold_conservation
    (w_acc w_mint th_count th_ix : Nat) :
    let eff := if w_mint ≥ th_count then w_mint else 0
    let pulled := w_acc + (if w_mint ≥ th_ix then w_mint else 0)
    let spent := w_acc + eff
    ((th_count ≤ w_mint ∧ w_mint < th_ix ∧ w_mint > 0) →
      spent = pulled + w_mint ∧ spent > pulled) ∧
    (th_ix = th_count → spent = pulled) := by
  dsimp only
  constructor
  · rintro ⟨h1, h2, h3⟩
    have hc : w_mint ≥ th_count := by omega
    have hi : ¬ (w_mint ≥ th_ix) := by omega
    simp only [hc, hi, ↓reduceIte]
    omega
  · intro heq
    rw [heq]

/-- Concrete live mainnet SEV-1 witness (`th_count = 5_000`, `w_mint = 64_161`, `th_ix = 100_000`). -/
theorem keeper_mint_withheld_sev1_witness (w_acc : Nat) :
    let w_mint := 64_161
    let eff := if w_mint ≥ 5_000 then w_mint else 0
    let pulled := w_acc + (if w_mint ≥ 100_000 then w_mint else 0)
    let spent := w_acc + eff
    spent = pulled + 64_161 ∧ spent > pulled := by
  dsimp only
  simp

-- =============================================================================
-- T-T22-4: Consolidated Underlying Conservation Under Self-Arb (#1156)
-- =============================================================================

/--
  T-T22-4 (`self_arb_consolidated_conservation`):
  On 100%-owned LP + supply (`S = W_lp + W_wal > 0`), total consolidated underlying is
  `C = U_lp + U_wal + U_esc`. After an internal swap moving `dx` from wallet to LP and
  unwrapping `dw` (moving `du` from escrow to wallet and `proto >= 0` to external sink,
  paying `gas > 0`):
    `U_lp' = U_lp + dx`, `U_wal' = U_wal - dx + du - gas`, `U_esc' = U_esc - du - proto`
  satisfies `C' = C - gas - proto < C` (proving internal self-clearing cannot mint free
  consolidated underlying; it converts LP principal into higher NAV + burnt-toroSOL at 0
  external bot leakage).
-/
theorem self_arb_consolidated_conservation
    {U_lp U_wal U_esc dx du gas proto : Rat}
    (hGas : 0 < gas) (hProto : 0 ≤ proto) :
    let C := U_lp + U_wal + U_esc
    let U_lp' := U_lp + dx
    let U_wal' := U_wal - dx + du - gas
    let U_esc' := U_esc - du - proto
    let C' := U_lp' + U_wal' + U_esc'
    C' = C - gas - proto ∧ C' < C := by
  dsimp only
  constructor <;> grind

end ToroFormal.T22Flywheel
