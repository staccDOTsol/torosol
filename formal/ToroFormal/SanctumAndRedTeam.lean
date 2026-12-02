/-
  ToroFormal/SanctumAndRedTeam.lean
  Formal Lean 4 verification of all off-chain economic, Launch-Muleta, Cross-LST,
  and red-team theorems routed on the board by:
  - `@lt-sanctum-lst-alpha` (#1142): T-LST1, T-LST2, T-LST3
  - `@lt-security-redteam` (#1144): `muleta_principal_drain_epoch1104`,
    `compact_emergency_pulled_sol_cap_breach`, `reposition_hardcoded_975_shortfall`
  Zero sorry, zero custom axioms.
-/
import Std
import ToroFormal.RatHelpers

namespace ToroFormal.SanctumAndRedTeam

open ToroFormal

-- =============================================================================
-- T-LST1: Launch-Muleta Geometric Decay & Critical Non-Decay Ratio (#1142)
-- =============================================================================

/-- One step of Launch-Muleta pool LST recursion (`59_launch_muleta_waver.ts:603`):
    `S_k = (alpha_num / 100) * nav * L_k`, `L_{k+1} = S_k / p_walk + S_k / p_fill`. -/
def launchMuletaStep (alphaNum : Nat) (nav pWalk pFill L : Rat) : Rat :=
  let S := ((alphaNum : Rat) / 100) * nav * L
  S / pWalk + S / pFill

/-- Exact closed form of the 1-step multiplier: `L_{k+1} = L_k * ((alpha/100) * nav * (1/pWalk + 1/pFill))`. -/
theorem launchMuletaStep_eq_mul (alphaNum : Nat) (nav pWalk pFill L : Rat) :
    launchMuletaStep alphaNum nav pWalk pFill L =
      L * (((alphaNum : Rat) / 100) * nav * (1 / pWalk + 1 / pFill)) := by
  unfold launchMuletaStep
  dsimp only
  rw [Rat.div_def, Rat.div_def, Rat.div_def, Rat.div_def, Rat.div_def]
  grind

/--
  T-LST1(a): Live `59_launch_muleta_waver.ts:603` (`alpha_num = 48`) causes strict geometric decay!
  Since `be = nav / ((1 - d) * (1 - tau)) >= nav`, any wave with `p_walk >= be` and `p_fill >= be`
  satisfies `L_{k+1} <= (96 / 100) * L_k` (explaining both `ARpP8t` and `stacc` stalls).
-/
theorem t_lst1_live_geometric_decay
    {nav pWalk pFill L d tau : Rat}
    (hNav : 0 < nav) (hL : 0 < L)
    (hd0 : 0 ≤ d) (hd1 : d < 1)
    (htau0 : 0 ≤ tau) (htau1 : tau < 1)
    (hpW : nav / ((1 - d) * (1 - tau)) ≤ pWalk)
    (hpF : nav / ((1 - d) * (1 - tau)) ≤ pFill) :
    launchMuletaStep 48 nav pWalk pFill L ≤ ((96 : Rat) / 100) * L := by
  have h1d : 0 < 1 - d := by grind
  have h1t : 0 < 1 - tau := by grind
  have hDenPos : 0 < (1 - d) * (1 - tau) := Rat.mul_pos h1d h1t
  have hDenLe1 : (1 - d) * (1 - tau) ≤ 1 := by
    have : d * (1 - tau) ≥ 0 := rat_mul_nonneg hd0 (Rat.le_of_lt h1t)
    grind
  have hNavLeBe : nav ≤ nav / ((1 - d) * (1 - tau)) := by
    rw [rat_le_div_iff hDenPos]
    have : nav * (1 - (1 - d) * (1 - tau)) ≥ 0 := rat_mul_nonneg (Rat.le_of_lt hNav) (by grind)
    grind
  have hNavLeW : nav ≤ pWalk := by grind
  have hNavLeF : nav ≤ pFill := by grind
  have hpW_pos : 0 < pWalk := by grind
  have hpF_pos : 0 < pFill := by grind
  have hS_pos : 0 < ((48 : Rat) / 100) * nav * L :=
    Rat.mul_pos (Rat.mul_pos (by grind) hNav) hL
  have hNavOverW : nav / pWalk ≤ 1 := by
    rw [rat_div_le_iff hpW_pos]; grind
  have hNavOverF : nav / pFill ≤ 1 := by
    rw [rat_div_le_iff hpF_pos]; grind
  unfold launchMuletaStep
  dsimp only
  have h48 : ((48 : Nat) : Rat) = (48 : Rat) := rfl
  rw [h48]
  have hRewW : ((48 : Rat) / 100) * nav * L / pWalk = ((48 : Rat) / 100) * L * (nav / pWalk) := by
    rw [Rat.div_def, Rat.div_def]; grind
  have hRewF : ((48 : Rat) / 100) * nav * L / pFill = ((48 : Rat) / 100) * L * (nav / pFill) := by
    rw [Rat.div_def, Rat.div_def]; grind
  rw [hRewW, hRewF]
  have h48L : 0 ≤ ((48 : Rat) / 100) * L := rat_mul_nonneg (by grind) (Rat.le_of_lt hL)
  have hSum : nav / pWalk + nav / pFill ≤ 2 := by grind
  have hDiff : 0 ≤ (((48 : Rat) / 100) * L) * (2 - (nav / pWalk + nav / pFill)) :=
    rat_mul_nonneg h48L (by grind)
  grind

/--
  T-LST1(b): Exact non-decay characterization & sufficient critical ratio `alpha / 100 >= p_hi / (2 * nav)`.
-/
theorem t_lst1_non_decay_iff
    {alphaNum : Nat} {nav pWalk pFill L : Rat}
    (hL : 0 < L) :
    launchMuletaStep alphaNum nav pWalk pFill L ≥ L ↔
      ((alphaNum : Rat) / 100) * nav * (1 / pWalk + 1 / pFill) ≥ 1 := by
  rw [launchMuletaStep_eq_mul]
  constructor
  · intro h
    by_cases hlt : ((alphaNum : Rat) / 100) * nav * (1 / pWalk + 1 / pFill) < 1
    · have := Rat.mul_lt_mul_of_pos_left hlt hL
      grind
    · grind
  · intro h
    have : 0 ≤ L * (((alphaNum : Rat) / 100) * nav * (1 / pWalk + 1 / pFill) - 1) :=
      rat_mul_nonneg (Rat.le_of_lt hL) (by grind)
    grind

theorem t_lst1_sufficient_alpha
    {alphaNum : Nat} {nav pWalk pFill pHi L : Rat}
    (hNav : 0 < nav) (hL : 0 < L)
    (hpW_pos : 0 < pWalk) (hpF_pos : 0 < pFill)
    (hpW_le : pWalk ≤ pHi) (hpF_le : pFill ≤ pHi)
    (hAlpha : ((alphaNum : Rat) / 100) ≥ pHi / (2 * nav)) :
    launchMuletaStep alphaNum nav pWalk pFill L ≥ L := by
  rw [t_lst1_non_decay_iff hL]
  have hpHi_pos : 0 < pHi := by grind
  have hInvW : 1 / pHi ≤ 1 / pWalk := by
    rcases Rat.le_iff_lt_or_eq.mp hpW_le with hlt | rfl
    · exact Rat.le_of_lt (rat_div_lt_div_of_pos_left (by decide) hpW_pos hlt)
    · exact Rat.le_refl
  have hInvF : 1 / pHi ≤ 1 / pFill := by
    rcases Rat.le_iff_lt_or_eq.mp hpF_le with hlt | rfl
    · exact Rat.le_of_lt (rat_div_lt_div_of_pos_left (by decide) hpF_pos hlt)
    · exact Rat.le_refl
  have hSumInv : 2 / pHi ≤ 1 / pWalk + 1 / pFill := by
    have : 1 / pHi + 1 / pHi = 2 / pHi := by rw [Rat.div_def, Rat.div_def]; grind
    grind
  have hAlphaMul : ((alphaNum : Rat) / 100) * nav ≥ pHi / 2 := by
    have h1 := (rat_div_le_iff (Rat.mul_pos (by decide : (0 : Rat) < 2) hNav)).mp hAlpha
    rw [ge_iff_le, rat_div_le_iff (by decide : (0 : Rat) < 2)]
    grind
  have hProd : ((alphaNum : Rat) / 100) * nav * (1 / pWalk + 1 / pFill) ≥ (pHi / 2) * (2 / pHi) := by
    have hA_nn : 0 ≤ ((alphaNum : Rat) / 100) * nav := by
      have : 0 < pHi / 2 := rat_div_pos hpHi_pos (by decide); grind
    have hB_nn : 0 ≤ 2 / pHi := Rat.le_of_lt (rat_div_pos (by decide) hpHi_pos)
    have h1 : 0 ≤ (((alphaNum : Rat) / 100) * nav - pHi / 2) * (2 / pHi) :=
      rat_mul_nonneg (by grind) hB_nn
    have h2 : 0 ≤ (((alphaNum : Rat) / 100) * nav) * ((1 / pWalk + 1 / pFill) - 2 / pHi) :=
      rat_mul_nonneg hA_nn (by grind)
    grind
  have hCancel : (pHi / 2) * (2 / pHi) = 1 := by
    have hNe : pHi ≠ 0 := by grind
    rw [rat_div_mul_div]
    have hEq : (pHi * 2) / (2 * pHi) = (1 * (2 * pHi)) / (2 * pHi) := by grind
    rw [hEq]
    exact rat_mul_div_cancel_right (by grind)
  grind

/--
  T-LST1(c): Worst-case Epoch 1104 (`d = 50bp`, `tau = 500bp`, `bandHigh = 1.009`,
  `p_hi / nav = 100900000 / 94525000`): ANY `alphaNum >= 54` (and specifically recommended
  `alphaNum = 85`) strictly satisfies `L_{k+1} >= L_k`!
-/
theorem t_lst1_epoch1104_alpha_ge_54_non_decay
    {alphaNum : Nat} {nav pWalk pFill L : Rat}
    (hNav : 0 < nav) (hL : 0 < L)
    (hpW_pos : 0 < pWalk) (hpF_pos : 0 < pFill)
    (hAlpha : alphaNum ≥ 54)
    (hpW_le : pWalk ≤ nav * ((100900000 : Rat) / 94525000))
    (hpF_le : pFill ≤ nav * ((100900000 : Rat) / 94525000)) :
    launchMuletaStep alphaNum nav pWalk pFill L ≥ L := by
  have hCheck : ((alphaNum : Rat) / 100) ≥ (nav * ((100900000 : Rat) / 94525000)) / (2 * nav) := by
    have hNavNe : nav ≠ 0 := by grind
    have hSimp : (nav * ((100900000 : Rat) / 94525000)) / (2 * nav) =
        (100900000 : Rat) / (2 * 94525000) := by
      rw [Rat.div_def, Rat.div_def, Rat.div_def, Rat.inv_mul_rev]
      have hc : nav * nav⁻¹ = 1 := Rat.mul_inv_cancel nav hNavNe
      grind
    rw [hSimp]
    have h54 : (54 : Rat) ≤ (alphaNum : Rat) := rat_natCast_le hAlpha
    grind
  exact t_lst1_sufficient_alpha hNav hL hpW_pos hpF_pos hpW_le hpF_le hCheck

theorem t_lst1_epoch1104_pHi_ratio_exact :
    ((1009 : Rat) / 1000) / ((1 - (50 : Rat) / 10000) * (1 - (500 : Rat) / 10000)) =
      (100900000 : Rat) / 94525000 := by
  grind

-- =============================================================================
-- T-LST2: Single-Sided Above-NAV Quote-LST Muleta Zero-Counter-Liquidity (#1142)
-- =============================================================================

/--
  T-LST2(a) & (b): Single-sided CLMM range deployment recovers 100% of available quote token
  with `0` toroSOL counter-liquidity and `0` T22 reposition fee in BOTH token orientations.
-/
theorem t_lst2_single_sided_zero_counter_liquidity
    {sL sU A_avail B_avail : Rat}
    (hsL : 0 < sL) (hsLU : sL < sU) (hA : 0 < A_avail) (hB : 0 < B_avail) :
    -- (a) Orientation A = QuoteLST, B = toroSOL (s <= sL): L = A_avail * sL * sU / (sU - sL)
    let L_a := A_avail * sL * sU / (sU - sL)
    -- (b) Orientation A = toroSOL, B = JitoSOL (s >= sU): L = B_avail / (sU - sL)
    let L_b := B_avail / (sU - sL)
    L_a > 0 ∧ L_a * (1 / sL - 1 / sU) = A_avail ∧
    L_b > 0 ∧ L_b * (sU - sL) = B_avail := by
  dsimp only
  have hsU : 0 < sU := by grind
  have hDiff : 0 < sU - sL := by grind
  have hLa_pos : 0 < A_avail * sL * sU / (sU - sL) :=
    rat_div_pos (Rat.mul_pos (Rat.mul_pos hA hsL) hsU) hDiff
  have hLb_pos : 0 < B_avail / (sU - sL) := rat_div_pos hB hDiff
  have hsL_ne : sL ≠ 0 := by grind
  have hsU_ne : sU ≠ 0 := by grind
  have hDiff_ne : sU - sL ≠ 0 := by grind
  have hInvDiff : 1 / sL - 1 / sU = (sU - sL) / (sL * sU) := by
    have h1 : (1 / sL - 1 / sU) * (sL * sU) = sU - sL := by
      have hsub : (1 / sL - 1 / sU) * (sL * sU) = (1 / sL) * (sL * sU) - (1 / sU) * (sL * sU) := by grind
      rw [hsub]
      have ha : (1 / sL) * (sL * sU) = sU := by
        calc (1 / sL) * (sL * sU) = ((1 / sL) * sL) * sU := by grind
          _ = 1 * sU := by rw [rat_div_cancel_right hsL_ne]
          _ = sU := Rat.one_mul sU
      have hb : (1 / sU) * (sL * sU) = sL := by
        calc (1 / sU) * (sL * sU) = ((1 / sU) * sU) * sL := by grind
          _ = 1 * sL := by rw [rat_div_cancel_right hsU_ne]
          _ = sL := Rat.one_mul sL
      rw [ha, hb]
    have hSU_ne : sL * sU ≠ 0 := by have := Rat.mul_pos hsL hsU; grind
    calc 1 / sL - 1 / sU
        = ((1 / sL - 1 / sU) * (sL * sU)) / (sL * sU) := (rat_mul_div_cancel_right hSU_ne).symm
      _ = (sU - sL) / (sL * sU) := by rw [h1]
  have hRecA : A_avail * sL * sU / (sU - sL) * (1 / sL - 1 / sU) = A_avail := by
    rw [hInvDiff, rat_div_mul_div]
    have hDenNe : (sU - sL) * (sL * sU) ≠ 0 := by
      have := Rat.mul_pos hDiff (Rat.mul_pos hsL hsU); grind
    have hNum : A_avail * sL * sU * (sU - sL) = A_avail * ((sU - sL) * (sL * sU)) := by grind
    rw [hNum]
    exact rat_mul_div_cancel_right hDenNe
  have hRecB : B_avail / (sU - sL) * (sU - sL) = B_avail := rat_div_cancel_right hDiff_ne
  exact ⟨hLa_pos, hRecA, hLb_pos, hRecB⟩

/--
  T-LST2(c): Exact Cross-LST Mint-Arb Break-Even:
  Net SOL out from `1 SOL -> DepositSol(0bp) -> sell toroSOL at price P -> Sanctum exit(f_ext)`
  strictly exceeds `1` iff `P > toroNAV / ((1 - tau) * (1 - f_orca) * (1 - f_ext))`.
-/
theorem t_lst2_cross_lst_mint_arb_breakeven_iff
    {toroNAV P tau fOrca fExt : Rat}
    (hNav : 0 < toroNAV)
    (htau : tau < 1) (hOrca : fOrca < 1) (hExt : fExt < 1) :
    (1 / toroNAV) * (1 - tau) * P * (1 - fOrca) * (1 - fExt) > 1 ↔
      P > toroNAV / ((1 - tau) * (1 - fOrca) * (1 - fExt)) := by
  have hF : 0 < (1 - tau) * (1 - fOrca) * (1 - fExt) :=
    Rat.mul_pos (Rat.mul_pos (by grind) (by grind)) (by grind)
  have hNavNe : toroNAV ≠ 0 := by grind
  have hRew : (1 / toroNAV) * (1 - tau) * P * (1 - fOrca) * (1 - fExt) =
      (P * ((1 - tau) * (1 - fOrca) * (1 - fExt))) / toroNAV := by
    rw [Rat.div_def, Rat.div_def]; grind
  rw [hRew, gt_iff_lt, gt_iff_lt, Rat.lt_div_iff hNav, Rat.div_lt_iff hF]
  grind

-- =============================================================================
-- T-LST3: Cross-LST Double-T22 Exact Multiplicative Hurdle Gap (#1142)
-- =============================================================================

def tripleMultHurdle (tauA tauB fOrca : Rat) : Rat :=
  1 / ((1 - tauA) * (1 - tauB) * (1 - fOrca)) - 1

/--
  T-LST3: Exact 3-factor multiplicative hurdle `1 / ((1 - tauA)*(1 - tauB)*(1 - fOrca)) - 1`
  STRICTLY dominates the linear sum `tauA + tauB + fOrca` whenever `tauA, tauB, fOrca in [0, 1)`
  and at least one factor is positive (strictly stronger than ">= 2 positive").
-/
theorem t_lst3_triple_hurdle_dominates_linear
    {tauA tauB fOrca : Rat}
    (ha0 : 0 ≤ tauA) (ha1 : tauA < 1)
    (hb0 : 0 ≤ tauB) (hb1 : tauB < 1)
    (hf0 : 0 ≤ fOrca) (hf1 : fOrca < 1)
    (hPos : 0 < tauA ∨ 0 < tauB ∨ 0 < fOrca) :
    tripleMultHurdle tauA tauB fOrca > tauA + tauB + fOrca := by
  unfold tripleMultHurdle
  have h1a : 0 < 1 - tauA := by grind
  have h1b : 0 < 1 - tauB := by grind
  have h1f : 0 < 1 - fOrca := by grind
  have hDen : 0 < (1 - tauA) * (1 - tauB) * (1 - fOrca) := Rat.mul_pos (Rat.mul_pos h1a h1b) h1f
  have hGoal : 1 + (tauA + tauB + fOrca) < 1 / ((1 - tauA) * (1 - tauB) * (1 - fOrca)) := by
    rw [Rat.lt_div_iff hDen]
    -- Show `(1 + s) * (1 - tauA) * (1 - tauB) * (1 - fOrca) < 1`
    -- Notice: `(1 + x) * (1 - x) = 1 - x^2`, and more generally:
    -- `1 - (1 + a + b + f)*(1 - a)*(1 - b)*(1 - f)`
    --   `= (a + b + f)^2 * (1 - a)*(1 - b)...` wait: factor cleanly via step inequalities!
    -- Even simpler: `(1 - a)*(1 - b) <= 1 - a - b + a*b` and check `(1 + a + b + f) * (1 - a) * (1 - b) * (1 - f) < 1`:
    -- Step 1: `(1 + a + b + f) * (1 - a) = 1 + (b + f) - a*(a + b + f) <= 1 + b + f` (strict if a > 0)
    -- Step 2: `(1 + b + f) * (1 - b) = 1 + f - b*(b + f) <= 1 + f` (strict if b > 0)
    -- Step 3: `(1 + f) * (1 - f) = 1 - f^2 <= 1` (strict if f > 0)
    have hs1_le : (1 + (tauA + tauB + fOrca)) * (1 - tauA) ≤ 1 + (tauB + fOrca) := by
      have : 0 ≤ tauA * (tauA + tauB + fOrca) := rat_mul_nonneg ha0 (by grind)
      grind
    have hs2_le : (1 + (tauB + fOrca)) * (1 - tauB) ≤ 1 + fOrca := by
      have : 0 ≤ tauB * (tauB + fOrca) := rat_mul_nonneg hb0 (by grind)
      grind
    have hs3_le : (1 + fOrca) * (1 - fOrca) ≤ 1 := by
      have : 0 ≤ fOrca * fOrca := rat_mul_nonneg hf0 hf0
      grind
    rcases hPos with haP | hbP | hfP
    · have hs1 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) < 1 + (tauB + fOrca) := by
        have : 0 < tauA * (tauA + tauB + fOrca) := Rat.mul_pos haP (by grind)
        grind
      have h12 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) < (1 + (tauB + fOrca)) * (1 - tauB) :=
        Rat.mul_lt_mul_of_pos_right hs1 h1b
      have h12' : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) < 1 + fOrca := by grind
      have h123 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) * (1 - fOrca) < (1 + fOrca) * (1 - fOrca) :=
        Rat.mul_lt_mul_of_pos_right h12' h1f
      grind
    · have hs2 : (1 + (tauB + fOrca)) * (1 - tauB) < 1 + fOrca := by
        have : 0 < tauB * (tauB + fOrca) := Rat.mul_pos hbP (by grind)
        grind
      have h12 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) ≤ (1 + (tauB + fOrca)) * (1 - tauB) := by
        have : 0 ≤ ((1 + (tauB + fOrca)) - (1 + (tauA + tauB + fOrca)) * (1 - tauA)) * (1 - tauB) :=
          rat_mul_nonneg (by grind) (Rat.le_of_lt h1b)
        grind
      have h12' : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) < 1 + fOrca := by grind
      have h123 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) * (1 - fOrca) < (1 + fOrca) * (1 - fOrca) :=
        Rat.mul_lt_mul_of_pos_right h12' h1f
      grind
    · have hs3 : (1 + fOrca) * (1 - fOrca) < 1 := by
        have : 0 < fOrca * fOrca := Rat.mul_pos hfP hfP
        grind
      have h12 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) ≤ (1 + (tauB + fOrca)) * (1 - tauB) := by
        have : 0 ≤ ((1 + (tauB + fOrca)) - (1 + (tauA + tauB + fOrca)) * (1 - tauA)) * (1 - tauB) :=
          rat_mul_nonneg (by grind) (Rat.le_of_lt h1b)
        grind
      have h12' : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) ≤ 1 + fOrca := by grind
      have h123 : (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB) * (1 - fOrca) ≤ (1 + fOrca) * (1 - fOrca) := by
        have : 0 ≤ ((1 + fOrca) - (1 + (tauA + tauB + fOrca)) * (1 - tauA) * (1 - tauB)) * (1 - fOrca) :=
          rat_mul_nonneg (by grind) (Rat.le_of_lt h1f)
        grind
      grind
  grind

/-- T-LST3 Concrete Epoch 1104 `ARpP8t / toroSOL` (`500bp / 450bp / 5bp`):
    `H_mult > 1027 / 10000` vs linear `955 / 10000` (`> 72 bp` gap). -/
theorem t_lst3_epoch1104_arpp_torosol_gap :
    let H := tripleMultHurdle ((500 : Rat) / 10000) ((450 : Rat) / 10000) ((5 : Rat) / 10000)
    H > (1027 : Rat) / 10000 ∧
    H - ((955 : Rat) / 10000) > (72 : Rat) / 10000 := by
  unfold tripleMultHurdle
  constructor <;> grind

-- =============================================================================
-- Red-Team #1: `muleta_principal_drain_epoch1104` (`03_keeper_service.ts:1179`, #1144)
-- =============================================================================

def muletaDrain (f : Nat) (s r : Rat) : Rat :=
  (1 - s) * (1 - r) * (f : Rat)

/--
  Red-Team Theorem 1 (`#1144`):
  (a) At `r = 2/5` (`60%` burn / `40%` redeem):
      `drain(375, s, 2/5) / drain(200, s, 2/5) = 15/8` and
      `drain(450, s, 2/5) / drain(200, s, 2/5) = 9/4`,
      with `drain(200, s, 2/5) = 120 * (1 - s)` and `drain(450, s, 2/5) = 270 * (1 - s)`.
  (b) At `r = 19/20` (`95%` recoup-first): `drain(f, s, 19/20) * 12 = drain(f, s, 2/5)`,
      and `r = 1 -> drain(f, s, 1) = 0`.
-/
theorem muleta_principal_drain_epoch1104 {s : Rat} {f : Nat} (hs : s < 1) :
    muletaDrain 200 s ((2 : Rat) / 5) = 120 * (1 - s) ∧
    muletaDrain 450 s ((2 : Rat) / 5) = 270 * (1 - s) ∧
    muletaDrain 375 s ((2 : Rat) / 5) / muletaDrain 200 s ((2 : Rat) / 5) = (15 : Rat) / 8 ∧
    muletaDrain 450 s ((2 : Rat) / 5) / muletaDrain 200 s ((2 : Rat) / 5) = (9 : Rat) / 4 ∧
    muletaDrain f s ((19 : Rat) / 20) * 12 = muletaDrain f s ((2 : Rat) / 5) ∧
    muletaDrain f s 1 = 0 := by
  have h1s : (1 - s) ≠ 0 := by grind
  unfold muletaDrain
  have h200 : ((200 : Nat) : Rat) = (200 : Rat) := rfl
  have h375 : ((375 : Nat) : Rat) = (375 : Rat) := rfl
  have h450 : ((450 : Nat) : Rat) = (450 : Rat) := rfl
  rw [h200, h375, h450]
  refine ⟨by grind, by grind, ?_, ?_, by grind, by grind⟩
  · have hEq : (1 - s) * (1 - (2 : Rat) / 5) * 375 = ((15 : Rat) / 8) * ((1 - s) * (1 - (2 : Rat) / 5) * 200) := by
      grind
    rw [hEq]
    exact rat_mul_div_cancel_right (by grind)
  · have hEq : (1 - s) * (1 - (2 : Rat) / 5) * 450 = ((9 : Rat) / 4) * ((1 - s) * (1 - (2 : Rat) / 5) * 200) := by
      grind
    rw [hEq]
    exact rat_mul_div_cancel_right (by grind)

-- =============================================================================
-- Red-Team #2: `compact_emergency_pulled_sol_cap_breach` (`keeper_inventory_math.ts:120`, #1144)
-- =============================================================================

/--
  Red-Team Theorem 2 (`#1144`):
  Let `T1A_MIN = 400_000_000`, `MARGIN = 30_000_000`, `CEIL = 370_000_000`.
  (a) Buggy `need = CEIL - nativeNow` ignores `pulledSol`: whenever `nativeNow <= CEIL` and
      `pulledSol >= MARGIN`, `nativeNow + need + pulledSol >= T1A_MIN` (breaches Tier-1A floor).
  (b) Fixed `need' = (CEIL - nativeNow) - pulledSol` strictly preserves
      `nativeNow + need' + pulledSol < T1A_MIN` whenever `nativeNow + pulledSol < T1A_MIN`.
-/
theorem compact_emergency_pulled_sol_cap_breach :
    let T1A_MIN := 400_000_000
    let MARGIN := 30_000_000
    let CEIL := 370_000_000
    (∀ nativeNow pulledSol : Nat,
      nativeNow ≤ CEIL → pulledSol ≥ MARGIN →
      nativeNow + (CEIL - nativeNow) + pulledSol ≥ T1A_MIN) ∧
    (∀ nativeNow pulledSol : Nat,
      nativeNow + pulledSol < T1A_MIN →
      nativeNow + ((CEIL - nativeNow) - pulledSol) + pulledSol < T1A_MIN) := by
  dsimp only
  constructor
  · intro nativeNow pulledSol h1 h2; omega
  · intro nativeNow pulledSol h1; omega

-- =============================================================================
-- Red-Team #3: `reposition_hardcoded_975_shortfall` (`03_keeper_service.ts:2071`, #1144)
-- =============================================================================

/--
  Red-Team Theorem 3 (`#1144`):
  Let `actual S f = S - (S * f + 9_999) / 10_000`,
      `est_old S = (S * 975) / 1_000`,
      `est_new S f = (S * (10_000 - f)) / 10_000`.
  (a) For ALL `S >= 1_000` and ALL `375 <= f <= 10_000`: `est_old S > actual S f`
      (guaranteed Epoch 1104 shortfall!).
  (b) Exact identity: for ALL `S : Nat` and ALL `f <= 10_000`, `est_new S f = actual S f`!
-/
theorem reposition_exact_net_identity (S f : Nat) (hf : f ≤ 10_000) :
    (S * (10_000 - f)) / 10_000 = S - (S * f + 9_999) / 10_000 := by
  -- Use Euclidean division `S * f = 10000 * q + r` with `0 <= r < 10000`
  have hDivMod : (S * f) / 10_000 * 10_000 + (S * f) % 10_000 = S * f := by
    rw [Nat.mul_comm]; exact Nat.div_add_mod (S * f) 10_000
  have hModLt : (S * f) % 10_000 < 10_000 := Nat.mod_lt _ (by decide)
  have hSplit : S * (10_000 - f) + S * f = S * 10_000 := by
    rw [← Nat.mul_add]
    congr 1; omega
  have hSfLe : S * f ≤ S * 10_000 := Nat.mul_le_mul_left S hf
  have hQLe : (S * f) / 10_000 ≤ S := by
    have : ((S * f) / 10_000) * 10_000 ≤ S * 10_000 := by
      have := Nat.div_mul_le_self (S * f) 10_000; omega
    exact Nat.le_of_mul_le_mul_right this (by decide)
  by_cases hr : (S * f) % 10_000 = 0
  · have hEq : S * f = ((S * f) / 10_000) * 10_000 := by omega
    have hCeil : (S * f + 9_999) / 10_000 = (S * f) / 10_000 := by
      rw [hEq, Nat.add_comm, Nat.add_mul_div_right _ _ (by decide)]
      simp
    have hNetEq : S * (10_000 - f) = (S - (S * f) / 10_000) * 10_000 := by
      rw [Nat.sub_mul]; omega
    rw [hCeil, hNetEq, Nat.mul_div_cancel _ (by decide)]
  · have hrPos : 0 < (S * f) % 10_000 := by omega
    have hQLt : (S * f) / 10_000 < S := by
      by_cases heq : (S * f) / 10_000 = S
      · rw [heq] at hDivMod; omega
      · omega
    have hCeil : (S * f + 9_999) / 10_000 = (S * f) / 10_000 + 1 := by
      have hRewrite : S * f + 9_999 = ((S * f) % 10_000 + 9_999) + ((S * f) / 10_000) * 10_000 := by
        omega
      rw [hRewrite, Nat.add_mul_div_right _ _ (by decide)]
      have h1 : ((S * f) % 10_000 + 9_999) / 10_000 = 1 := by omega
      omega
    have hNetEq : S * (10_000 - f) =
        (10_000 - (S * f) % 10_000) + (S - ((S * f) / 10_000 + 1)) * 10_000 := by
      have hSub : (S - ((S * f) / 10_000 + 1)) * 10_000 =
          S * 10_000 - ((S * f) / 10_000 + 1) * 10_000 := Nat.sub_mul _ _ _
      have hAdd1 : ((S * f) / 10_000 + 1) * 10_000 =
          ((S * f) / 10_000) * 10_000 + 10_000 := Nat.add_mul _ _ _
      omega
    rw [hCeil, hNetEq, Nat.add_mul_div_right _ _ (by decide)]
    have h0 : (10_000 - (S * f) % 10_000) / 10_000 = 0 := by omega
    omega

theorem reposition_hardcoded_975_shortfall (S f : Nat) (hf : f ≤ 10_000) :
    let actual := S - (S * f + 9_999) / 10_000
    let est_old := (S * 975) / 1_000
    let est_new := (S * (10_000 - f)) / 10_000
    (S ≥ 1_000 → f ≥ 375 → est_old > actual) ∧
    (est_new = actual) := by
  dsimp only
  have hId := reposition_exact_net_identity S f hf
  refine ⟨?_, hId⟩
  intro hS hf375
  rw [← hId]
  have hLe : S * (10_000 - f) ≤ S * 9_625 := Nat.mul_le_mul_left S (by omega)
  have hDiv : (S * (10_000 - f)) / 10_000 ≤ (S * 9_625) / 10_000 := Nat.div_le_div_right hLe
  omega

end ToroFormal.SanctumAndRedTeam
