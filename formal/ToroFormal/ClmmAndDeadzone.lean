/-
  ToroFormal/ClmmAndDeadzone.lean
  Formal Lean 4 verification of:
  1) Tight-vs-Wide CLMM Active Liquidity Concentration (`tight-max-L` 52bp vs `wide-organic` 108bp
     yields > 2x active L on identical capital / SOL bid across all t22 in [150, 500] bp,
     proved BOTH for geometric-midpoint two-sided V and single-sided SOL bid A).
  2) Deadzone Exact Minimum-Profitability Trade Size Equivalence, 90% Headroom Mid-Tx 0.25 SOL
     Safety Invariant, and Zero-False-Negative Pre-Sim Filter (`#1120`/`#1122`/`#1123`).
  3) Batched Multi-Pool Fleet Harvest Dominance over the $0.20 Single-Pool Gate (`#1120`/`#1123`).
  Zero sorry, zero custom axioms.
-/
import Std
import ToroFormal.RatHelpers
import ToroFormal.EpochFeeMath

namespace ToroFormal.ClmmAndDeadzone

open ToroFormal
open ToroFormal.EpochFeeMath

-- =============================================================================
-- Part 1A: Geometric-Midpoint CLMM Tight-vs-Wide Liquidity Gain (#1123 item 2)
-- =============================================================================

/--
  Exact 4th-root comparison lemma (`tight-max-L` `[be*1.0028, be*1.0080]` vs
  `wide-organic` `[be*1.0020, be*1.0128]`):
  Let `qT > 0` satisfy `qT^4 = 10028 / 10080` (= `1 / r_tight`)
  and `qW > 0` satisfy `qW^4 = 10020 / 10128` (= `1 / r_wide`).
  Then via exact rational 4th-power brackets (`1 - 130/100000 < qT` and `qW < 1 - 267/100000`):
    `1 - qW > 2 * (1 - qT)` (in fact `(1 - qW) / (1 - qT) > 267 / 130 > 2.05`).
  Notice `be = 1/(1 - t22/10000)` cancels identically for all `t22 in [0, 9900]`!
-/
theorem clmm_fourth_root_denominator_gap {qT qW : Rat}
    (hqT_pos : 0 < qT) (hqW_pos : 0 < qW)
    (hqT_pow4 : qT * qT * qT * qT = (10028 : Rat) / 10080)
    (hqW_pow4 : qW * qW * qW * qW = (10020 : Rat) / 10128) :
    (0 : Rat) < 1 - qT ∧
    (0 : Rat) < 1 - qW ∧
    (1 - qT) < (130 : Rat) / 100_000 ∧
    (267 : Rat) / 100_000 < (1 - qW) ∧
    (1 - qW) > 2 * (1 - qT) := by
  have hqT_lt1 : qT < 1 := by
    apply rat_lt_of_pow4_lt_pow4 hqT_pos (by decide)
    rw [hqT_pow4]; grind
  have hqW_lt1 : qW < 1 := by
    apply rat_lt_of_pow4_lt_pow4 hqW_pos (by decide)
    rw [hqW_pow4]; grind
  have hqT_gt : (99870 : Rat) / 100_000 < qT := by
    apply rat_lt_of_pow4_lt_pow4 (by grind) hqT_pos
    rw [hqT_pow4]; grind
  have hqW_lt : qW < (99733 : Rat) / 100_000 := by
    apply rat_lt_of_pow4_lt_pow4 hqW_pos (by grind)
    rw [hqW_pow4]; grind
  refine ⟨by grind, by grind, by grind, by grind, by grind⟩

/--
  Full Geometric-Midpoint CLMM Active Liquidity Concentration Theorem (`#1123` item 2):
  For ANY `t22 in [0, 9900]` (in particular `[150, 500]`), ANY `nav > 0`, and ANY capital `V > 0`:
  At geometric midpoint `p0 = sqrt(pL * pU)`,
    `L = V / (2 * sqrt(p0) * (1 - (pL / pU)^(1/4)))`.
  Since `pL_tight * pU_tight < pL_wide * pU_wide` implies `sqrt(p0_tight) < sqrt(p0_wide)`
  AND `(1 - qW) > 2 * (1 - qT)`, we have STRICTLY `L_tight > 2 * L_wide`!
-/
theorem tight_band_liquidity_gain_midpoint
    {nav V s0T s0W qT qW : Rat} {t22 : Nat}
    (ht : t22 ≤ 9900)
    (hNav : 0 < nav) (hV : 0 < V)
    (hs0T_pos : 0 < s0T) (hs0W_pos : 0 < s0W)
    (hqT_pos : 0 < qT) (hqW_pos : 0 < qW)
    -- `s0T = sqrt(p0_tight)`, `s0W = sqrt(p0_wide)`, so `s0^4 = pL * pU = (nav * be)^2 * (mL * mU)`
    (hs0T_pow4 : s0T * s0T * s0T * s0T =
      (nav * be1Mult t22) * (nav * be1Mult t22) * ((10028 : Rat) / 10000) * ((10080 : Rat) / 10000))
    (hs0W_pow4 : s0W * s0W * s0W * s0W =
      (nav * be1Mult t22) * (nav * be1Mult t22) * ((10020 : Rat) / 10000) * ((10128 : Rat) / 10000))
    -- `qT = (pL_tight / pU_tight)^(1/4)`, `qW = (pL_wide / pU_wide)^(1/4)`
    (hqT_pow4 : qT * qT * qT * qT = (10028 : Rat) / 10080)
    (hqW_pow4 : qW * qW * qW * qW = (10020 : Rat) / 10128) :
    let LT := V / (2 * s0T * (1 - qT))
    let LW := V / (2 * s0W * (1 - qW))
    LT > 2 * LW := by
  dsimp only
  have hGap := clmm_fourth_root_denominator_gap hqT_pos hqW_pos hqT_pow4 hqW_pow4
  have hBePos := be1Mult_pos (by omega : t22 < 10000)
  have hNavBePos : 0 < nav * be1Mult t22 := Rat.mul_pos hNav hBePos
  have hNavBeSqPos : 0 < (nav * be1Mult t22) * (nav * be1Mult t22) := Rat.mul_pos hNavBePos hNavBePos
  -- Show `s0T < s0W` via `s0T^4 < s0W^4` (since `1.0028 * 1.0080 = 1.0108224 < 1.0148256 = 1.0020 * 1.0128`)
  have hs0_lt : s0T < s0W := by
    apply rat_lt_of_pow4_lt_pow4 hs0T_pos hs0W_pos
    rw [hs0T_pow4, hs0W_pow4]
    have hCoef : ((10028 : Rat) / 10000) * ((10080 : Rat) / 10000) <
                 ((10020 : Rat) / 10000) * ((10128 : Rat) / 10000) := by grind
    have := Rat.mul_lt_mul_of_pos_left hCoef hNavBeSqPos
    grind
  -- Compare denominators: `2 * (2 * s0T * (1 - qT)) < 2 * s0W * (1 - qW)`
  have hDenT_pos : 0 < 2 * s0T * (1 - qT) :=
    Rat.mul_pos (Rat.mul_pos (by decide) hs0T_pos) hGap.1
  have hDenW_pos : 0 < 2 * s0W * (1 - qW) :=
    Rat.mul_pos (Rat.mul_pos (by decide) hs0W_pos) hGap.2.1
  have hDenCmp : 2 * (2 * s0T * (1 - qT)) < 2 * s0W * (1 - qW) := by
    have h1 : 2 * s0T * (2 * (1 - qT)) < 2 * s0T * (1 - qW) :=
      Rat.mul_lt_mul_of_pos_left hGap.2.2.2.2 (Rat.mul_pos (by decide) hs0T_pos)
    have h2 : 2 * s0T * (1 - qW) < 2 * s0W * (1 - qW) :=
      Rat.mul_lt_mul_of_pos_right (by grind) hGap.2.1
    grind
  -- Show `2 * (V / DenW) = V / (DenW / 2) < V / DenT`
  have hHalfDenW_pos : 0 < (2 * s0W * (1 - qW)) / 2 := rat_div_pos hDenW_pos (by decide)
  have hHalfCmp : 2 * s0T * (1 - qT) < (2 * s0W * (1 - qW)) / 2 := by
    rw [Rat.lt_div_iff (by decide)]
    grind
  have hInv := rat_div_lt_div_of_pos_left hV hDenT_pos hHalfCmp
  have hEq2 : 2 * (V / (2 * s0W * (1 - qW))) = V / ((2 * s0W * (1 - qW)) / 2) := by
    rw [Rat.div_def, Rat.div_def, Rat.div_def, Rat.inv_mul_rev]
    grind
  rw [gt_iff_lt, hEq2]
  exact hInv

-- =============================================================================
-- Part 1B: Single-Side SOL Bid CLMM Concentration Theorem (`> 2.05x` > `2x`)
-- =============================================================================

/--
  Single-Side SOL Bid CLMM Concentration Theorem (`#1122`):
  For identical SOL bid `A > 0` across `[P_low, P_high]` with `L = A * sL * sH / (sH - sL)`:
  Comparing `tight-max-L` `[be * 1.0028, be * 1.0080]` against `wide-organic` `[be * 1.0020, be * 1.0128]`
  for ANY `nav > 0`, `t22 <= 9900`, `A > 0`:
  proves `L_tight > 2 * L_wide` via exact rational square brackets!
-/
theorem tight_band_sol_bid_liquidity_gt_2x
    {A sBase sTL sTH sWL sWH : Rat}
    (hA : 0 < A) (hsBase : 0 < sBase)
    (hsTL_pos : 0 < sTL) (hsTH_pos : 0 < sTH)
    (hsWL_pos : 0 < sWL) (hsWH_pos : 0 < sWH)
    (hsTL_sq : sTL * sTL = (10028 : Rat) / 10000)
    (hsTH_sq : sTH * sTH = (10080 : Rat) / 10000)
    (hsWL_sq : sWL * sWL = (10020 : Rat) / 10000)
    (hsWH_sq : sWH * sWH = (10128 : Rat) / 10000) :
    let LT := A * (sBase * sTL) * (sBase * sTH) / ((sBase * sTH) - (sBase * sTL))
    let LW := A * (sBase * sWL) * (sBase * sWH) / ((sBase * sWH) - (sBase * sWL))
    LT > 2 * LW := by
  dsimp only
  -- Exact certified 5-decimal rational square brackets:
  have hTL_lo : (100139 : Rat) / 100_000 < sTL := by
    apply rat_lt_of_sq_lt_sq (by grind) hsTL_pos; rw [hsTL_sq]; grind
  have hTL_hi : sTL < (100140 : Rat) / 100_000 := by
    apply rat_lt_of_sq_lt_sq hsTL_pos (by grind); rw [hsTL_sq]; grind
  have hTH_lo : (100399 : Rat) / 100_000 < sTH := by
    apply rat_lt_of_sq_lt_sq (by grind) hsTH_pos; rw [hsTH_sq]; grind
  have hTH_hi : sTH < (100400 : Rat) / 100_000 := by
    apply rat_lt_of_sq_lt_sq hsTH_pos (by grind); rw [hsTH_sq]; grind
  have hWL_lo : (100099 : Rat) / 100_000 < sWL := by
    apply rat_lt_of_sq_lt_sq (by grind) hsWL_pos; rw [hsWL_sq]; grind
  have hWL_hi : sWL < (100100 : Rat) / 100_000 := by
    apply rat_lt_of_sq_lt_sq hsWL_pos (by grind); rw [hsWL_sq]; grind
  have hWH_lo : (100637 : Rat) / 100_000 < sWH := by
    apply rat_lt_of_sq_lt_sq (by grind) hsWH_pos; rw [hsWH_sq]; grind
  have hWH_hi : sWH < (100638 : Rat) / 100_000 := by
    apply rat_lt_of_sq_lt_sq hsWH_pos (by grind); rw [hsWH_sq]; grind
  have hDiffT_pos : 0 < sTH - sTL := by grind
  have hDiffW_pos : 0 < sWH - sWL := by grind
  have hDiffT_hi : sTH - sTL < (261 : Rat) / 100_000 := by grind
  have hDiffW_lo : (537 : Rat) / 100_000 < sWH - sWL := by grind
  have hProdT_lo : ((100139 : Rat) / 100_000) * ((100399 : Rat) / 100_000) < sTL * sTH := by
    have h1 := Rat.mul_lt_mul_of_pos_right hTL_lo (by grind : (0 : Rat) < (100399 : Rat) / 100_000)
    have h2 := Rat.mul_lt_mul_of_pos_left hTH_lo hsTL_pos
    grind
  have hProdW_hi : sWL * sWH < ((100100 : Rat) / 100_000) * ((100638 : Rat) / 100_000) := by
    have h1 := Rat.mul_lt_mul_of_pos_right hWL_hi hsWH_pos
    have h2 := Rat.mul_lt_mul_of_pos_left hWH_hi (by grind : (0 : Rat) < (100100 : Rat) / 100_000)
    grind
  -- Cross-multiplied inequality: `2 * (sWL * sWH) * (sTH - sTL) < (sTL * sTH) * (sWH - sWL)`
  have hLHS : 2 * (sWL * sWH) * (sTH - sTL) <
      2 * (((100100 : Rat) / 100_000) * ((100638 : Rat) / 100_000)) * ((261 : Rat) / 100_000) := by
    have h1 := Rat.mul_lt_mul_of_pos_right hProdW_hi hDiffT_pos
    have h2 := Rat.mul_lt_mul_of_pos_left hDiffT_hi (by grind : (0 : Rat) < ((100100 : Rat) / 100_000) * ((100638 : Rat) / 100_000))
    grind
  have hRHS : (((100139 : Rat) / 100_000) * ((100399 : Rat) / 100_000)) * ((537 : Rat) / 100_000) <
      (sTL * sTH) * (sWH - sWL) := by
    have h1 := Rat.mul_lt_mul_of_pos_right hProdT_lo (by grind : (0 : Rat) < (537 : Rat) / 100_000)
    have h2 := Rat.mul_lt_mul_of_pos_left hDiffW_lo (Rat.mul_pos hsTL_pos hsTH_pos)
    grind
  have hCore : 2 * (sWL * sWH) * (sTH - sTL) < (sTL * sTH) * (sWH - sWL) := by grind
  -- Factor `A * sBase > 0` out of both `LT` and `LW`
  have hBaseNe : sBase ≠ 0 := by grind
  have hLT_eq : A * (sBase * sTL) * (sBase * sTH) / ((sBase * sTH) - (sBase * sTL)) =
      (A * sBase) * ((sTL * sTH) / (sTH - sTL)) := by
    have h1 : (sBase * sTH) - (sBase * sTL) = sBase * (sTH - sTL) := by grind
    rw [h1, Rat.div_def, Rat.div_def, Rat.inv_mul_rev]
    have hcancel : sBase * sBase⁻¹ = 1 := Rat.mul_inv_cancel sBase hBaseNe
    grind
  have hLW_eq : A * (sBase * sWL) * (sBase * sWH) / ((sBase * sWH) - (sBase * sWL)) =
      (A * sBase) * ((sWL * sWH) / (sWH - sWL)) := by
    have h1 : (sBase * sWH) - (sBase * sWL) = sBase * (sWH - sWL) := by grind
    rw [h1, Rat.div_def, Rat.div_def, Rat.inv_mul_rev]
    have hcancel : sBase * sBase⁻¹ = 1 := Rat.mul_inv_cancel sBase hBaseNe
    grind
  rw [gt_iff_lt, hLT_eq, hLW_eq]
  have hAB : 0 < A * sBase := Rat.mul_pos hA hsBase
  have hRatio : 2 * ((sWL * sWH) / (sWH - sWL)) < (sTL * sTH) / (sTH - sTL) := by
    rw [Rat.lt_div_iff hDiffT_pos]
    have hRew : 2 * ((sWL * sWH) / (sWH - sWL)) * (sTH - sTL) =
        (2 * (sWL * sWH) * (sTH - sTL)) / (sWH - sWL) := by
      rw [Rat.div_def, Rat.div_def]; grind
    rw [hRew, Rat.div_lt_iff hDiffW_pos]
    exact hCore
  have hFinal := Rat.mul_lt_mul_of_pos_left hRatio hAB
  grind

-- =============================================================================
-- Part 2: Deadzone Exact Minimum-Profitability Inequality & 90% Headroom Safety
--         (`27_meteora_deadzone_arber.ts:928-1038, 1513-1527`, #1122/#1123 item 4)
-- =============================================================================

def DZ_FLOOR_LAM : Nat := 250_000_000
def DZ_SAFE_BASE_LAM : Nat := 255_000_000
def DZ_KEEPER_RACE_BUF_LAM : Nat := 5_000_000
def DZ_MIN_NET_PROFIT_LAM : Nat := 50_000
def DZ_TX_FEE_LAM : Nat := 25_000
def DZ_MIN_GROSS_LAM : Nat := 75_000

def dzHeadroom (S : Nat) : Nat := S - (DZ_SAFE_BASE_LAM + DZ_KEEPER_RACE_BUF_LAM)

def dzTradeSize (S optLam : Nat) : Nat := min optLam ((dzHeadroom S * 90) / 100)

/-- Exact floor-division equivalence (`#1122`):
    `(chosenTradeLam * netSpreadBps) / 10_000 >= 75_000 <-> chosenTradeLam * netSpreadBps >= 750_000_000`. -/
theorem deadzone_min_profitability_iff (chosenTradeLam netSpreadBps : Nat) :
    (chosenTradeLam * netSpreadBps) / 10_000 ≥ DZ_MIN_GROSS_LAM ↔
      chosenTradeLam * netSpreadBps ≥ 750_000_000 := by
  unfold DZ_MIN_GROSS_LAM
  omega

/-- Concrete Deadzone minimum trade sizes: `0.050 SOL` @ `15bp` and `0.075 SOL` @ `10bp`. -/
theorem deadzone_min_trade_concrete :
    ((50_000_000 * 15) / 10_000 = DZ_MIN_GROSS_LAM) ∧
    ((49_999_999 * 15) / 10_000 < DZ_MIN_GROSS_LAM) ∧
    ((75_000_000 * 10) / 10_000 = DZ_MIN_GROSS_LAM) ∧
    ((74_999_999 * 10) / 10_000 < DZ_MIN_GROSS_LAM) := by
  decide

/--
  Deadzone `90%` Headroom Mid-Tx `0.25 SOL` Safety Invariant (`#1123` item 4a):
  Whenever `S >= B_safe + R = 260_000_000`:
    `S - trade(S, opt) - R >= B_safe + headroom(S) / 10 >= F + 5_000_000` (`0.255 SOL > 0.250 SOL`).
-/
theorem deadzone_headroom_safety (S optLam : Nat) (hS : S ≥ DZ_SAFE_BASE_LAM + DZ_KEEPER_RACE_BUF_LAM) :
    S - dzTradeSize S optLam - DZ_KEEPER_RACE_BUF_LAM ≥ DZ_SAFE_BASE_LAM + dzHeadroom S / 10 ∧
    DZ_SAFE_BASE_LAM + dzHeadroom S / 10 ≥ DZ_FLOOR_LAM + 5_000_000 := by
  unfold dzTradeSize dzHeadroom DZ_SAFE_BASE_LAM DZ_KEEPER_RACE_BUF_LAM DZ_FLOOR_LAM at *
  have hLe : min optLam (((S - (255_000_000 + 5_000_000)) * 90) / 100) ≤
      ((S - (255_000_000 + 5_000_000)) * 90) / 100 := Nat.min_le_right _ _
  omega

/--
  Deadzone Zero-False-Negative Pre-Sim Filter (`#1123` item 4b):
  If `(trade * s) / 10_000 < G_min = 75_000`, then any realized gross profit `gross <= (trade * s) / 10_000`
  strictly fails `P_min + tx_fee = 50_000 + 25_000` (so skipping the RPC simulation has ZERO false negatives!).
  Conversely, when `(trade * s) / 10_000 >= G_min` and realized `gross >= (trade * s) / 10_000`,
  net profit `gross - tx_fee >= 50_000 = P_min`.
-/
theorem deadzone_presim_filter_necessity {trade s gross : Nat}
    (hGrossLe : gross ≤ (trade * s) / 10_000)
    (hBelow : (trade * s) / 10_000 < DZ_MIN_GROSS_LAM) :
    gross < DZ_MIN_NET_PROFIT_LAM + DZ_TX_FEE_LAM := by
  unfold DZ_MIN_GROSS_LAM DZ_MIN_NET_PROFIT_LAM DZ_TX_FEE_LAM at *
  omega

theorem deadzone_presim_filter_net_profit {trade s gross txFee : Nat}
    (hClear : trade * s ≥ 750_000_000)
    (hGrossGe : gross ≥ (trade * s) / 10_000)
    (hFeeLe : txFee ≤ DZ_TX_FEE_LAM) :
    gross - txFee ≥ DZ_MIN_NET_PROFIT_LAM := by
  unfold DZ_TX_FEE_LAM DZ_MIN_NET_PROFIT_LAM at *
  omega

-- =============================================================================
-- Part 3: Batched Multi-Pool Fleet Harvest Dominance (`08_fleet_inducer.ts:242, 5833`, #1123 item 6)
-- =============================================================================

def listSum : List Nat → Nat
  | [] => 0
  | x :: xs => x + listSum xs

theorem listSum_filter_eq_zero_of_all_lt {xs : List Nat} {bound : Nat}
    (hAll : ∀ x ∈ xs, x < bound) :
    listSum (xs.filter (fun x => decide (x ≥ bound))) = 0 := by
  induction xs with
  | nil => rfl
  | cons a tl ih =>
    have ha : a < bound := hAll a (by simp)
    have hDec : decide (a ≥ bound) = false := by simp; omega
    simp only [List.filter_cons, hDec]
    exact ih (fun x hx => hAll x (by simp [hx]))

/--
  Batched Multi-Pool Harvest Dominance (`#1123` item 6):
  For `1 <= k <= 8` existing-ATA pools (0 rent) with `sum(owed) >= 50` milli-USD (`$0.05`)
  and `txFee <= 2` milli-USD (`$0.002`):
  - Batched net proceeds satisfy `sum(owed) - txFee >= 48 >= 24 * txFee` (`>= 24x` gas, or `>= 49x` at `$0.001`).
  - Meanwhile, the legacy single-pool gate (`>= 200` milli-USD = `$0.20`) harvests `0` whenever
    every individual pool has `owed_i < 200` (which is true for all 68 non-Flagship rigs today!).
-/
theorem batched_fleet_harvest_dominance (owed : List Nat) (txFee : Nat)
    (_hLenLo : 1 ≤ owed.length)
    (_hLenHi : owed.length ≤ 8)
    (hSum : listSum owed ≥ 50)
    (hFee : txFee ≤ 2)
    (hAllSub200 : ∀ x ∈ owed, x < 200) :
    listSum owed - txFee ≥ 48 ∧
    listSum owed - txFee ≥ 24 * txFee ∧
    listSum (owed.filter (fun x => decide (x ≥ 200))) = 0 := by
  refine ⟨by omega, by omega, listSum_filter_eq_zero_of_all_lt hAllSub200⟩

end ToroFormal.ClmmAndDeadzone
