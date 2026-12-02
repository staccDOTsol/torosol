/-
  ToroFormal/RatHelpers.lean
  Minimal self-contained rational and natural number arithmetic lemmas
  for Lean 4.36.0 (zero external dependencies, zero sorry, zero custom axioms).
-/
import Std

namespace ToroFormal

theorem rat_natCast_lt {a b : Nat} (h : a < b) : (a : Rat) < (b : Rat) := by
  rw [Rat.lt_iff]
  simp only [Rat.num_natCast, Rat.den_natCast]
  omega

theorem rat_natCast_le {a b : Nat} (h : a ≤ b) : (a : Rat) ≤ (b : Rat) := by
  rcases Nat.eq_or_lt_of_le h with rfl | hlt
  · exact Rat.le_refl
  · exact Rat.le_of_lt (rat_natCast_lt hlt)

theorem rat_natCast_pos {a : Nat} (h : 0 < a) : (0 : Rat) < (a : Rat) := by
  simpa using rat_natCast_lt h

theorem rat_natCast_nonneg (a : Nat) : (0 : Rat) ≤ (a : Rat) := by
  simpa using rat_natCast_le (Nat.zero_le a)

theorem rat_div_le_iff {a b c : Rat} (hb : 0 < b) : a / b ≤ c ↔ a ≤ c * b := by
  constructor
  · intro h
    rcases Rat.le_iff_lt_or_eq.mp h with hlt | heq
    · exact Rat.le_of_lt ((Rat.div_lt_iff hb).mp hlt)
    · rw [← heq]
      have hne : b ≠ 0 := by grind
      have : a / b * b = a := by
        rw [Rat.div_def, Rat.mul_assoc, Rat.inv_mul_cancel b hne, Rat.mul_one]
      rw [this]
      exact Rat.le_refl
  · intro h
    rcases Rat.le_iff_lt_or_eq.mp h with hlt | heq
    · exact Rat.le_of_lt ((Rat.div_lt_iff hb).mpr hlt)
    · rw [heq]
      have hne : b ≠ 0 := by grind
      have : c * b / b = c := by
        rw [Rat.div_def, Rat.mul_assoc, Rat.mul_inv_cancel b hne, Rat.mul_one]
      rw [this]
      exact Rat.le_refl

theorem rat_le_div_iff {a b c : Rat} (hc : 0 < c) : a ≤ b / c ↔ a * c ≤ b := by
  constructor
  · intro h
    rcases Rat.le_iff_lt_or_eq.mp h with hlt | heq
    · exact Rat.le_of_lt ((Rat.lt_div_iff hc).mp hlt)
    · rw [heq]
      have hne : c ≠ 0 := by grind
      have : b / c * c = b := by
        rw [Rat.div_def, Rat.mul_assoc, Rat.inv_mul_cancel c hne, Rat.mul_one]
      rw [this]
      exact Rat.le_refl
  · intro h
    rcases Rat.le_iff_lt_or_eq.mp h with hlt | heq
    · exact Rat.le_of_lt ((Rat.lt_div_iff hc).mpr hlt)
    · rw [← heq]
      have hne : c ≠ 0 := by grind
      have : a * c / c = a := by
        rw [Rat.div_def, Rat.mul_assoc, Rat.mul_inv_cancel c hne, Rat.mul_one]
      rw [this]
      exact Rat.le_refl

theorem rat_mul_nonneg {a b : Rat} (ha : 0 ≤ a) (hb : 0 ≤ b) : 0 ≤ a * b := by
  rcases Rat.le_iff_lt_or_eq.mp ha with ha' | rfl
  · rcases Rat.le_iff_lt_or_eq.mp hb with hb' | rfl
    · exact Rat.le_of_lt (Rat.mul_pos ha' hb')
    · simp
  · simp

theorem rat_div_pos {a b : Rat} (ha : 0 < a) (hb : 0 < b) : 0 < a / b := by
  rw [Rat.lt_div_iff hb]
  simpa using ha

theorem rat_div_mul_div (a b c d : Rat) : (a / b) * (c / d) = (a * c) / (b * d) := by
  rw [Rat.div_def, Rat.div_def, Rat.div_def, Rat.inv_mul_rev]
  grind

theorem rat_div_cancel_right {a b : Rat} (hb : b ≠ 0) : (a / b) * b = a := by
  rw [Rat.div_def, Rat.mul_assoc, Rat.inv_mul_cancel b hb, Rat.mul_one]

theorem rat_mul_div_cancel_right {a b : Rat} (hb : b ≠ 0) : (a * b) / b = a := by
  rw [Rat.div_def, Rat.mul_assoc, Rat.mul_inv_cancel b hb, Rat.mul_one]

theorem rat_div_lt_div_of_pos_right {a b c : Rat} (h : a < b) (hc : 0 < c) : a / c < b / c := by
  rw [Rat.div_lt_iff hc, rat_div_cancel_right (by grind)]
  exact h

theorem rat_div_lt_div_of_pos_left {a b c : Rat} (ha : 0 < a) (hb : 0 < b) (hbc : b < c) :
    a / c < a / b := by
  have hc : 0 < c := by grind
  rw [Rat.div_lt_iff hc]
  have h1 : a * b < a * c := Rat.mul_lt_mul_of_pos_left hbc ha
  have hbn : b ≠ 0 := by grind
  have hmul : a * b < ((a / b) * c) * b := by
    have heq : ((a / b) * c) * b = a * c := by
      calc ((a / b) * c) * b = ((a / b) * b) * c := by grind
        _ = a * c := by rw [rat_div_cancel_right hbn]
    rw [heq]
    exact h1
  by_cases hlt : a < (a / b) * c
  · exact hlt
  · have hge : (a / b) * c ≤ a := by grind
    rcases Rat.le_iff_lt_or_eq.mp hge with hgt | heq
    · have := Rat.mul_lt_mul_of_pos_right hgt hb
      grind
    · rw [heq] at hmul; grind

theorem rat_sq_lt_sq {a b : Rat} (ha : 0 < a) (hab : a < b) : a * a < b * b := by
  have hb : 0 < b := by grind
  have h1 : a * a < a * b := Rat.mul_lt_mul_of_pos_left hab ha
  have h2 : a * b < b * b := Rat.mul_lt_mul_of_pos_right hab hb
  grind

theorem rat_pow4_lt_pow4 {a b : Rat} (ha : 0 < a) (hab : a < b) :
    a * a * a * a < b * b * b * b := by
  have hb : 0 < b := by grind
  have h2 : a * a < b * b := rat_sq_lt_sq ha hab
  have ha2 : 0 < a * a := Rat.mul_pos ha ha
  have h4 : (a * a) * (a * a) < (b * b) * (b * b) := rat_sq_lt_sq ha2 h2
  grind

theorem rat_lt_of_sq_lt_sq {a b : Rat} (_ha : 0 < a) (hb : 0 < b) (h : a * a < b * b) : a < b := by
  by_cases hlt : a < b
  · exact hlt
  · have hba : b ≤ a := by grind
    rcases Rat.le_iff_lt_or_eq.mp hba with hgt | heq
    · have := rat_sq_lt_sq hb hgt
      grind
    · rw [heq] at h; grind

theorem rat_lt_of_pow4_lt_pow4 {a b : Rat} (_ha : 0 < a) (hb : 0 < b)
    (h : a * a * a * a < b * b * b * b) : a < b := by
  by_cases hlt : a < b
  · exact hlt
  · have hba : b ≤ a := by grind
    rcases Rat.le_iff_lt_or_eq.mp hba with hgt | heq
    · have := rat_pow4_lt_pow4 hb hgt
      grind
    · rw [heq] at h; grind

end ToroFormal
