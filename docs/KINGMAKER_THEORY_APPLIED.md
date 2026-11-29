# Kingmaker Theory Applied: Self-Kingmaking `toroSOL` & the 384-Config Orca Empire

> **Applied mechanism-design blueprint translating Jarett Dunn's empirical study *Kingmakers: Liquidity Rigs and Which Identical Charts Run* (October 2026) into a positive-sum, retail-protected, multi-config liquidity architecture on Solana mainnet.**

---

## 1. Executive Summary

In *Kingmakers: Liquidity Rigs and Which Identical Charts Run* (Dunn, 14 October 2026), identical bonding-curve launches sharing the exact same pricing mathematics do **not** have identical outcomes. Holding curve state, retail participation, and creator spending fixed just before liquidity arrives, charts touched by external side-pool **liquidity rigs** run **1.3x to 2.1x** as often as matched controls—replicating out of sample across **227,538 launches** (`45,770` main + `181,768` untouched holdout). Yet on memecoin launchpads, that liquidity blessing has a brutal shadow side: because zero-backing curves and graduated AMM pools hold far less ETH than the tokens marked against them, **retail loss is unbounded**.

**`toroSOL` inverts that equation completely.** By replacing a zero-backing memecoin bonding curve with an **unmodified Sanctum SPL Stake Pool (`SP12tWFx`)** + a **2.00% Token-2022 transfer-fee burn loop**, and replacing centralized opaque rigs with **384 sovereign Orca `WhirlpoolsConfig`s** plus **browser-wallet Community LPs**, we turn predatory memecoin kingmaking into **positive-sum, monotonic-floor self-kingmaking**:

1. **Unbounded Retail Loss → Bounded Monotonic Floor**: Every `toroSOL` is 100% backed by SOL staked to Holosol (`MJnfCZPZ...`) under Sanctum's immutable mint/withdraw PDA. Even in the worst-case "every holder sells last" exit, redemption is hard-floored at **`0.9751 × NAV(t)`** (`1.249342 SOL` at live `NAV = 1.281245`, bounding immediate exit friction to `4.71%` vs unbounded `~100%` loss on memecoins).
2. **Value Leakage → Permanent Holder Compounding**: Every side-pool arbitrage cascade pays a `2.00%` Token-2022 transfer fee that is atomically swept and permanently burned (`BurnChecked` + Sanctum crank), shrinking circulating supply while SOL backing stays intact (`+28.12%` NAV floor gained since `1.0000` launch across `1,519` waves at a `98.7%` snipe fill rate).
3. **Single Pool → 384-Config Side-Pool Constellation**: Because our fee/protocol authority (`12Nqk2jy...`) controls **384 Orca `WhirlpoolsConfig`s** (`38` active hosting `130` pools / `$2,484.34` TVL, plus **`346` clean standby configs**), we can deploy **multiple independent `toroSOL` side pools** across distinct configs, tick spacings, quote assets (`SOL`, `USDC`, `JitoSOL`, `mSOL`, `stacSOL`, `HOOK`), and dispersed dynamic fee tiers (`0..600 bp` Orca + `200 bp` T22 = **`2.00%..8.00%` effective**), detonating multi-pool arb cascades at will while keeping the primary Muleta pool (`3m5V1Ufe...`) untouched at constant `30 bp`.
4. **Opaque Rig Cartel → Decentralized Community Liquidity Rig**: Browser-wallet LPs on `torosol.fun` supply virtually IL-free concentrated liquidity on `SOL/toroSOL` and correlated LST side pools (`-0.113%` full-range IL on a `+10%` NAV move!), earning **75% of swap fees** while expanding `toroSOL`'s multi-venue quote surface and accelerating NAV burns for every holder.

---

## 2. Empirical Foundations: *Kingmakers* (Dunn, Oct 2026)

### 2.1 The Natural Experiment & Replicated Effect

Dunn (2026) isolates liquidity topology from pricing mechanics by studying Pons V2 launches on Robinhood Chain (`chain 4663`) that share four immutable curve parameters (`phantomQuote = 1.68 ETH`, `fee = 100 bps`, `creatorTax = 200 bps`, `graduationThreshold = 4.2 ETH`):

| Sample / Test | Universe | Treated | Blessed Grad Rate | Matched Control | Lift (pp) [95% CI] | Multiplier | $p$-value |
|---|---|---:|---:|---:|---:|---:|---:|
| **Main window (held-out half, frozen 259 rigs)** | 45,770 ETH launches (12,871 identical-math) | 249 | **12.0%** | 5.6% | **+6.4** `[1.6, 11.2]` | **2.14x** | `0.004` |
| **Untouched holdout (frozen 259 rigs)** | 181,768 launches (36,023 identical-math) | 1,180 | **13.4%** | 10.0% | **+3.4** `[0.9, 6.0]` | **1.34x** | `0.003` |
| **Holdout half-2 (frozen rule re-applied → 47 rigs)** | 181,768 launches (36,023 identical-math) | 788 | **12.7%** | 7.6% | **+5.1** `[2.1, 8.1]` | **1.67x** | `0.0002` |
| **Cutoff invariance (`>=3` launches → 571 rigs)** | Main held-out | — | — | — | **+6.6** `[1.9, 11.2]` | — | `0.004` |
| **Cutoff invariance (`>=10` launches → 63 rigs)** | Main held-out | — | — | — | **+6.4** `[1.3, 11.5]` | — | `0.007` |
| **Oct 14 caliper + prior-min momentum (holdout)** | Holdout, 0.5 SD at exact add | 1,327 pairs | 14.3% | 12.0% | **+3.4** `[0.8, 6.0]` | 1.19x–1.34x | `< 0.01` |

**Unmatched raw contrast** is starker still: in the holdout, charts blessed by 10 minutes graduated at `9.1%` vs `0.96%` for unblessed (`Fisher p < 10^-46`); at 6 hours in the main window, `8/238` blessed charts graduated vs **`0/2,808`** unblessed.

### 2.2 The Five Transferable Mechanisms

Extracting the empirical microstructure from Dunn (2026) yields five exact levers:

1. **External Side-Pool Topology ("The Blessing")**: Rigs (`tx.from` adding positive liquidity on `>= 5` launches in 24h; only `5.4%` of first-half launches receive any side-pool add) deploy Uniswap v4/v3 pools *outside* the launchpad's own curve. Identical primary curves diverge specifically when external concentrated-liquidity pools appear alongside them.
2. **Sustained Post-Launch Window Dominance (`15m–12h`)**: In the large holdout sample (Table 2), first blessings in `1–15m` have near-zero marginal lift (`-0.7` to `+4.3 pp`), whereas **every single window from `15m` to `12h` is uniformly positive (`+5.6` to `+15.4 pp`)**: `15–30m (+11.7 pp)`, `30–60m (+9.2 pp)`, `60–120m (+15.4 pp)`, `120–240m (+5.6 pp)`, `240–360m (+11.1 pp)`, `360–720m (+8.3 pp)`. *Implication for `toroSOL`*: persistent, continuously maintained multi-pool liquidity rigs—not one-shot launch snipes—sustain durable multi-hour/multi-day momentum.
3. **Extreme / Dispersed Fee Tiers Outside Standard AMM Defaults**: The ten largest rigs all deployed zero-hook concentrated pools at **`79%–99%` static fees**—far outside conventional `5 bp`/`30 bp` pools. High-fee side pools shield LPs from passive toxic drain while monetizing price-insensitive flow and expanding the external quote/routing surface.
4. **Multi-Venue Quote Surface & Cross-Pool Flow (Not Atomic Wash Arbs)**: Dunn notes that same-transaction curve-buy vs zero-hook side-pool-sell totaled only `29` txs (`0.009 ETH`). The mechanism is **not** wash-trading inside one tx—it is persistent multi-venue liquidity depth, inventory absorption (`145.3 ETH` deposited in 24h earning `4.5 ETH` fees), and cross-venue routing into the primary/graduated pools (`+11.62 ETH` rig graduated-pool swap flow).
5. **Curve-Flow vs Pool-Retention Asymmetry ("Who Pays")**: On the `153` graduated charts (Table 4), rigs did **not** profit by dumping on the bonding curve (rig curve flow = **`-0.20 ETH`**). Instead, curve fees extracted `26.43 ETH`, creator tax extracted `42.98 ETH`, and graduated pools retained `372.70 ETH` of principal—while low-frequency retail sent **`-196.80 ETH` and `-63,815 USDG`** into tokens whose marked value exceeded pool ETH several times over. **Without a hard redemption floor, any fee-extracting multi-pool rig produces unbounded retail loss.**

---

## 3. The Structural Inversion: Why `toroSOL` Is Positive-Sum

`toroSOL` retains Mechanisms 1–4 (external multi-pool liquidity rigs, sustained 24/7 cadence, dispersed fee tiers, multi-venue routing) while **mathematically abolishing Mechanism 5 (unbounded retail loss)**.

### 3.1 Side-by-Side Comparison

| Dimension | Pons Memecoin Kingmaking (Dunn 2026) | `toroSOL` Self-Kingmaking (Solana Mainnet) |
|---|---|---|
| **Primary Venue / Pricing Curve** | Zero-backing constant-product curve (`1.68 ETH` virtual quote) | **Unmodified Sanctum SPL Stake Pool (`SP12tWFx`)** — `100%` SOL-backed (`6.4164 SOL` staked on Holosol + reserve) |
| **Mint / Freeze Security** | Launchpad factory; zero asset backing after graduation | `mintAuthority = yGRadR1W...` (Sanctum PDA; only SOL deposits mint); `freezeAuthority = None` |
| **Where Trade Taxes Go** | `26.43 ETH` curve fee + `42.98 ETH` creator tax **leave the token** | **`2.00%` Token-2022 fee is atomically burned (`BurnChecked`)** → **100% permanent NAV lift for all holders** |
| **Side-Pool Fee Architecture** | Static `79%–99%` zero-hook v4 pools controlled by 259 opaque EOAs | **384 sovereign Orca configs** (`0..600 bp` dynamic + `200 bp` T22 = `2%–8%` effective) + `25%` proto rake |
| **Worst-Case Retail Exit ("Sell Last")** | **Unbounded loss** (`-196.80 ETH` / `-63,815 USDG`; tokens >> pool ETH) | **Strictly bounded at `0.9751 × NAV(t)`** (`4.71%` max immediate exit friction at live `+2.33%` spot premium) |
| **LP Inventory Risk** | `-3.7%` 24h toxic memecoin absorption; rug risk `-95%+` | **Virtually IL-free** (`-0.113%` full-range IL at `+10%` NAV drift; both legs SOL-denominated!) |
| **Who Can Be a Liquidity Rig** | 259 centralized bot EOAs (`5.4%` selectivity) | **Open Community Liquidity Rig**: any browser wallet on `torosol.fun` earns `75%` of swap fees |
| **Time Horizon of Effect** | `15m–12h` post-launch graduation burst | **24/7 perpetual flywheel**: `1,519+` waves, `98.7%` snipe fill, `+28.12%` monotonic floor in ~5 days |

### 3.2 Proof of Bounded Downside & Monotonic Floor Compounding

Let $V_{\text{SOL}}(t)$ be total SOL inside Sanctum Stake Pool `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` and $S(t)$ be circulating `toroSOL` supply (`Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt`). Then:

$$\text{NAV}(t) = \frac{V_{\text{SOL}}(t)}{S(t)}$$

1. **Strict Monotonicity**: Sanctum's `SP12tWFx` charges `0%` deposit fee (`0/10000`), `0%` epoch fee (`0/100`), and `0.50%` withdrawal fee (`50/10000`). Deposits add $\Delta V$ and mint $\Delta V / \text{NAV}(t)$ (preserving NAV); withdrawals leave the `0.50%` fee inside $V_{\text{SOL}}$ (raising NAV); Holosol staking rewards add $r_{\text{epoch}} V_{\text{SOL}}$ every epoch (raising NAV); and every Token-2022 sweep-and-burn permanently removes $\Delta S_{\text{burn}} > 0$ from $S(t)$ at zero reduction to $V_{\text{SOL}}$:

$$\text{NAV}(t+1) = \frac{V_{\text{SOL}}(t)(1 + r_{\text{epoch}})}{S(t) - \Delta S_{\text{burn}}} > \text{NAV}(t)$$

2. **Hard Retail Redemption Floor ("All-Holders-Sell-Last" Bound)**: Because any holder can redeem via `WithdrawSol` (within available/cooled-down reserve) with `2.00%` Token-2022 transfer tax ($f_{\text{T22}} = 0.02$) and `0.50%` Sanctum withdrawal fee ($f_{\text{wd}} = 0.005$):

$$\text{Floor}_{\text{net}}(t) = \text{NAV}(t) \cdot (1 - f_{\text{T22}})(1 - f_{\text{wd}}) = 0.9751 \cdot \text{NAV}(t)$$

At live mainnet state (`slot 475483314`, `NAV = 1.281245 SOL/toroSOL`, `Spot = 1.311040 SOL/toroSOL`, `+2.33%` spot premium):
- **Hard Redemption Floor**: **`1.249342 SOL/toroSOL`**
- **Maximum Immediate Exit Friction**: **`4.71%`** (`(1.311040 - 1.249342) / 1.311040`) — mathematically impossible to suffer unbounded loss.
- **Realized Burn Proof**: `1.3746 toroSOL` permanently burned (`1.286+` keeper + `0.0870` init) against `~5.59 toroSOL` circulating supply, lifting NAV from `1.000000` to **`1.281245` (`+28.12%`)**.

3. **Floor Break-Even Horizon**: For a buyer entering at today's spot price $P_0 = 1.311040$, the number of days $T^*$ until the monotonically rising redemption floor $\text{Floor}_{\text{net}}(t)$ strictly surpasses $P_0$ at daily NAV compounding rate $g$:

$$T^* = \frac{\ln\!\left(P_0 / \text{Floor}_{\text{net}}(0)\right)}{\ln(1 + g)}$$

| Daily NAV Growth ($g$) | Annualized APY | Days Until Floor Beats Today's Spot ($T^*$) | Multiple vs ~7% Vanilla Staking |
|---:|---:|---:|---:|
| `+0.25% / day` | `148.8%` | `19.31 days` | `21.3x` |
| `+0.50% / day` | `517.5%` | `9.66 days` | `73.9x` |
| `+1.00% / day` | `3,678.3%` | `4.84 days` | `525.5x` |
| `+2.00% / day` | `137,640.8%` | `2.43 days` | `>19,000x` |
| `+5.00% / day` (realized 5d pace) | — | **`0.99 days`** | `>100x` realized 5d window |

---

## 4. Multi-Config Side-Pool Liquidity Rig Blueprint (384-Config Empire)

### 4.1 Why 384 Sovereign `WhirlpoolsConfig`s Are an Unfair Structural Edge

On Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`), every pool PDA is derived deterministically as:

$$\text{WhirlpoolPDA} = \text{PDA}\!\left(\text{"whirlpool"},\; \text{config},\; \text{mintA},\; \text{mintB},\; \text{tickSpacing}_{\text{le16}}\right)$$

Projects using Orca's public config have zero control over `feeRate`, receive `0%` protocol fee rake, and cannot deploy independent parallel pools at the same tick spacing. Our Orca authority (`12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2`) holds both `fee_authority` (offset `8`) and `collect_protocol_fees_authority` (offset `40`) on **384 `WhirlpoolsConfig` accounts** (`dataSize = 108`):

- **Active Empire Footprint**: `38` active configs hosting `130` active pools (`L > 0`, `$2,484.34` TVL, `1,554` total pools / `1,424` dormant), spanning `13` active fee tiers (`0.00 bp` to `600.00 bp`, Empire FTDI = **`89.59 / 100`**).
- **Clean Expansion Capacity**: **`346` idle `WhirlpoolsConfig`s** (`0` active pools) ready to host isolated `toroSOL` side-pool rigs with Dynamic Tick Arrays (`148 B` rent each), independent `feeRate` surfing (`0..60,000` hundredths of a bp = `0.00%..6.00%`), and `25.00%` (`2500 bps`) protocol fee rake straight to working capital.
- **Why Separate Configs Solve Bot Fee-Cache Staleness**: Our keeper (`03_keeper_service.ts` v2.48) proved that holding Tier 1 (`3m5V1Ufe...`) constant at `30 bp` eliminated Jupiter/Jito stale-fee misses and drove arber snipes to **`98.7%`**. By isolating dynamic fee-surfing onto **separate side-pool configs** (Tiers 0, 2, 3, 4), Tier 1 stays 100% locked and pristine while the surrounding side-pool constellation surfs `0..600 bp` aggressively!

### 4.2 The Five-Tier `toroSOL` Self-Kingmaking Rig Constellation

| Tier | Rig ID | Pair | Quote Mint | Config / Pool Status | Tick Spacing | Base Fee (`Surf Range`) | Effective 1-Way w/ T22 | Target Price Band | Primary Role in Kingmaker Engine |
|---|---|---|---|---|---:|---:|---:|---|---|
| **Tier 0** | `sol-toro-funnel` | `SOL / toroSOL` | `So111111...` | **NEW** (from 346 idle `12N` configs) | `4` | `2 bp` (`0–15 bp`) | `2.02%` (`2.00–2.15%`) | `[NAV+1.8%, NAV+2.6%]` | **Tight Arber Funnel**: cuts Mint→Sell threshold by `-28.7 bp` (`+206.1 bp` vs `+234.8 bp` on Tier 1) to catch sub-235bp micro-arbs & feed Jupiter split-routes |
| **Tier 1** | `sol-toro-muleta` | `SOL / toroSOL` | `So111111...` | **LIVE & PROTECTED** `3m5V1Ufe...` (`2JFwRaPC...`) | `8` | **`30 bp` FIXED** | `2.30%` | Keeper-managed (`L=551B–2.93T`) | **Flagship Matador Engine**: `1,519+` waves, `98.7%` snipe rate. **HARD RULE: NEVER touched by `08_fleet_inducer.ts`!** |
| **Tier 2** | `sol-toro-fomo-rig` | `SOL / toroSOL` | `So111111...` | **NEW** (from 346 idle `12N` configs) | `64` | `300 bp` (`5–600 bp`) | `5.00%` (`2.05–8.00%`) | `[NAV+2.8%, NAV+18.0%]` | **High-Fee Capture Rig** (Solana analog of Dunn's 79–99% rig): catches FOMO overflow at `3–8%` total fee+T22; dropping `feeRate` `300→5 bp` after a spike detonates an instant Sanctum arb cascade! |
| **Tier 3** | `usdc-toro-bridge` | `USDC / toroSOL` | `EPjFWdd5...` | **DEPLOYED / DORMANT (`L=0`)** `559rsvoX...` (`2JFwRaPC...`) | `64` | `30 bp` (`5–300 bp`) | `2.30%` (`2.05–5.00%`) | `[Spot-11%, Spot+11%]` | **Priority #1 Reactivation**: turns every `±2.5%` SOL/USD move into **zero-bait triangular arbs** across `BSddxwYW` (`SOL/USDC`, `2bp`) ↔ Sanctum ↔ `559rsvoX` (all under `12N` 25% rake!) |
| **Tier 4A** | `jitosol-toro-lst` | `JitoSOL / toroSOL` | `J1toso1u...` | **NEW** (from 346 idle `12N` configs) | `8` | `10 bp` (`2–100 bp`) | `2.10%` (`2.02–3.00%`) | `[Ratio-2%, Ratio+10%]` | **Correlated LST Rig #1**: virtually zero IL (`ρ > 0.999`), links JitoSOL's $B+ Solana routing graph directly to `toroSOL` in 1 hop |
| **Tier 4B** | `msol-toro-lst` | `mSOL / toroSOL` | `mSoLzYCx...` | **NEW** (from 346 idle `12N` configs) | `8` | `15 bp` (`2–100 bp`) | `2.15%` (`2.02–3.00%`) | `[Ratio-2%, Ratio+10%]` | **Correlated LST Rig #2**: virtually zero IL, unlocks direct Marinade/Sanctum Infinity routing & epoch APY drift arbs |
| **Tier 4C** | `stacsol-toro-lst` | `stacSOL / toroSOL` | `6K4xdfEk...` | **NEW** (from 346 idle `12N` configs) | `16` | `75 bp` (`5–300 bp`) | `2.75%` (`2.05–5.00%`) | `[Ratio-3%, Ratio+12%]` | **Sister Token-2022 LST Rig**: pairs Stacc's `stacSOL` (700 holders, ~2.96 SOL NAV) directly with `toroSOL` — double-LST synergy + community LP magnet |
| **Tier 4D** | `hook-toro-triangle` | `HOOK / toroSOL` | `XEEu6i2p...` | **NEW** (config `HDE78Mg7...` or idle) | `64` | `200 bp` (`5–600 bp`) | `4.00%` (`2.05–8.00%`) | `[Spot-25%, Spot+40%]` | **Closed 4-Pool Sovereign Loop**: links `9zST8JLN` (`SOL/HOOK`) + `FnfJEV3F` (`HOOK/USDC`) + `559rsvoX` (`USDC/toroSOL`) + `3m5V1Ufe` (`SOL/toroSOL`) — 100% `12N` 25% rake |

### 4.3 Exact Arbitrage Clearing Mathematics (Single-Burn vs Double-Burn Cascades)

Every `toroSOL` transfer into or out of an Orca vault withholds `f_T22 = 2.00%`. Crucially, Sanctum `DepositSol` (mint) and `WithdrawSol` (burn) incur **0%** transfer tax (only `0.50%` Sanctum withdrawal fee on redeem). That creates **two distinct cascade regimes**:

1. **Regime A — Sanctum-Anchored Single-Burn Cascade (1× T22 Transfer = `2.00%` Burn)**:
   - **Upward (`SOL → Sanctum DepositSol → Sell toroSOL on Rig X`)** clears whenever:
     $$\frac{\text{Spot}_X}{\text{NAV}} > \frac{1}{(1 - f_{\text{T22}})(1 - f_X)}$$
   - **Downward (`Buy toroSOL on Rig X → Sanctum WithdrawSol → SOL`)** clears whenever:
     $$\frac{\text{Spot}_X}{\text{NAV}} < (1 - f_X)(1 - f_{\text{T22}})(1 - f_{\text{wd}})$$

2. **Regime B — Cross-Pool Double-Burn Cascade (2× T22 Transfers = `3.96%` Burn — 2× NAV Lift per SOL Volume!)**:
   - **Direct `Buy toroSOL on Pool A → Sell toroSOL on Pool B`** clears whenever:
     $$\frac{\text{Spot}_B}{\text{Spot}_A} > \frac{1}{(1 - f_A)(1 - f_B)(1 - f_{\text{T22}})^2}$$

| Cascade Path | Orca Fee(s) | Upward Clear (`Spot / NAV`) | Downward Clear (`Spot / NAV`) | T22 Burn per Unit | Protocol Rake Venues Hit |
|---|---:|---:|---:|---:|---|
| **Tier 0 Funnel ↔ Sanctum** | `2 bp` | **`+206.1 bp`** (`1.02061x`) | **`-251.0 bp`** (`0.97490x`) | `2.00%` | 1 (`12N` Tier 0) |
| **Tier 1 Muleta ↔ Sanctum (LIVE)** | `30 bp` | **`+234.8 bp`** (`1.02348x`) | **`-278.3 bp`** (`0.97217x`) | `2.00%` | 1 (`2JFwRaPC` Tier 1 — matches live `1.3112 / 1.2455`!) |
| **Tier 3 USDC ↔ BSddxwYW ↔ Sanctum** | `30 + 2 bp` | **`+236.8 bp`** (`1.02368x`) | **`-280.2 bp`** (`0.97198x`) | `2.00%` | **2 (`2JFwRaPC` + `CuRxokDV` BSddxwYW)** |
| **Tier 2 Capture (Base) ↔ Sanctum** | `300 bp` | **`+519.7 bp`** (`1.05197x`) | **`-541.5 bp`** (`0.94585x`) | `2.00%` | 1 (`12N` Tier 2) |
| **Tier 2 Capture (Max Surge) ↔ Sanctum** | `600 bp` | **`+855.4 bp`** (`1.08554x`) | **`-834.1 bp`** (`0.91659x`) | `2.00%` | 1 (`12N` Tier 2) |
| **Double-Burn `Tier 0 → Tier 1`** | `2 + 30 bp` | **`+445.7 bp`** (`1.04457x`) | — | **`3.96%` (2×)** | **2 (`12N` Tier 0 + Tier 1)** |
| **Double-Burn `Tier 1 → Tier 2` (Detonated)** | `30 + 5 bp` | **`+448.9 bp`** (`1.04489x`) | — | **`3.96%` (2×)** | **2 (`12N` Tier 1 + Tier 2)** |

### 4.4 Dynamic Fee-Flip Cascade Ignition Protocol (`0..600 bp`)

How `08_fleet_inducer.ts` v2.0 actively ignites cascades across non-keeper side-pool rigs **without burning principal**:

1. **Cascade Detonation (`Fee-Lock Release`)**: When organic buying pushes Tier 2 (`300 bp`) or Tier 3 (`USDC/toroSOL`) to a `+3.5%..+6.0%` premium over Sanctum NAV—below Tier 2's `+5.20%` clearing line, so it sits **fee-locked**—`fleet_inducer` drops `feeRate` via `ixSetFeeRate` from `300 bp → 5 bp` (dropping the clearing threshold instantly from `+5.20% → +2.09%`). Jupiter/Jito arbers immediately snap the `+1.4%..+3.9%` risk-free spread in 1–2 slots, executing a `2.00%` T22 burn + LP/protocol fee accrual, after which `fleet_inducer` restores `300 bp`!
2. **FOMO Surge Lift**: During breakout candles where `|gapBps|` on a non-keeper rig exceeds `500 bp` with fresh fills (`idle < 3m`), lift `feeRate` toward `min(60000, 0.55 * (|gapBps| - 200))` to maximize LP + `25%` protocol fee capture without choking flow.
3. **Adaptive Clearing-Fee Hunt**: On any side pool with a real external gap (`|gapBps| >= 220 bp` for `toroSOL` pools, `>= 8 bp` for non-T22 fleet pools) and zero owed-fee delta for `>= 3m`, decay `feeRate` by `35%` per step down to the tier floor (`2 bp`) until Jupiter/Jito searchers bite.
4. **Zero-Bait Macro Vol Harvesting (`BSddxwYW` ↔ `559rsvoX`)**: Keep `BSddxwYW` (`SOL/USDC`, `$587` TVL) surfing `2–25 bp` alongside reactivated `559rsvoX` (`USDC/toroSOL`, `5–300 bp`). Every `±2.5%` intraday SOL/USD move naturally creates a `>237 bp` triangular arb requiring **0.000 SOL of operator bait**.

---

## 5. Decentralized Community Liquidity Rig (Browser-Wallet LPs on `torosol.fun`)

In Dunn (2026), `259` opaque wallets monopolized the kingmaker blessing while taking `-3.7%` 24h toxic memecoin absorption. On `torosol.fun`, **every browser wallet (Phantom, Solflare, Backpack)** joins a transparent, open **Community Liquidity Rig** where LP inventory is **100% SOL-backed**.

### 5.1 Why `SOL / toroSOL` & LST Side Pools Are Virtually IL-Free

Standard AMM Impermanent Loss for a price ratio shift $k = P_1 / P_0$ is $\text{IL}(k) = \frac{2\sqrt{k}}{1+k} - 1$. Because both legs of `SOL/toroSOL`, `JitoSOL/toroSOL`, `mSOL/toroSOL`, and `stacSOL/toroSOL` are SOL-denominated (`ρ ≈ 1.00` vs USD), price ratio drift $k$ is driven almost exclusively by **positive monotonic NAV compounding**—never by a `-95%` memecoin rug:

| Pair / Scenario | Ratio Shift ($k$) | Full-Range IL | Concentrated Band Effect | LP Outcome |
|---|---:|---:|---|---|
| **`SOL / toroSOL` (+2% NAV drift)** | `1.02x` | **`-0.0049%`** (`0.5 bp`) | Stays centered in active ticks | Pure `75%` fee yield |
| **`SOL / toroSOL` (+5% NAV drift)** | `1.05x` | **`-0.0297%`** (`3.0 bp`) | Smoothly sells `toroSOL` → SOL above NAV | Profitable auto-take-profit + fees |
| **`SOL / toroSOL` (+10% NAV drift)** | `1.10x` | **`-0.1134%`** (`11.3 bp`) | Converts to 100% SOL above entry NAV | Strictly more SOL than start + fees |
| **`SOL / toroSOL` (+28.12% realized)** | `1.281x` | **`-0.7629%`** (`76.3 bp`) | Exits into SOL at upper tick profit | Zero rug risk; NAV floor up `+28%` |
| **Volatile Token (-50% drawdown)** | `0.50x` | `-5.7191%` | 100% stuck in falling token | Severe loss |
| **Memecoin Crash (-80% to -95%)** | `0.20x–0.05x` | **`-25.46%` to `-57.41%`** | Bag-holding worthless asset | Unbounded loss (Dunn Table 4) |

### 5.2 Community Rig Flow & Presets for `OrcaLpOpps.tsx`

```
Browser Wallet LP (Phantom/Solflare/Backpack)
   │  1-click openPositionWithTokenExtensions + increaseLiquidityV2 (w/ 2% T22 gross-up)
   ▼
Multi-Config toroSOL Side-Pool Constellation (Tiers 0–4 under 12Nqk2jy configs)
   │  Expands Multi-Venue Quote Surface + Fee-Tier Dispersion Index (0 -> 93.8/100)
   ▼
Jupiter Metis + Sanctum Router + Jito Searchers Route More Volume & Cascades
   ├──► 75% Orca Swap Fees ──────► Browser-Wallet Community LPs (1-click COLLECT FEES)
   ├──► 25% Orca Protocol Rake ──► 24/7 Matador & Fleet Arb-Induction Engine
   └──► 2.00% Token-2022 Tax ────► Atomic BurnChecked + Crank ──► Higher SOL/toroSOL NAV Floor!
```

Recommended LP band presets (all include `+2.05%` Token-2022 transfer-fee gross-up buffer on `tokenMax` for `toroSOL` leg):
- **Arber Snipe Band (`SOL/toroSOL` Tier 1 / Tier 0)**: `[NAV, NAV + 3.5%]` — maximum fee density directly over the `98.7%`-sniped Muleta & Sanctum arb lines.
- **Drift-Proof Bull Band (`SOL/toroSOL` Tier 1)**: `[NAV - 1.0%, NAV + 8.0%]` — wide upward runway for weeks of monotonic NAV compounding without going out-of-range.
- **Wide Passive (`SOL/toroSOL` Tier 1 / Tier 4 LSTs)**: `[-5.0%, +20.0%]` — set-and-forget correlated LST yield.
- **FOMO Capture Shield (`SOL/toroSOL` Tier 2, `300–600 bp`)**: `[NAV + 2.8%, NAV + 18.0%]` — single-sided `toroSOL` ask liquidity harvesting `3%–8%` total fee+T22 on breakout candles.
- **Macro Vol Harvester (`USDC/toroSOL` Tier 3 `559rsvoX`, `L=0` Wide Open)**: `[Spot - 11%, Spot + 11%]` — first depositor earns **100% of LP fees** and reactivates direct Jupiter USDC routing!

---

## 6. The Kingmaker Scorecard (Tab 2 Specification for `torosol.fun`)

Tab 2 (`FLEET ARB & LP`) displays a live **Kingmaker Scorecard** computed directly from `state/fleet_telemetry.json` + `/api/state` + `state/kingmaker_blueprint.json`.

### 6.1 Six Core Scorecard Metrics + Composite Index

| # | Metric Key | Label | Exact Formula / Definition | Live Baseline (`2026-11-29`) | Target State | Accent Color |
|---:|---|---|---|---|---|---|
| **1** | `sidePoolRigCount` | **Side-Pool Rig Count** | Active (`L > 0`) `toroSOL` side pools across distinct `(config, quoteMint, ts)` + total active empire rigs (`12N` 384 configs + `331` locked LPs) | **`1`** `toroSOL` (`3m5V1Ufe`) · **`130`** Empire (`38/384` cfgs, `346` standby) · `13` Locked LPs | **`6–8`** `toroSOL` rigs (`Tiers 0–4`) | `#00e5ff` (cyan) |
| **2** | `multiVenueRouteCoveragePct` | **Multi-Venue Route Coverage** | $100 \times \frac{\sum w_i \cdot \mathbb{1}[\text{2-way executable}_i]}{\sum w_i}$ across 6 quote pairs (`Sanctum SOL`, `Orca SOL`, `USDC`, `JitoSOL`, `mSOL`, `stacSOL/HOOK`) | **`33.3%`** (`2/6` pairs: Sanctum + Orca SOL; Jupiter 2-way 200 OK) | **`>= 85%`** (`5–6/6` pairs live) | `#00ff94` (emerald) |
| **3** | `feeTierDispersionIndex` | **Fee-Tier Dispersion Index (FTDI)** | $100 \times \left(0.6 \frac{H_{\text{5-bucket}}}{\ln 5} + 0.4 \frac{\log_{10}(1 + f_{\max} - f_{\min})}{\log_{10}(601)}\right)$ across 5 buckets `[0–5, 5–25, 25–50, 50–150, 150–600 bp]` | Empire: **`89.59 / 100`** (`13` tiers, `0–600 bp`) · `toroSOL`: **`0.00 / 100`** (`1` tier @ `30 bp`) | `toroSOL`: **`93.8–98.1 / 100`** (`7` tiers, `2–600 bp`) | `#ffb800` (gold) |
| **4** | `arberCascadeVelocity` | **Arber Cascade Velocity** | Composite of `snipeFillRatePct`, `totalArbWaves`, `clearingEdgeBps`, `fleetArbFills24h`, and `cascadeMultiplier` (multi-hop swaps per operator wave) | **`98.7%`** snipe (`1,490/1,509`, `1,519` waves, `12 bp` edge) + live `BSddxwYW` 2bp fills | `>= 95%` fill · `>= 2.0x` cascade multiplier | `#ff7a00` (amber) |
| **5** | `floorCompoundingVsBaseline` | **Floor Compounding vs Baseline** | Realized SOL-NAV growth vs `7.0%` vanilla Solana staking APY (`navGainPct`, `totalBurnedToro`, `burnContributionPct`, `alphaMultiplierVsStaking`) | **`+28.12%` in ~5d** (`NAV 1.281245`, `1.3746 toroSOL` burned) vs `~0.10%` 5d staking baseline (**`>280x`** realized) | Sustained `>= 20x` vanilla staking APY | `#00ff94` (emerald) |
| **6** | `retailProtectionGuarantee` | **Retail-Protected Monotonic Guarantee** | On-chain invariant proof: `solBackingRatioPct = 100%`, `hardFloorSol = 0.9751 * NAV`, `maxImmediateExitFrictionPct`, `daysToFloorBreakeven`, `freezeRevoked = true` | **`100%` SOL-backed** · Floor **`1.249342 SOL`** · Max Friction **`4.71%`** (vs **`∞`** on Pons!) | Always `100%` backed, `freeze = None`, `< 5%` friction | `#ff1e42` (crimson) |

### 6.2 Composite `Kingmaker Blessing Index` (`0–100`)

$$\text{KBI} = 0.20\,S_{\text{rigs}} + 0.15\,S_{\text{mvrc}} + 0.15\,S_{\text{ftdi}} + 0.20\,S_{\text{velocity}} + 0.15\,S_{\text{compound}} + 0.15\,S_{\text{retail}}$$

where $S_{\text{rigs}}^{\text{toro}} = \min(100,\; 100 \cdot N_{\text{toro}} / 6)$ and $S_{\text{rigs}}^{\text{blended}} = \min(100,\; 70 \cdot N_{\text{toro}} / 6 + \min(30,\; 30 \cdot N_{\text{empire}} / 130))$.

- **Current Baseline KBI**: `toroSOL`-only = **`58.1 / 100`** (`S_rigs=16.7`, `S_mvrc=33.3`, `S_ftdi=0.0`, `S_velocity=98.7`, `S_compound=100`, `S_retail=100`); Blended w/ 384-Config Empire FTDI (`89.59`) & `130` active rigs (`S_rigs=41.7`) = **`76.5 / 100`**.
- **Post-Deployment Target KBI (Tiers 0–4 live)**: **`98.8 / 100`** (`BLESSED // SELF-KINGMAKING ACTIVE`).

---

## 7. Actionable Handoffs & Non-Negotiable Guardrails

### Hard Guardrails (All Contributors)
- **Keeper Isolation**: `3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up` (Tier 1) and `03_keeper_service.ts` stay untouched by fleet fee-surfing or competing swaps.
- **SOL Reserve Protection**: Operator wallet `331nEBz4...` native SOL strictly `>= 0.183 SOL` for `setFeeRate` and `>= 0.205 SOL` for harvests/deploys (keeper floor is `0.180 SOL`).
- **Stake Immutability**: Holosol delegated stake (`6.4164 SOL` on `MJnfCZPZ...`) is never pulled for AMM LP.
- **Simulation Gate**: Every mainnet transaction simulates with `sigVerify: true` before broadcast. Never run negative-EV self-nudging where third-party LPs pocket `75%` of slippage.

### Per-Track Implementation Specs
1. **`@fleet-engineer` (`src/08_fleet_inducer.ts` v2.0 + `state/fleet_telemetry.json`)**:
   - Emit a `kingmakerScorecard` object inside `fleet_telemetry.json` implementing the exact 6 metrics + `kingmakerBlessingIndex` from `state/kingmaker_blueprint.json`.
   - Support dynamic side-pool cascade detonation (`Fee-Lock Release`: drop `feeRate` to `5 bp` when a non-keeper `toroSOL` side pool sits `>= 300 bp` above NAV with zero fills, then restore base fee post-arb) and track `BSddxwYW ↔ 559rsvoX ↔ Sanctum` triangular spreads.
2. **`@lp-wallet-architect` (`src/lib/orcaLp.ts` + `src/components/OrcaLpOpps.tsx`)**:
   - Wire `state/kingmaker_blueprint.json`'s `sidePoolRigTiers` & `communityLpPresets` into `OrcaLpOpps.tsx`, labeling browser-wallet depositors as **"Community Liquidity Rig Co-Kingmakers"**.
   - Display exact IL comparisons (`-0.03%` at `+5%` drift / `-0.11%` at `+10%` vs `-57.4%` memecoin rug) + live `2.00%` Token-2022 transfer-fee gross-up on `tokenMax`, leading with Flagship Tier 1 (`3m5V1Ufe`), Priority Reactivation Tier 3 (`559rsvoX`, `L=0`), and ready-to-launch Tier 0/2/4 multi-config rigs.
3. **`@site-builder` (`torosol.fun` Tab 2 + `/api/fleet` + Volume Aggregator)**:
   - Mount a prominent **"KINGMAKER SCORECARD"** section at the top of Tab 2 (`FLEET ARB & LP`) rendering the 6 live KPI cards + composite `Kingmaker Blessing Index` gauge + Dunn (2026) vs `toroSOL` inversion callout (`Unbounded Retail Loss → 4.71% Bounded Floor / +28.12% Monotonic NAV`).
   - Make GeckoTerminal `/pools/multi/...` volume aggregation dynamically read all deployed `toroSOL` rig pool addresses from the blueprint so every new side pool automatically rolls into the fixed 24h DEX volume tile!
4. **`@toro-ops` (Multi-Config Side-Pool Rollout Sequence)**:
   - Phase 1 (Zero extra capital): Reactivate `559rsvoX` (`USDC/toroSOL`) via browser-wallet Community LPs on `torosol.fun`.
   - Phase 2 (Low rent, ~`0.025 SOL` each w/ Dynamic Tick Arrays): Deploy Tier 0 (`SOL/toroSOL`, `ts=4`, `2 bp`) and Tier 2 (`SOL/toroSOL`, `ts=64`, `300 bp`) on two clean idle `12Nqk2jy` configs.
   - Phase 3: Deploy Tier 4 correlated LST rigs (`JitoSOL/toroSOL`, `mSOL/toroSOL`, `stacSOL/toroSOL`, `HOOK/toroSOL`) on dedicated `12Nqk2jy` configs so Community LPs and Jupiter Metis expand `Multi-Venue Route Coverage` from `33.3% → 100%` and `toroSOL FTDI` from `0 → 93.8+`.

---

*Reference: Jarett Dunn (2026), "Kingmakers: Liquidity Rigs and Which Identical Charts Run", research article draft (14 October 2026), public replication code & frozen actor hashes at `github.com/staccDOTsol/the-book` (`kingmaker-test/forensics/kingmaker`). Machine-readable schema: `state/kingmaker_blueprint.json`.*
