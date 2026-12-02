/-
  ToroFormal/KeeperInventory.lean
  Formal Lean 4 verification of `torosol/src/lib/keeper_inventory_math.ts`:
  Anti-Deadlock & Zero-Ping-Pong Theorems across normal and compactEmergency modes,
  post-transition invariance, and sharp boundary analysis.
  Zero sorry, zero custom axioms.
-/
import Std

namespace ToroFormal.KeeperInventory

-- Exact production constants from `torosol/src/lib/keeper_inventory_math.ts`
def REPLENISH_KEEP_WALLET_TORO_ATOMS : Nat := 10_000_000
def REPLENISH_MIN_STEP_TORO_ATOMS : Nat := 10_000_000
def REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS : Nat := 120_000_000
def REPLENISH_EMERGENCY_ASK_MIN_TORO_ATOMS : Nat := 40_000_000
def REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM : Nat := 30_000_000
def ANTI_PINGPONG_CROSS_COOLDOWN_MS : Nat := 120_000

-- Exact production defaults from `torosol/src/03_keeper_service.ts`
def PROD_COMPACT_ASK_MIN_NATIVE_LAM : Nat := 400_000_000
def PROD_COMPACT_ASK_MIN_TORO_ATOMS : Nat := 120_000_000
def PROD_SOL_REPLENISH_TARGET_LAM : Nat := 650_000_000
def PROD_SOL_DEPLOY_FLOOR_LAM : Nat := 250_000_000
def PROD_MIN_WAVE_SOL_BID_LAM : Nat := 10_000_000

structure SolReplenishInput where
  solIsA : Bool
  epochFreshForWithdraw : Bool
  nowMs : Nat
  lastSolReplenishMs : Nat
  solReplenishCooldownMs : Nat
  nativeNowLam : Nat
  lpSolLam : Nat
  lpToroAtoms : Nat
  walletToroAtoms : Nat
  estMuletaSolAvailLam : Nat
  minWaveSolBidLam : Nat
  solReplenishTargetLam : Nat
  compactAskMinNativeLam : Nat
  maxResTokens : Nat
  totalLamports : Nat
  poolTokenSupply : Nat
  deriving Repr

structure SolReplenishDecision where
  eligible : Bool
  compactEmergency : Bool
  walletOnlyRelief : Bool
  targetSolLam : Nat
  minToroForReplenish : Nat
  minAskToro : Nat
  keepWalletToro : Nat
  walletExcessToro : Nat
  needToroTotal : Nat
  needFromLp : Nat
  maxFromLp : Nat
  wantFromLp : Nat
  deriving Repr

-- Factored pure sub-expressions matching `keeper_inventory_math.ts` line-for-line
def isCriticallyStarved (inp : SolReplenishInput) : Bool :=
  decide (inp.estMuletaSolAvailLam < inp.minWaveSolBidLam * 3)

def isModeratelyTight (inp : SolReplenishInput) : Bool :=
  decide (inp.estMuletaSolAvailLam < inp.minWaveSolBidLam * 6)

def isSolInventoryTight (inp : SolReplenishInput) : Bool :=
  decide (inp.estMuletaSolAvailLam < 220_000_000) ||
  (decide (inp.nativeNowLam < 450_000_000) && decide (inp.lpSolLam < 150_000_000))

def isCompactEmergency (inp : SolReplenishInput) : Bool :=
  isCriticallyStarved inp &&
  decide (inp.nativeNowLam < 300_000_000) &&
  decide (inp.lpToroAtoms < 140_000_000)

def computeEmergencyTargetCap (inp : SolReplenishInput) : Nat :=
  if inp.compactAskMinNativeLam > REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM then
    inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM
  else
    inp.solReplenishTargetLam

def computeTargetSolLam (inp : SolReplenishInput) : Nat :=
  let cap := computeEmergencyTargetCap inp
  if isCompactEmergency inp && decide (cap < inp.solReplenishTargetLam) then
    cap
  else
    inp.solReplenishTargetLam

def computeMinAskToro (inp : SolReplenishInput) : Nat :=
  let pct35Ask := (inp.lpToroAtoms * 35) / 100
  if inp.lpToroAtoms ≥ 700_000_000 then 500_000_000
  else if inp.lpToroAtoms ≥ 300_000_000 then max pct35Ask REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS
  else if isCompactEmergency inp then REPLENISH_EMERGENCY_ASK_MIN_TORO_ATOMS
  else REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS

def computeMinToroForReplenish (inp : SolReplenishInput) : Nat :=
  if isCompactEmergency inp then 55_000_000
  else if isCriticallyStarved inp then 135_000_000
  else if isModeratelyTight inp then 150_000_000
  else 250_000_000

def computeWalletExcessToro (inp : SolReplenishInput) : Nat :=
  inp.walletToroAtoms - REPLENISH_KEEP_WALLET_TORO_ATOMS

def isWalletOnlyRelief (inp : SolReplenishInput) : Bool :=
  isCriticallyStarved inp &&
  decide (computeWalletExcessToro inp ≥ REPLENISH_MIN_STEP_TORO_ATOMS) &&
  decide (inp.lpToroAtoms + inp.walletToroAtoms ≥ 50_000_000)

def computeSolReplenishPolicy (inp : SolReplenishInput) : SolReplenishDecision :=
  let availToroInventory := inp.lpToroAtoms + inp.walletToroAtoms
  let keepWalletToro := REPLENISH_KEEP_WALLET_TORO_ATOMS
  let walletExcessToro := computeWalletExcessToro inp
  let compactEmergency := isCompactEmergency inp
  let walletOnlyRelief := isWalletOnlyRelief inp
  let targetSolLam := computeTargetSolLam inp
  let minAskToro := computeMinAskToro inp
  let minToroForReplenish := computeMinToroForReplenish inp
  let baseFail : SolReplenishDecision :=
    { eligible := false
      compactEmergency := compactEmergency
      walletOnlyRelief := walletOnlyRelief
      targetSolLam := targetSolLam
      minToroForReplenish := minToroForReplenish
      minAskToro := minAskToro
      keepWalletToro := keepWalletToro
      walletExcessToro := walletExcessToro
      needToroTotal := 0
      needFromLp := 0
      maxFromLp := 0
      wantFromLp := 0 }
  if !inp.solIsA then baseFail
  else if !inp.epochFreshForWithdraw then baseFail
  else if inp.nowMs - inp.lastSolReplenishMs < inp.solReplenishCooldownMs then baseFail
  else if inp.nativeNowLam + 50_000_000 ≥ targetSolLam then baseFail
  else if !isSolInventoryTight inp then baseFail
  else if availToroInventory < minToroForReplenish && !walletOnlyRelief then baseFail
  else if inp.maxResTokens < REPLENISH_MIN_STEP_TORO_ATOMS then baseFail
  else if inp.totalLamports == 0 || inp.poolTokenSupply == 0 then baseFail
  else
    let needSolLam := targetSolLam - inp.nativeNowLam
    let needToroTotal := (needSolLam * inp.poolTokenSupply) / inp.totalLamports + 2_000_000
    let needFromLp := needToroTotal - walletExcessToro
    let maxFromLp := inp.lpToroAtoms - minAskToro
    let wantFromLp := min needFromLp maxFromLp
    let canRunWalletOnly :=
      (decide (needFromLp == 0) || decide (wantFromLp < REPLENISH_MIN_STEP_TORO_ATOMS)) &&
      decide (walletExcessToro ≥ REPLENISH_MIN_STEP_TORO_ATOMS)
    let canRunLpAndWallet := decide (wantFromLp ≥ REPLENISH_MIN_STEP_TORO_ATOMS)
    { eligible := canRunWalletOnly || canRunLpAndWallet
      compactEmergency := compactEmergency
      walletOnlyRelief := walletOnlyRelief
      targetSolLam := targetSolLam
      minToroForReplenish := minToroForReplenish
      minAskToro := minAskToro
      keepWalletToro := keepWalletToro
      walletExcessToro := walletExcessToro
      needToroTotal := needToroTotal
      needFromLp := needFromLp
      maxFromLp := maxFromLp
      wantFromLp := wantFromLp }

structure CompactAskRestockInput where
  solIsA : Bool
  epochFreshForWithdraw : Bool
  nowMs : Nat
  lastCompactAskRestockMs : Nat
  lastSolReplenishMs : Nat
  compactAskCooldownMs : Nat
  crossCooldownMs : Nat := ANTI_PINGPONG_CROSS_COOLDOWN_MS
  nativeNowLam : Nat
  compactAskMinNativeLam : Nat
  availToroInventoryAtoms : Nat
  compactAskMinToroAtoms : Nat
  totalLamports : Nat
  poolTokenSupply : Nat
  deriving Repr

def shouldRunCompactAskRestock (inp : CompactAskRestockInput) : Bool :=
  if !inp.solIsA then false
  else if !inp.epochFreshForWithdraw then false
  else if inp.nowMs - inp.lastCompactAskRestockMs < inp.compactAskCooldownMs then false
  else if inp.nowMs - inp.lastSolReplenishMs < inp.crossCooldownMs then false
  else if inp.nativeNowLam < inp.compactAskMinNativeLam then false
  else if inp.availToroInventoryAtoms ≥ inp.compactAskMinToroAtoms then false
  else if inp.totalLamports == 0 || inp.poolTokenSupply == 0 then false
  else true

-- =============================================================================
-- Clean projection lemmas (instant, zero case explosion)
-- =============================================================================

theorem decision_compactEmergency (inp : SolReplenishInput) :
    (computeSolReplenishPolicy inp).compactEmergency = isCompactEmergency inp := by
  unfold computeSolReplenishPolicy
  dsimp only
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

theorem decision_walletOnlyRelief (inp : SolReplenishInput) :
    (computeSolReplenishPolicy inp).walletOnlyRelief = isWalletOnlyRelief inp := by
  unfold computeSolReplenishPolicy
  dsimp only
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

theorem decision_targetSolLam (inp : SolReplenishInput) :
    (computeSolReplenishPolicy inp).targetSolLam = computeTargetSolLam inp := by
  unfold computeSolReplenishPolicy
  dsimp only
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

theorem decision_minAskToro (inp : SolReplenishInput) :
    (computeSolReplenishPolicy inp).minAskToro = computeMinAskToro inp := by
  unfold computeSolReplenishPolicy
  dsimp only
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

theorem decision_minToroForReplenish (inp : SolReplenishInput) :
    (computeSolReplenishPolicy inp).minToroForReplenish = computeMinToroForReplenish inp := by
  unfold computeSolReplenishPolicy
  dsimp only
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

theorem restock_eligible_bounds {r : CompactAskRestockInput}
    (h : shouldRunCompactAskRestock r = true) :
    r.nativeNowLam ≥ r.compactAskMinNativeLam ∧
    r.availToroInventoryAtoms < r.compactAskMinToroAtoms ∧
    r.nowMs - r.lastSolReplenishMs ≥ r.crossCooldownMs := by
  unfold shouldRunCompactAskRestock at h
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  omega

theorem replenish_eligible_extract {inp : SolReplenishInput}
    (h : (computeSolReplenishPolicy inp).eligible = true) :
    (inp.lpToroAtoms + inp.walletToroAtoms ≥ computeMinToroForReplenish inp ∨
      isWalletOnlyRelief inp = true) ∧
    inp.nativeNowLam + 50_000_000 < computeTargetSolLam inp ∧
    inp.totalLamports > 0 ∧
    inp.poolTokenSupply > 0 := by
  unfold computeSolReplenishPolicy at h
  dsimp only at h
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  split at h <;> try (simp at h)
  rename_i h1 h2 h3 h4 h5 h6 h7 h8
  refine ⟨?_, ?_, ?_, ?_⟩
  · by_cases hlt : inp.lpToroAtoms + inp.walletToroAtoms < computeMinToroForReplenish inp
    · right; grind
    · left; omega
  · omega
  · grind
  · grind

-- =============================================================================
-- Theorem 1: Emergency Mode Target Cap strictly below Tier-1A Floor
-- =============================================================================

theorem emergency_target_cap_lt_tier1a {inp : SolReplenishInput}
    (hEmerg : (computeSolReplenishPolicy inp).compactEmergency = true)
    (hBuf : inp.compactAskMinNativeLam > REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM)
    (hCapLeTarget : inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM < inp.solReplenishTargetLam) :
    (computeSolReplenishPolicy inp).targetSolLam =
      inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM ∧
    (computeSolReplenishPolicy inp).targetSolLam < inp.compactAskMinNativeLam := by
  rw [decision_compactEmergency] at hEmerg
  rw [decision_targetSolLam]
  have hCapEq : computeEmergencyTargetCap inp =
      inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM := by
    unfold computeEmergencyTargetCap
    simp [hBuf]
  have hTgtEq : computeTargetSolLam inp =
      inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM := by
    unfold computeTargetSolLam
    dsimp only
    rw [hCapEq, hEmerg]
    simp [hCapLeTarget]
  refine ⟨hTgtEq, ?_⟩
  rw [hTgtEq]
  unfold REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM at *
  omega

-- =============================================================================
-- Theorem 2: Compact Emergency Mode vs Tier-1A Ask Restock are DISJOINT on nativeNow
-- =============================================================================

theorem disjoint_compact_emergency_vs_tier1a
    {inp : SolReplenishInput} {restock : CompactAskRestockInput}
    (hSameNative : restock.nativeNowLam = inp.nativeNowLam)
    (hFloor : restock.compactAskMinNativeLam ≥ 300_000_000)
    (hEmerg : (computeSolReplenishPolicy inp).compactEmergency = true) :
    shouldRunCompactAskRestock restock = false := by
  rw [decision_compactEmergency] at hEmerg
  unfold isCompactEmergency at hEmerg
  simp only [Bool.and_eq_true, decide_eq_true_eq] at hEmerg
  have hNativeLt : inp.nativeNowLam < 300_000_000 := hEmerg.1.2
  cases hr : shouldRunCompactAskRestock restock
  · rfl
  · exfalso
    have ⟨hGe, _, _⟩ := restock_eligible_bounds hr
    omega

-- =============================================================================
-- Theorem 3: Normal Mode (non-walletOnlyRelief) vs Tier-1A are DISJOINT on availToro
-- =============================================================================

theorem minToroForReplenish_ge_135M_of_not_emergency {inp : SolReplenishInput}
    (hNotEmerg : isCompactEmergency inp = false) :
    computeMinToroForReplenish inp ≥ 135_000_000 := by
  unfold computeMinToroForReplenish
  simp only [hNotEmerg, Bool.false_eq_true, ↓reduceIte]
  split
  · omega
  · split <;> omega

theorem disjoint_normal_mode_vs_tier1a
    {inp : SolReplenishInput} {restock : CompactAskRestockInput}
    (hSameAvail : restock.availToroInventoryAtoms = inp.lpToroAtoms + inp.walletToroAtoms)
    (hAskFloor : restock.compactAskMinToroAtoms ≤ 135_000_000)
    (hNotEmerg : (computeSolReplenishPolicy inp).compactEmergency = false)
    (hNotWalletRelief : (computeSolReplenishPolicy inp).walletOnlyRelief = false)
    (hRepElig : (computeSolReplenishPolicy inp).eligible = true) :
    shouldRunCompactAskRestock restock = false := by
  rw [decision_compactEmergency] at hNotEmerg
  rw [decision_walletOnlyRelief] at hNotWalletRelief
  have hMinToro := minToroForReplenish_ge_135M_of_not_emergency hNotEmerg
  have ⟨hAvailOr, _, _, _⟩ := replenish_eligible_extract hRepElig
  have hAvailGe : inp.lpToroAtoms + inp.walletToroAtoms ≥ 135_000_000 := by
    rcases hAvailOr with hGe | hWR
    · omega
    · rw [hNotWalletRelief] at hWR; contradiction
  cases hr : shouldRunCompactAskRestock restock
  · rfl
  · exfalso
    have ⟨_, hLt, _⟩ := restock_eligible_bounds hr
    omega

-- =============================================================================
-- Theorem 4: Keeper Coupling Theorem + Full Simultaneous Disjointness
-- =============================================================================

/-- Exact formula from `03_keeper_service.ts:2304-2305` for `estMuletaSolAvail`. -/
def keeperEstMuletaSolAvail (nativeNowLam lpSolLam wsolLam resLam : Nat) : Nat :=
  let freeSol := if nativeNowLam > resLam + 2_000_000 then nativeNowLam - resLam - 2_000_000 else 0
  ((lpSolLam + wsolLam + freeSol) * 995) / 1000

theorem keeper_coupling_excludes_critically_starved
    {nativeNowLam lpSolLam wsolLam resLam minWaveSolBidLam : Nat}
    (hRes : resLam = PROD_SOL_DEPLOY_FLOOR_LAM)
    (hBid : minWaveSolBidLam ≤ 49_000_000)
    (hNative : nativeNowLam ≥ PROD_COMPACT_ASK_MIN_NATIVE_LAM) :
    ¬ (keeperEstMuletaSolAvail nativeNowLam lpSolLam wsolLam resLam < minWaveSolBidLam * 3) := by
  unfold keeperEstMuletaSolAvail PROD_SOL_DEPLOY_FLOOR_LAM PROD_COMPACT_ASK_MIN_NATIVE_LAM at *
  have hGt : nativeNowLam > 250_000_000 + 2_000_000 := by omega
  simp only [hRes, hGt, ↓reduceIte]
  omega

/--
  MAIN SIMULTANEOUS DISJOINTNESS THEOREM (Normal AND compactEmergency modes):
  On any state `(availToro, nativeSol)` satisfying the `03_keeper_service.ts` coupling
  (`resLam = 0.25 SOL`, `minWaveSolBid <= 0.049 SOL`, production is `0.010 SOL`,
   `compactAskMinNativeLam = 0.40 SOL`, `compactAskMinToroAtoms = 0.12 toroSOL`),
  SOL-INVENTORY REPLENISH and Tier-1A COMPACT-LP ASK RESTOCK are MATHEMATICALLY DISJOINT:
  they can NEVER both be eligible on the same state.
-/
theorem main_simultaneous_disjointness_theorem
    (inp : SolReplenishInput) (restock : CompactAskRestockInput)
    (wsolLam : Nat)
    (hSameNative : restock.nativeNowLam = inp.nativeNowLam)
    (hSameAvail : restock.availToroInventoryAtoms = inp.lpToroAtoms + inp.walletToroAtoms)
    (hProdNativeFloor : restock.compactAskMinNativeLam = PROD_COMPACT_ASK_MIN_NATIVE_LAM)
    (hProdToroFloor : restock.compactAskMinToroAtoms = PROD_COMPACT_ASK_MIN_TORO_ATOMS)
    (hBid : inp.minWaveSolBidLam ≤ 49_000_000)
    (hCoupling : inp.estMuletaSolAvailLam =
      keeperEstMuletaSolAvail inp.nativeNowLam inp.lpSolLam wsolLam PROD_SOL_DEPLOY_FLOOR_LAM) :
    ¬ ((computeSolReplenishPolicy inp).eligible = true ∧
       shouldRunCompactAskRestock restock = true) := by
  rintro ⟨hRep, hRes⟩
  have ⟨hNatGe, _, _⟩ := restock_eligible_bounds hRes
  rw [hSameNative, hProdNativeFloor] at hNatGe
  have hNotStarved : ¬ (inp.estMuletaSolAvailLam < inp.minWaveSolBidLam * 3) := by
    rw [hCoupling]
    exact keeper_coupling_excludes_critically_starved rfl hBid hNatGe
  have hStarvedFalse : isCriticallyStarved inp = false := by
    unfold isCriticallyStarved
    simp [hNotStarved]
  have hNotEmerg : (computeSolReplenishPolicy inp).compactEmergency = false := by
    rw [decision_compactEmergency]
    unfold isCompactEmergency
    simp [hStarvedFalse]
  have hNotWR : (computeSolReplenishPolicy inp).walletOnlyRelief = false := by
    rw [decision_walletOnlyRelief]
    unfold isWalletOnlyRelief
    simp [hStarvedFalse]
  have hFalse := disjoint_normal_mode_vs_tier1a hSameAvail
    (by rw [hProdToroFloor]; unfold PROD_COMPACT_ASK_MIN_TORO_ATOMS; omega)
    hNotEmerg hNotWR hRep
  rw [hFalse] at hRes
  contradiction

-- =============================================================================
-- Theorem 5: Formal Counterexample for Uncoupled `walletOnlyRelief` (Actionable Defense-in-Depth)
-- =============================================================================

/--
  Without the `03_keeper_service.ts` coupling between `estMuletaSolAvailLam` and `nativeNowLam`
  (e.g., if `SOL_DEPLOY_FLOOR` were ever configured >= 0.37 SOL so `freeSol < 30M` while
  `nativeNow = 0.42 SOL`), standalone `computeSolReplenishPolicy` (`walletOnlyRelief`) and
  `shouldRunCompactAskRestock` WOULD overlap.
  Recommended hardening for `@fleet-engineer`: add `nativeNowLam < compactAskMinNativeLam`
  to `walletOnlyRelief` so standalone disjointness holds unconditionally.
-/
theorem wallet_only_uncoupled_overlap_counterexample :
    ∃ (inp : SolReplenishInput) (restock : CompactAskRestockInput),
      restock.nativeNowLam = inp.nativeNowLam ∧
      restock.availToroInventoryAtoms = inp.lpToroAtoms + inp.walletToroAtoms ∧
      restock.compactAskMinNativeLam = PROD_COMPACT_ASK_MIN_NATIVE_LAM ∧
      restock.compactAskMinToroAtoms = PROD_COMPACT_ASK_MIN_TORO_ATOMS ∧
      (computeSolReplenishPolicy inp).eligible = true ∧
      shouldRunCompactAskRestock restock = true := by
  refine ⟨
    { solIsA := true
      epochFreshForWithdraw := true
      nowMs := 1_000_000
      lastSolReplenishMs := 0
      solReplenishCooldownMs := 45_000
      nativeNowLam := 420_000_000
      lpSolLam := 10_000_000
      lpToroAtoms := 50_000_000
      walletToroAtoms := 40_000_000
      estMuletaSolAvailLam := 10_000_000
      minWaveSolBidLam := 10_000_000
      solReplenishTargetLam := PROD_SOL_REPLENISH_TARGET_LAM
      compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
      maxResTokens := 7_250_000_000
      totalLamports := 23_309_694_560
      poolTokenSupply := 10_000_000_000 },
    { solIsA := true
      epochFreshForWithdraw := true
      nowMs := 1_000_000
      lastCompactAskRestockMs := 0
      lastSolReplenishMs := 0
      compactAskCooldownMs := 45_000
      crossCooldownMs := ANTI_PINGPONG_CROSS_COOLDOWN_MS
      nativeNowLam := 420_000_000
      compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
      availToroInventoryAtoms := 90_000_000
      compactAskMinToroAtoms := PROD_COMPACT_ASK_MIN_TORO_ATOMS
      totalLamports := 23_309_694_560
      poolTokenSupply := 10_000_000_000 },
    rfl, rfl, rfl, rfl, by decide, by decide⟩

-- =============================================================================
-- Theorem 6: Post-Replenish Zero-Ping-Pong Theorems (Normal, Emergency, Cross-Cooldown)
-- =============================================================================

theorem minAskToro_ge_120M_of_not_emergency {inp : SolReplenishInput}
    (hNotEmerg : isCompactEmergency inp = false) :
    computeMinAskToro inp ≥ REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS := by
  unfold computeMinAskToro REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS
  dsimp only
  split
  · omega
  · split
    · exact Nat.le_max_right _ _
    · simp only [hNotEmerg, Bool.false_eq_true, ↓reduceIte]
      omega

/--
  Normal-Mode Post-Replenish Anti-Ping-Pong (holds FOREVER, even after 120s cross-cooldown):
  Whenever normal-mode LP replenish pulls `pulledFromLp <= lpToro - minAskToro`
  (preserving `postLpToro >= minAskToro >= 120M`) from `lpToro >= 120M`,
  we have `postAvailToro >= 120_000_000 = PROD_COMPACT_ASK_MIN_TORO_ATOMS`, so Tier-1A
  `shouldRunCompactAskRestock` stays PERMANENTLY false regardless of `postNative` or time!
-/
theorem post_replenish_normal_zero_pingpong
    {inp : SolReplenishInput} {restockPost : CompactAskRestockInput}
    {pulledFromLp postWalletToro : Nat}
    (hNotEmerg : (computeSolReplenishPolicy inp).compactEmergency = false)
    (hLpGe : inp.lpToroAtoms ≥ REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS)
    (hPullBound : pulledFromLp ≤ inp.lpToroAtoms - (computeSolReplenishPolicy inp).minAskToro)
    (hPostAvail : restockPost.availToroInventoryAtoms = (inp.lpToroAtoms - pulledFromLp) + postWalletToro)
    (hProdToroFloor : restockPost.compactAskMinToroAtoms = PROD_COMPACT_ASK_MIN_TORO_ATOMS) :
    shouldRunCompactAskRestock restockPost = false := by
  rw [decision_compactEmergency] at hNotEmerg
  rw [decision_minAskToro] at hPullBound
  have hMinAskGe := minAskToro_ge_120M_of_not_emergency hNotEmerg
  have hPostGe : restockPost.availToroInventoryAtoms ≥ PROD_COMPACT_ASK_MIN_TORO_ATOMS := by
    unfold REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS PROD_COMPACT_ASK_MIN_TORO_ATOMS at *
    omega
  cases hr : shouldRunCompactAskRestock restockPost
  · rfl
  · exfalso
    have ⟨_, hLt, _⟩ := restock_eligible_bounds hr
    omega

/--
  Integer floor division upper bound for `WithdrawSol` redemption:
  `redeemedSol = (redeemTokens * L) / S` with `redeemTokens <= (needSol * S) / L + pad`
  satisfies `nativeNow + redeemedSol <= targetSol + (pad * L) / S`.
-/
theorem withdraw_sol_post_native_bound
    {nativeNow targetSol L S redeemTokens pad : Nat}
    (hS : S > 0)
    (hNatLe : nativeNow ≤ targetSol)
    (hRedeemLe : redeemTokens ≤ ((targetSol - nativeNow) * S) / L + pad) :
    nativeNow + (redeemTokens * L) / S ≤ targetSol + (pad * L) / S := by
  have h1 : redeemTokens * L ≤ (((targetSol - nativeNow) * S) / L + pad) * L :=
    Nat.mul_le_mul_right L hRedeemLe
  have h2 : (((targetSol - nativeNow) * S) / L) * L ≤ (targetSol - nativeNow) * S :=
    Nat.div_mul_le_self ((targetSol - nativeNow) * S) L
  have h3 : redeemTokens * L ≤ (targetSol - nativeNow) * S + pad * L := by
    have hexp : (((targetSol - nativeNow) * S) / L + pad) * L =
        (((targetSol - nativeNow) * S) / L) * L + pad * L := Nat.add_mul _ _ _
    omega
  have h4 : (redeemTokens * L) / S ≤ ((targetSol - nativeNow) * S + pad * L) / S :=
    Nat.div_le_div_right h3
  have h5 : ((targetSol - nativeNow) * S + pad * L) / S = (targetSol - nativeNow) + (pad * L) / S := by
    rw [Nat.add_comm, Nat.add_mul_div_right _ _ hS, Nat.add_comm]
  omega

/--
  Compact-Emergency Post-Replenish Anti-Ping-Pong (holds FOREVER, even after 120s cross-cooldown):
  In `compactEmergency` mode, `targetSolLam = compactAskMinNativeLam - 30_000_000` (`0.370 SOL`).
  With `redeemTokens <= needToroTotal = ((targetSolLam - nativeNow) * S) / L + 2_000_000`
  and any additional pulled LP SOL `pulledSol`:
  whenever `(2_000_000 * L) / S + pulledSol < 30_000_000` (with `pulledSol = 0`, any
  `NAV = L / S < 15 SOL/toroSOL`; live `NAV ~ 2.36` uses only `4.72M` of the `30M` buffer),
  `postNative < compactAskMinNativeLam` (`< 0.400 SOL`), so Tier-1A `shouldRunCompactAskRestock`
  stays PERMANENTLY false even after the 120s cross-cooldown expires.
-/
theorem post_replenish_emergency_zero_pingpong
    {inp : SolReplenishInput} {restockPost : CompactAskRestockInput}
    {redeemTokens pulledSol : Nat}
    (hEmerg : (computeSolReplenishPolicy inp).compactEmergency = true)
    (hElig : (computeSolReplenishPolicy inp).eligible = true)
    (hBuf : inp.compactAskMinNativeLam > REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM)
    (hCapLeTarget : inp.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM < inp.solReplenishTargetLam)
    (hRedeemLe : redeemTokens ≤ ((computeSolReplenishPolicy inp).targetSolLam - inp.nativeNowLam) *
      inp.poolTokenSupply / inp.totalLamports + 2_000_000)
    (hNavMargin : (2_000_000 * inp.totalLamports) / inp.poolTokenSupply + pulledSol <
      REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM)
    (hSameFloor : restockPost.compactAskMinNativeLam = inp.compactAskMinNativeLam)
    (hPostNative : restockPost.nativeNowLam =
      inp.nativeNowLam + (redeemTokens * inp.totalLamports) / inp.poolTokenSupply + pulledSol) :
    shouldRunCompactAskRestock restockPost = false := by
  have ⟨_, hNatLtTgt, _, hSPos⟩ := replenish_eligible_extract hElig
  have ⟨hTgtEq, _⟩ := emergency_target_cap_lt_tier1a hEmerg hBuf hCapLeTarget
  rw [decision_targetSolLam] at hTgtEq hRedeemLe
  have hBound := withdraw_sol_post_native_bound hSPos (by omega) hRedeemLe
  have hPostLt : restockPost.nativeNowLam < restockPost.compactAskMinNativeLam := by
    rw [hPostNative, hSameFloor]
    omega
  cases hr : shouldRunCompactAskRestock restockPost
  · rfl
  · exfalso
    have ⟨hGe, _, _⟩ := restock_eligible_bounds hr
    omega

/--
  Sharpness of the `NAV < 15 SOL/toroSOL` condition in `post_replenish_emergency_zero_pingpong`:
  At exact `NAV = 15 SOL/toroSOL` (`L = 150B, S = 10B`), the `+ 2_000_000` toroSOL padding adds
  exactly `30_000_000` lamports (`0.030 SOL`), lifting `370M -> 400M` (the exact Tier-1A boundary).
-/
theorem emergency_nav15_boundary_sharp :
    370_000_000 + (2_000_000 * 150_000_000_000) / 10_000_000_000 = PROD_COMPACT_ASK_MIN_NATIVE_LAM := by
  decide

/--
  Unconditional Cross-Cooldown Anti-Ping-Pong:
  For ANY mode (normal, emergency, wallet-only), within `ANTI_PINGPONG_CROSS_COOLDOWN_MS = 120_000` ms
  of a replenish, Tier-1A `shouldRunCompactAskRestock` is unconditionally `false`.
-/
theorem cross_cooldown_immediate_zero_pingpong
    {restock : CompactAskRestockInput}
    (hCross : restock.crossCooldownMs = ANTI_PINGPONG_CROSS_COOLDOWN_MS)
    (hWithin : restock.nowMs - restock.lastSolReplenishMs < ANTI_PINGPONG_CROSS_COOLDOWN_MS) :
    shouldRunCompactAskRestock restock = false := by
  cases hr : shouldRunCompactAskRestock restock
  · rfl
  · exfalso
    have ⟨_, _, hGe⟩ := restock_eligible_bounds hr
    omega

-- =============================================================================
-- Theorem 7: Concrete Anti-Deadlock Witnesses (2026-12-01 UTC + Compact Emergency)
-- =============================================================================

/-- Exact 2026-12-01 21:21 UTC deadlock state is unblocked (`eligible = true`, `wantFromLp = 20.7M`)
    and its post-replenish state keeps Tier-1A disabled forever. -/
theorem anti_deadlock_2026_12_01_witness :
    let navL := 23_309_694_560
    let navS := 10_000_000_000
    let inp : SolReplenishInput :=
      { solIsA := true
        epochFreshForWithdraw := true
        nowMs := 1_796_161_500_000
        lastSolReplenishMs := 1_796_160_900_000
        solReplenishCooldownMs := 45_000
        nativeNowLam := 252_100_000
        lpSolLam := 15_100_000
        lpToroAtoms := 140_700_000
        walletToroAtoms := 37_900_000
        estMuletaSolAvailLam := 15_200_000
        minWaveSolBidLam := 10_000_000
        solReplenishTargetLam := PROD_SOL_REPLENISH_TARGET_LAM
        compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
        maxResTokens := 7_250_000_000
        totalLamports := navL
        poolTokenSupply := navS }
    let d := computeSolReplenishPolicy inp
    let postNative := inp.nativeNowLam + ((d.wantFromLp + d.walletExcessToro) * navL) / navS
    let postAvailToro := (inp.lpToroAtoms - d.wantFromLp) + REPLENISH_KEEP_WALLET_TORO_ATOMS
    let restockAfterCooldown : CompactAskRestockInput :=
      { solIsA := true
        epochFreshForWithdraw := true
        nowMs := inp.nowMs + ANTI_PINGPONG_CROSS_COOLDOWN_MS + 10_000
        lastCompactAskRestockMs := 0
        lastSolReplenishMs := inp.nowMs
        compactAskCooldownMs := 45_000
        crossCooldownMs := ANTI_PINGPONG_CROSS_COOLDOWN_MS
        nativeNowLam := postNative
        compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
        availToroInventoryAtoms := postAvailToro
        compactAskMinToroAtoms := PROD_COMPACT_ASK_MIN_TORO_ATOMS
        totalLamports := navL
        poolTokenSupply := navS }
    d.eligible = true ∧
    d.compactEmergency = false ∧
    d.wantFromLp = 20_700_000 ∧
    postAvailToro = 130_000_000 ∧
    shouldRunCompactAskRestock restockAfterCooldown = false := by
  decide

/-- Compact Emergency Witness (`lpToro = 94.9M`, `native = 253M`): unblocks (`eligible = true`,
    `compactEmergency = true`, `targetSolLam = 370M`) and post-replenish `postNative < 400M`
    keeps Tier-1A disabled even after cross-cooldown expires. -/
theorem anti_deadlock_compact_emergency_witness :
    let navL := 23_309_694_560
    let navS := 10_000_000_000
    let inp : SolReplenishInput :=
      { solIsA := true
        epochFreshForWithdraw := true
        nowMs := 1_796_161_500_000
        lastSolReplenishMs := 0
        solReplenishCooldownMs := 45_000
        nativeNowLam := 253_000_000
        lpSolLam := 15_500_000
        lpToroAtoms := 94_900_000
        walletToroAtoms := 10_000_000
        estMuletaSolAvailLam := 15_500_000
        minWaveSolBidLam := 10_000_000
        solReplenishTargetLam := PROD_SOL_REPLENISH_TARGET_LAM
        compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
        maxResTokens := 7_250_000_000
        totalLamports := navL
        poolTokenSupply := navS }
    let d := computeSolReplenishPolicy inp
    let postNative := inp.nativeNowLam + (d.wantFromLp * navL) / navS
    let restockAfterCooldown : CompactAskRestockInput :=
      { solIsA := true
        epochFreshForWithdraw := true
        nowMs := inp.nowMs + ANTI_PINGPONG_CROSS_COOLDOWN_MS + 10_000
        lastCompactAskRestockMs := 0
        lastSolReplenishMs := inp.nowMs
        compactAskCooldownMs := 45_000
        crossCooldownMs := ANTI_PINGPONG_CROSS_COOLDOWN_MS
        nativeNowLam := postNative
        compactAskMinNativeLam := PROD_COMPACT_ASK_MIN_NATIVE_LAM
        availToroInventoryAtoms := (inp.lpToroAtoms - d.wantFromLp) + REPLENISH_KEEP_WALLET_TORO_ATOMS
        compactAskMinToroAtoms := PROD_COMPACT_ASK_MIN_TORO_ATOMS
        totalLamports := navL
        poolTokenSupply := navS }
    d.eligible = true ∧
    d.compactEmergency = true ∧
    d.minAskToro = 40_000_000 ∧
    d.targetSolLam = 370_000_000 ∧
    postNative < PROD_COMPACT_ASK_MIN_NATIVE_LAM ∧
    shouldRunCompactAskRestock restockAfterCooldown = false := by
  decide

end ToroFormal.KeeperInventory
