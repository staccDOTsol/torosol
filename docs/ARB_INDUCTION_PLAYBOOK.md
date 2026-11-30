# Multi-AMM Arbitrage-Gap Induction & Dynamic Fee-Lever Playbook

> **Quantitative Mechanism Design for 24/7 Arber Induction Across 384 Orca WhirlpoolsConfigs (`12Nqk2jy`), 8 Raydium Locked CLMMs, 5 Custom Orca Locked LPs, Token-2022 Transfer-Fee Authorities, and Sanctum `SP12tWFx` (`331nEBz4`)**
>
> *Companion machine-readable specification: `state/arb_opportunities.json` · Aligned with `docs/KINGMAKER_THEORY_APPLIED.md`*

---

## 1. Executive Summary & Live On-Chain Audit

We audited the entire live Solana mainnet graph controlled by our two authority keys:

| Authority / Venue Scope | Verified On-Chain Inventory (Slot `475,483,314`) | Controllable Levers |
|---|---|---|
| **Orca `WhirlpoolsConfig` Authority** (`12Nqk2jy...`) | **384** configs · **1,554** total pools · **130** active pools (`$2,484.34` TVL) | `feeRate` (`0..60,000` = `0..600 bp`), `protocolFeeRate` (`0..2,500` = `0..25%`), `collectProtocolFeesV2` |
| **toroSOL Flagship + Sanctum LST** (`331nEBz4...`) | `3m5V1Ufe` `SOL/toroSOL` (`L_usd = $101,415`, `5,399x` conc.) + `3X1zrKG6` Sanctum (`7.09 SOL` TVL, `NAV = 1.2826`, `+28.26%`) + `559rsvoX` `USDC/toroSOL` (dormant `L=0`) | `100%` LP share + `25%` proto = `100%` swap fee + **`200 bp` T22 burn tax** (`transferFeeConfigAuth` & `withdrawWithheldAuth`) + `0%` Sanctum mint / `0.5%` withdraw |
| **8 Raydium Locked CLMM NFTs** (`LockrWmn6K...`) | **`$2,596.87`** locked LP across 5 pools (`$3,378.74` pool TVL): `A7zB4JfJ` (`SOL/Fr28jE` x4 = `$455`), `85dLiL4e` (`pSYRpD/9ZGVzP` = `$553`), `E4spuZZu` (`3icjCd/USDC` = `$449`), `B9dWrQ9z` (`CHAT/USDC` = `$1,052`), `GfzehuSY` (`SOL/BABY100X` = `$87`) | Live & claimable via `collectClmmFeesAndRewards` (currently `0/0` accrued `feeGrowthInside`); Raydium fee immutable; 4 active positions sit at 100% active `L` on one-sided boundary ticks (resting asks); `85dLiL4e` is out of range |
| **5 Custom Orca Locked LP NFTs** (`5aeHmtp3` / `8EoaVgNr` / `6drxnwCC`) | `H2mo3scn` (`SOL/LAUNCHIT`), `7HS7UhSF` (`SOL/LAUNCHIT`), `BKSM7jo6` (`SOL/BTC`) | **DOUBLE CRITICAL FINDING:** (1) Live active `LP_share` is only **`1.96%`** (`H2mo3scn`), **`2.07%`** (`BKSM7jo6`), and **`0.00%`** (`7HS7UhSF`, OOR by 2 ticks) vs `1,014.7B` third-party `L`; AND (2) all 3 custom locker programs had their `ProgramData` permanently closed (`UnsupportedProgramId`), making **collectable LP share `0.00%`** (**25% protocol-rake ONLY** via `12N`!) |
| **Token-2022 Authorities** (`331nEBz4...`) | `toroSOL` (`Gmd2K22W`, `200bp` active), `HOOK` (`XEEu6i2p`, `mintAuth`, `0bp`, live Titan-routed), `FqsRsiUM` (`mintAuth`, dormant), `HWPFm6cr` & `3GV5r29e` (`200bp`, dormant) | Dynamic `transferFeeBps`, withheld burn/withdraw, mint control |

### Five Critical Empirical Discoveries That Change Fleet Strategy Immediately

1. **External Counter-Leg Fees (`f_ext = 100 bp` on Meteora) Dominate `CaLyry` & `v62Jv9`:** On-chain inspection of Meteora Dynamic AMM `6wSRYHNg` (`CaLyry/SOL`, `$4,546` TVL) and `DP2wWh4n` (`v62Jv9/SOL`, `$6,247` TVL) proves **both charge exact trade fee `1,000 / 100,000 = 100.00 bps`**. That explains why `CdvDD8WM` (`CaLyry/USDC`, `$361` TVL) sat untouched at `+67.7 bps` even when hunted down to `2.00 bp` (wasting 8 `setFeeRate` txs): `67.7 bp < 101 bp` is mathematically unarbitrageable! Lifting `CdvDD8WM` to **`42 bp`** (`+9.2x` revenue) and `EEEEBfiP` (`v62Jv9/USDC`) from `0.50 bp -> 45 bp` (`+60x` revenue) captures dramatically more protocol rake with zero wasted hunt gas.
2. **TransferHook `Error 6050` Creates an Uncontested `+6,496 bps` (`$11.67` Net) `FLY` Triangle:** `B9jiKecd` (`SOL/FLY`, `$290`) <-> `FqQesD6A` (`FLY/USDC`, `$477`) exhibits a live `+64.96%` cross-price dislocation (`119.05` implied vs `72.16` live SOL/USDC). Searcher bot `BLXJD1mi` is spamming atomic arbs every 2 seconds and failing 20/20 times with Orca `Error 6050: NoExtraAccountsForTransferHook` (`FLY` hook `8h5bqpsB` requires 14 accounts from `EwqnCcwkh...`). Hunting `B9jiKecd` down to `2.26 bp` was burning gas AND leaving only `$0.04` in protocol rake if a bot fixes its hook resolver. Park BOTH pools at **`600 bp`** (`$1.07+` protocol rake) and dry-run simulate a 0%-fee direct arb with `RemainingAccountsInfo` (`+0.1617 SOL / +$11.67` optimal profit on `0.5690 SOL` input).
3. **Titan (`T1TANpTe`) & `proVF4pM` Route Custom-Config Whirlpools Invisible to Jupiter:** Even though Jupiter returns `NO_ROUTES_FOUND` / `TOKEN_NOT_TRADABLE` for custom-config pools (`BSddxwYW`, `9zST8JLN`, `FnfJEV3F`, `CdvDD8WM`, `EEEEBfiP`), live mainnet transaction logs prove Titan (`T1TANpTe`) and `proVF4pM` continuously execute atomic 2-hop and 3-hop arbs through **all five**. In particular, `SOL <-> 9zST8JLN <-> HOOK <-> FnfJEV3F <-> USDC` is live-arbed to within `-1.10 bps`! Lifting `FnfJEV3F` from `0.50 bp -> 3.50 bp` and `9zST8JLN` to `3.50 bp` increases dual-leg rake by **`2.5x`**.
4. **0%-Fee Self-Nudging Is Strictly `-EV` on Every Non-Burn Pool (Including `H2mo3scn` / `BKSM7jo6` / `7HS7UhSF`!):** Our closed-form conservation proof below proves that even at `LP_share = 100%` without a supply-burn multiplier or exogenous Kingmaker flow, 0%-fee self-nudging loses exactly the arber's profit plus gas; at `collectable LP_share = 0%` (`BSddxwYW`, plus `H2mo3scn` / `BKSM7jo6` / `7HS7UhSF` whose nominal `0%–2.07%` LPs sit behind permanently closed `ProgramData` lockers), it **leaks `87.50%` of our slippage directly to third-party LPs & arbers**. Self-nudging must be strictly restricted to `toroSOL`'s burn-compounding architecture (or verified Kingmaker exogenous-flow rigs).
5. **Gas-Breakeven Hysteresis Eliminates `setFeeRate` Gas Bleed:** A single `setFeeRate` tx costs `~0.00000503 SOL` (`$0.000363`), while a `40 bp` gap on `$8.02` depth (`HOOK`) yields `$0.000004` in protocol rake (`90x` less than 1 tx!). Locking low-`L_usd` pools to optimal stationary fees and gating dynamic surges on the exact gas-breakeven threshold cuts gas spend by `>90%` while increasing net revenue.

---

## 2. Complete Cross-Pool & Multi-AMM Arbitrage Graph

```mermaid
flowchart LR
    subgraph Authorities["Controlled Authorities"]
        A12N["12Nqk2jy: 384 Orca Configs<br/>feeRate 0-600bp · protoRate 25%"]
        A331["331nEBz4: T22 + LPs + Sanctum<br/>200bp Burn · 13 Locked LPs"]
    end

    subgraph Rank1["Rank #1: toroSOL Flagship (100% Capture + 200bp Burn)"]
        SANC["Sanctum SP12tWFx<br/>0% Mint / 0.5% Redeem<br/>NAV = 1.2826 SOL"]
        TORO_SOL["Orca 3m5V1Ufe SOL/toroSOL<br/>L_usd = $101.4k · 30bp · 100% LP"]
        TORO_USDC["Orca 559rsvoX USDC/toroSOL<br/>Dormant L=0 -> Zero-Bait Triangle"]
    end

    subgraph Rank2["Rank #2: High-Freq Exogenous Surf"]
        BSDD["Orca BSddxwYW SOL/USDC<br/>$587 TVL · f*=3bp · 25% Rake"]
        EXT_SOL["Byreal / Phoenix / Orca<br/>SOL/USDC (f_ext = 1bp)"]
    end

    subgraph TriCycles["Ranks #3-#6: Multi-Pool Triangular Cycles"]
        HOOK_S["9zST8JLN SOL/HOOK ($13)"]
        HOOK_U["FnfJEV3F HOOK/USDC ($21)"]
        FLY_S["B9jiKecd SOL/FLY ($290)"]
        FLY_U["FqQesD6A FLY/USDC ($477)"]
        CAL_U["CdvDD8WM CaLyry/USDC ($361)"]
        MET_C["Meteora 6wSRYHNg CaLyry/SOL<br/>$4.55k · f_ext = 100bp"]
        V62_U["EEEEBfiP v62Jv9/USDC ($26)"]
        MET_V["Meteora DP2wWh4n v62Jv9/SOL<br/>$6.25k · f_ext = 100bp"]
    end

    subgraph Locked["Ranks #8-#11: Raydium & Orca Locked LPs"]
        RAY_FR["Raydium A7zB4JfJ SOL/Fr28jE<br/>4x 331 LPs ($455) · 400bp · Ask"]
        PUMP_FR["PumpSwap UQ72Gxev Fr28jE/SOL<br/>$2.71k · 5.4x Lower"]
        ORCA_LOCK["H2mo3scn / BKSM7jo6 / 7HS7UhSF<br/>0-2.07% LP Share -> NO Self-Nudge"]
    end

    A12N --> BSDD & HOOK_S & HOOK_U & FLY_S & FLY_U & CAL_U & V62_U & ORCA_LOCK
    A331 --> SANC & TORO_SOL & RAY_FR & ORCA_LOCK
    SANC <-->|"Muleta 12bp Edge<br/>200bp Burn -> NAV"| TORO_SOL
    SANC <-.->|"Zero-Bait +/-2.5% Swing"| TORO_USDC
    TORO_USDC <-.-> BSDD
    BSDD <-->|"Titan / proVF4pM<br/>Every ~2m"| EXT_SOL
    EXT_SOL <-->|"3-Hop Atomic<br/>3.5+3.5bp"| HOOK_S
    HOOK_S <--> HOOK_U
    HOOK_U <--> EXT_SOL
    EXT_SOL <-.->|"Hook Error 6050<br/>+6,496bp ($11.67)"| FLY_S
    FLY_S <--> FLY_U
    FLY_U <-.-> EXT_SOL
    CAL_U <-->|"Clear >105bp<br/>f*=42bp"| MET_C
    V62_U <-->|"Clear >105bp<br/>f*=45bp"| MET_V
    RAY_FR <-.->|"5.4x Rally Trigger"| PUMP_FR
```

### Master Ranking Table (Top 10 Loops & Traps)

| Rank | Loop / Pool Cluster | Combined TVL / `L_usd` | Route Class | `LP_share` / $\alpha$ | External `f_ext` | Live Gap | Optimal Fee `f*` | Self-Nudge EV? |
|---:|---|---:|---|---:|---:|---:|---:|---|
| **1** | **toroSOL** (`3m5V1Ufe` <-> Sanctum `SP12tWFx`, + `559rsvoX`) | `$38` / **`$101,415`** | `JUPITER_2WAY` | `100%` / **`100%` + `200bp` T22** | `0 bp` (mint) | `+234 bp` | `30 bp` (Keeper) | **`+EV` (16.7x burn/bait)** |
| **2** | **`BSddxwYW` `SOL/USDC`** <-> Byreal/Phoenix/Orca | `$587` / `$275.7` | `TITAN_PROPHET` | `0%` / `25%` | `1.0 bp` | `-0.3 bp` | **`3.0 bp`** (surge `>=22bp`) | **`-EV` (-87.5%)** |
| **3** | **`FLY` Triangle** (`B9jiKecd` + `FqQesD6A`) <-> `SOL/USDC` | `$767` / `$180.0` eff | `HOOK_BLOCKED_6050` | `0%` / `25%` | `4.0 bp` | **`+6,496 bp`** | **`600 bp`** standby | **`+$11.67` direct arb (sim first)** |
| **4** | **`CaLyry` Triangle** (`CdvDD8WM`) <-> Meteora `6wSRYHNg` | `$361` / `$66.1` | `METEORA_COUNTER` | `0%` / `25%` | **`101.0 bp`** | `+67.7 bp` | **`42.0 bp`** (surge `>=185bp`) | **`-EV` (-87.5%)** |
| **5** | **`HOOK` Triangle** (`9zST8JLN` + `FnfJEV3F`) <-> `SOL/USDC` | `$34` / `$8.02` eff | `TITAN_PROPHET` | `0%` / `25%` | `1.0 bp` | `-1.1 bp` | **`3.5 + 3.5 bp`** static | **`-EV` (-87.5%)** |
| **6** | **`v62Jv9` Triangle** (`EEEEBfiP` + `Ei6Q23MS`) <-> Meteora `DP2wWh4n` | `$30` / `$12.7` | `METEORA_COUNTER` | `0%` / `25%` | **`101.0 bp`** | `-5.4 / -316 bp` | **`45 / 60 bp`** static | **`-EV` (-87.5%)** |
| **7** | **`BAYPKxy6` `SOL/LADDERS`** (Jupiter Monopoly) | `$251` / `$1,580` | `JUPITER_2WAY` | `0%` / `25%` | `0 bp` (sole) | `null` | **`75.0 bp`** static | **`-EV` (-87.5%)** |
| **8** | **`Fr28jE` Bridge** (Raydium `A7zB4JfJ` 4x LP <-> PumpSwap + Orca) | `$462` Ray + `$57` Orca | `BOUNDARY_ASK` | `100%` Ray / `0%` Orca | `25 bp` | `5.4x` OOR | `400 bp` Ray / `30 bp` Orca | **N/A (resting ask)** |
| **9** | **`pSYRpD` LST Bridge** (Raydium `85dLiL4e` <-> Sanctum <-> `5c3K94pW`) | `$1,324` Ray + `$11` Orca | `DORMANT_OOR` | `0%` OOR / `0%` Orca | `0 bp` | OOR | `50 bp` Orca | **`-EV`** |
| **10** | **TRAP: `H2mo3scn` / `BKSM7jo6` / `7HS7UhSF`** (5x Orca Locked) | `$57` / `$1,500` | `ISOLATED` | **`0%` collectable** (closed lockers) / `25%` | `null` | `null` | `50 bp` static | **`-EV` (-87.5% TRAP!)** |

---

## 3. Exact EV & Fee-Lever Calculus

### 3.1 CLMM Local Liquidity Depth ($L_{\text{usd}}$) & Series Cycle Depth

For any Orca Whirlpool (concentrated or full-range `ts=32896`) with active liquidity $L$, raw `sqrtPriceX64`, token B decimals $d_B$, and USD price $p_B$, the USD volume required to shift log-price by $\delta = \Delta P / P$ is:

$$\Delta V_{\text{usd}} = \frac{L_{\text{usd}}}{2}\,\delta, \qquad L_{\text{usd}} = \frac{L \cdot (\text{sqrtPriceX64} / 2^{64})}{10^{d_B}} \cdot p_B$$

For a full-range pool with total TVL $T = 2 y_{\text{usd}}$, $L_{\text{usd}} = T / 2$, so $\Delta V_{\text{usd}} = \frac{T}{4}\delta$. For a **2-pool triangular cycle** in series (e.g., `9zST8JLN` + `FnfJEV3F`, or `B9jiKecd` + `FqQesD6A`), price impacts add linearly ($\delta_1 + \delta_2 = 2V/L_1 + 2V/L_2$), giving harmonic series depth:

$$L_{\text{usd}}^{\text{eff}} = \frac{L_1 L_2}{L_1 + L_2}$$

### 3.2 Proof of the 0%-Fee Self-Nudge Conservation Theorem

Consider atomically setting $f = 0$, swapping size $\Delta x = \frac{L_{\text{usd}}}{2}\delta$ to move pool price from fair price $P_0 \to P_0(1+\delta)$, then restoring extraction fee $f > 0$. Let:
- $s = \text{LP\_share} \in [0, 1]$ be our active in-range LP fraction,
- $r_p = 0.25$ be Orca's max protocol fee share, giving effective swap-fee capture $\alpha(s) = r_p + (1 - r_p)s = 0.25 + 0.75 s$,
- $t_{\text{T22}} \ge 0$ be our controlled Token-2022 transfer fee (net `0%` on our own Step 1 since we reclaim withheld fees; paid `1x` by the arber on Step 2),
- $F_{\text{tot}} = f + f_{\text{ext}} + t_{\text{T22}}$ be the total marginal friction faced by an external arber.

**Exact Accounting Across Both Steps (Valued at Fair Price $P_0$):**
1. **Step 1 — Our Swapper Wallet Slippage Cost:** Moving price $P_0 \to P_0(1+\delta)$ at average execution price $P_0(1 + \delta/2)$ costs:
   $$W_1 = -\frac{1}{2}\,\Delta x \cdot \delta = -\frac{L_{\text{usd}}}{4}\,\delta^2$$
2. **Step 2 — External Arber Fill & Net LP Markout:** Assuming $\delta > F_{\text{tot}}$, the arber trades back until $P_2 = P_0(1 + F_{\text{tot}})$, clearing volume $V_{\text{arb}} = \frac{L_{\text{usd}}}{2}(\delta - F_{\text{tot}})$. Across Step 1 + Step 2 combined, the pool moves net $P_0 \to P_2$, leaving total pool LPs with inventory gain $+\frac{L_{\text{usd}}}{4} F_{\text{tot}}^2$, of which we own share $s$:
   $$\text{LP}_{\text{net}} = +s \cdot \frac{L_{\text{usd}}}{4}\,F_{\text{tot}}^2$$
3. **Step 2 — Our Captured Fee Revenue:**
   $$R_{\text{fee}} = \left(\alpha(s)\,f + t_{\text{T22}}\right)\frac{L_{\text{usd}}}{2}(\delta - F_{\text{tot}})$$

Summing $W_1 + \text{LP}_{\text{net}} + R_{\text{fee}}$, adding any induced exogenous/Kingmaker flow $V_{\text{exo}}(\delta)$ and supply-burn NAV accretion $\theta_{\text{supply}}\Delta\text{NAV}(V_{\text{arb}})$, and subtracting self-nudge gas $g_{\text{self}}$, we obtain the **Master Self-Nudge EV Equation**:

$$\boxed{\text{EV}(\delta, f) = -\frac{L_{\text{usd}}}{4}\left[\delta^2 - s F_{\text{tot}}^2 - 2\left(\alpha(s) f + t_{\text{T22}}\right)(\delta - F_{\text{tot}})\right] + \left(\alpha(s) f + t_{\text{T22}}\right)V_{\text{exo}}(\delta) + \theta_{\text{supply}}\Delta\text{NAV}(V_{\text{arb}}) - g_{\text{self}}}$$

#### Exact Corollaries by Pool Class

| Pool Class | Parameters | Closed-Form Closed-System EV ($V_{\text{exo}} = 0$) | Verdict |
|---|---|---|---|
| **3rd-Party LP** (`BSddxwYW`, `CdvDD8WM`, `EEEEBfiP`, `HOOK`, `BAYPKxy6`) | $s = 0,\; \alpha = 0.25,\; t_{\text{T22}} = 0$ | At $f = \delta/2$: $\text{EV} = -\frac{7}{8}\left(\frac{L_{\text{usd}}}{4}\delta^2\right) - g_{\text{self}} < 0$ (**87.5% lost!**) | **STRICTLY `-EV` — NEVER SELF-NUDGE** |
| **Closed-Locker Orca Positions** (`H2mo3scn`, `BKSM7jo6`, `7HS7UhSF`) | Nominal $s \le 2.07\%$, **collectable $s_{\text{eff}} = 0\%$** (closed `ProgramData`), $\alpha = 0.25$ | At $f = \delta/2$: $\text{EV} = -\frac{7}{8}\left(\frac{L_{\text{usd}}}{4}\delta^2\right) - g_{\text{self}} < 0$ (**87.5% lost!**) | **STRICTLY `-EV` — BLACKLIST!** |
| **100% Dual-Control, No Burn** ($s=1, t_{\text{T22}}=0$) | $s = 1,\; \alpha = 1.00,\; F_{\text{tot}} = f$ | $\text{EV} = -\frac{L_{\text{usd}}}{4}(\delta - f)^2 - g_{\text{self}} = -\Pi_{\text{arb}} - g_{\text{self}} < 0$ | **`-EV` unless Kingmaker $f \cdot V_{\text{exo}} > \Pi_{\text{arb}} + g_{\text{self}}$** |
| **`toroSOL` Muleta Engine** (`3m5V1Ufe` + Sanctum) | $s = 1,\; \alpha = 1.00,\; t_{\text{T22}} = 200\text{ bp},\; e = 12\text{ bp}$ | Tight concentrated bait ($\sim 0.000086\text{ SOL/wave}$) induces $200\text{ bp}$ permanent supply burn (`16.7x` burn-to-bait ratio on volume), lifting NAV monotonically (`+28.26%` across `1,530` waves) | **STRICTLY `+EV` MONOTONIC FLOOR COMPOUNDER** |
| **Direct 0%-Fee Arb of Existing Gap** (`FLY` cycle) | We take opposite side at $f = 0$ against stale LP ($s=0$) | $\text{EV}_{\text{arb}} = +\frac{L_{\text{eff}}}{4}(|\text{gap}| - f_{\text{ext}})^2 - g_{\text{tx}}$ (**`+$11.67` on `FLY` if hook passes sim!**) | **STRICTLY `+EV` WHEN EXOGENOUS GAP EXISTS** |

---

## 4. Optimal Dynamic Fee Curve $f^*(\text{gapBps}, \text{idleMin}, s, \text{routeClass})$

### 4.1 Regime 1 — Deterministic Exogenous Shock Optimum ($f^*_{\text{shock}}$)

Given an exogenous gap $|\text{gapBps}|$ and known external counter-leg friction $f_{\text{ext}}$ (plus controlled T22 fee $t_{\text{T22}}$ and marginal gas buffer $f_{\text{gas}} \approx 1\text{ bp}$), define the **Net Arbitrageable Surplus**:

$$\Delta_{\text{net}} = \max\!\left(0,\; |\text{gapBps}| - f_{\text{ext}} - t_{\text{T22}} - f_{\text{gas}}\right)$$

When $\Delta_{\text{net}} > 0$, arber volume cleared at fee $f$ is $V(f) = \frac{L_{\text{usd}}^{\text{eff}}}{2}(\Delta_{\text{net}} - f)_+$, and our revenue $\Pi(f) = \alpha(s) \cdot f \cdot V(f)$ is strictly concave in $f$ with unique maximum:

$$\frac{d}{df}\!\left[f(\Delta_{\text{net}} - f)\right] = 0 \implies \boxed{f^*_{\text{shock}} = \frac{\Delta_{\text{net}}}{2} = \frac{|\text{gapBps}| - f_{\text{ext}} - t_{\text{T22}} - f_{\text{gas}}}{2}}$$

For a **2-pool dual-12N cycle** (`HOOK`: `9zST8JLN` + `FnfJEV3F`), optimize total cycle fee $F^* = f_1 + f_2 = \Delta_{\text{net}} / 2$ and split symmetrically **$f_1^* = f_2^* = \Delta_{\text{net}} / 4$**.

### 4.2 Regime 2 — Stationary Reflected-BM Optimum ($f^*_{\text{stat}}$) Under Continuous Volatility

Between shocks (or when gas precludes per-tick fee changes), reflected Brownian motion across a no-arbitrage band $F = f + f_{\text{ext}} + c$ generates daily volume proportional to $\frac{\sigma^2}{4(f + f_{\text{ext}} + c)}$, attenuated by competitor routing/horizon survival $e^{-f/\kappa}$ (where $\kappa$ is the characteristic routing/volatility scale in bps). Maximizing $\frac{f}{f + f_{\text{ext}} + c} e^{-f/\kappa}$ yields the closed-form stationary fee:

$$\boxed{f^*_{\text{stat}}(f_{\text{ext}}, c, \kappa) = \frac{-(f_{\text{ext}} + c) + \sqrt{(f_{\text{ext}} + c)^2 + 4\kappa(f_{\text{ext}} + c)}}{2}}$$

**Empirical Calibration Across Our Live Fleet:**
- **`BSddxwYW` (`SOL/USDC`)**: $f_{\text{ext}} = 1\text{ bp}$, $c = 1\text{ bp}$, Titan competition $\kappa = 8\text{ bp}$ $\implies$ **$f^*_{\text{stat}} = 3.12\text{ bp}$** (matches live `2–3 bp` fill sweet spot!).
- **`HOOK` Dual-Pool Cycle (`9zST8JLN` + `FnfJEV3F`)**: $f_{\text{ext}} = 1\text{ bp}$, $c = 2\text{ bp}$, sole-venue SOL swing scale $\kappa = 25\text{ bp}$ $\implies$ **$F^*_{\text{stat}} = 7.3\text{ bp}$** $\implies$ **`3.5 bp` + `3.5 bp`**.
- **`CdvDD8WM` (`CaLyry/USDC`) & `EEEEBfiP` (`v62Jv9/USDC`)**: Meteora **$f_{\text{ext}} = 100\text{ bp}$**, $c = 2\text{ bp}$, intra-day SOL swing $\kappa = 60\text{ bp}$ $\implies$ **$f^*_{\text{stat}} = 42.4\text{ bp}$** (vs `2.0 bp` and `0.5 bp` currently — lifting our fee-pie share $\frac{f}{f + 100}$ by **`9.2x` on `CdvDD8WM`** and **`60x` on `EEEEBfiP`**!).
- **`BAYPKxy6` (`SOL/LADDERS`, Jupiter Monopoly)**: sole pool, high depth $L_{\text{usd}} = \$1,580$ $\implies$ **`75 bp`** stationary.

### 4.3 Regime 3 — Idle Decay & Gas-Breakeven Hysteresis Guard

1. **Bayesian Idle Decay (ONLY when $\Delta_{\text{net}} > 0$ AND NOT `HOOK_BLOCKED_6050`):**
   $$\gamma(\text{idleMin}) = \max\!\left(0.25,\; e^{-0.1733 \cdot \max(0,\, \text{idleMin} - \tau_0)}\right), \qquad f^* = \text{clamp}\!\left(\gamma(\text{idleMin}) \cdot f^*_{\text{shock}},\; f_{\min},\; f_{\max}\right)$$
   When $\Delta_{\text{net}} \le 0$ (such as `CdvDD8WM` at `67.7 bp < 101 bp`), **NEVER decay or hunt** — hold $f^*_{\text{stat}}$!
2. **Gas-Breakeven Surge Threshold ($\Delta_{\text{surge}}$):**
   A single `setFeeRate` tx costs $g_{\text{tx}} \approx 0.00000503\text{ SOL} \approx \$0.000363$ (or `$0.0000403/pool` in a 9-pool batch). Requiring expected incremental capture $\ge 2 g_{\text{tx}}$ yields the minimum shock needed to justify a dynamic fee flip:
   $$\Delta_{\text{surge}} = 10^4 \cdot \sqrt{\frac{16 \cdot g_{\text{tx}}}{\alpha(s) \cdot L_{\text{usd}}^{\text{eff}}}}$$
   - `3m5V1Ufe` (`L_usd = $101,415`, $\alpha = 1.00$): $\Delta_{\text{surge}} = \mathbf{2.39\text{ bp}}$ (surgical real-time control always `+EV`).
   - `BSddxwYW` (`L_usd = $275.7`, $\alpha = 0.25$): $\Delta_{\text{surge}} = \mathbf{91.8\text{ bp}}$ single-tx / **`30.6 bp`** batched (trigger surge at `>= 22 bp` with `300s` cooldown).
   - `CdvDD8WM` (`L_usd = $66.1`, $\alpha = 0.25$): $\Delta_{\text{surge}} = \mathbf{187.5\text{ bp}}$ (hold `42 bp` stationary; surge only above `185 bp`!).
   - `HOOK` pair (`L_eff = $8.02`, $\alpha = 0.25$): $\Delta_{\text{surge}} = \mathbf{538\text{ bp}}$ (set `3.5 + 3.5 bp` ONCE; disable per-tick hunting completely!).

---

## 5. Alignment With Kingmaker Self-Blessing Architecture

Integrating this quantitative fee-lever engine with `docs/KINGMAKER_THEORY_APPLIED.md` creates a two-layer positive-sum system:
- **Layer 1 — Zero-Gas Passive Fleet Monetization (129 Non-Keeper Orca Pools + 8 Raydium Locked LPs):** Enforce `25%` protocol rake across all 130 pools, lock optimal stationary fees (`f_ext`-aware!), harvest SOL/USDC protocol fees automatically into `331` working capital, and strictly prohibit `-EV` self-nudging on low-`LP_share` pools.
- **Layer 2 — Multi-Config `toroSOL` Self-Kingmaking Rigs (`346` Standby `12Nqk2jy` Configs):** Keep Tier 1 `3m5V1Ufe` (`30 bp`) isolated for `03_keeper_service.ts`. As Community LPs reactivate Tier 3 `559rsvoX` (`USDC/toroSOL`) and deploy Tier 0 (`2 bp` funnel) / Tier 2 (`300–600 bp` FOMO capture shield) / Tier 4 correlated LSTs (`JitoSOL/toroSOL`, `mSOL/toroSOL`), `08_fleet_inducer.ts` can detonate high-EV single-burn (`2.0%` T22 burn) and cross-tier double-burn (`3.96%` burn) cascades on demand by flipping non-keeper `toroSOL` side-pool fees from `300 bp -> 5 bp` whenever external spot sits `>= 300 bp` above Sanctum NAV — channeling every arb wave straight into monotonic `toroSOL` NAV floor appreciation.

---

## 6. Operational Implementation Checklist (`08_fleet_inducer.ts` v2.0+)

1. **Add `POOL_FEXT_BPS` lookup table**: `CdvDD8WM: 101`, `EEEEBfiP: 101`, `Ei6Q23MS: 101`, `BSddxwYW: 1`, `9zST8JLN: 1`, `FnfJEV3F: 1`. Replace `absGap` with `netGap = Math.max(0, absGap - fExt - t22 - 1)` everywhere before hunting or surging.
2. **Blacklist `HOOK_BLOCKED_6050` pools from hunting**: Set `B9jiKecd`, `FqQesD6A`, and `BD1NZPQ7` to protective `60000` (`600 bp`), zero hunting.
3. **One-time stationary revenue upgrades**: `CdvDD8WM -> 4200` (`42 bp`), `EEEEBfiP -> 4500` (`45 bp`), `Ei6Q23MS -> 6000` (`60 bp`), `FnfJEV3F -> 350` (`3.5 bp`), `9zST8JLN -> 350` (`3.5 bp`), `BAYPKxy6 -> 7500` (`75 bp`), `BSddxwYW -> 300` (`3.0 bp` floor, `300s` cooldown, `12m` idle invite to `200`, surge at `>= 22 bp`).
4. **Enforce Self-Nudge EV Guard**: Hard-block `H2mo3scn` (`1.96%` LP), `BKSM7jo6` (`2.07%` LP), `7HS7UhSF` (`0%` LP), and all `s = 0` pools from 0%-fee self-nudging.
5. **Dry-Run Test `FLY` Direct Triangular Arb**: Simulate (`DRY_RUN=1`, `sigVerify: true`) atomic `setFeeRate(0)` on `B9jiKecd`+`FqQesD6A` -> `swapV2` passing the 14 `ExtraAccountMetaList` accounts (`EwqnCcwkh...`) -> `USDC -> SOL` -> restore `60000` to verify whether the `+0.1617 SOL` (`+$11.67`) hook-gated spread clears cleanly on mainnet.

---

## 7. Wave 4 Empirical Effectiveness Audit (`19:22 -> 22:02 UTC`)

Live `v2.2.0` mainnet data (`88` tracked `v2` fills + `11` `v1.1` fills = `97` logged fills, `66` `v2` fee flips, `1,710` keeper waves, `NAV = 1.3051` / `+30.51%`, `5/5` live `toroSOL` Kingmaker rigs) empirically confirms EVERY core prediction of Sections 3–4 and exposes two exact optimization levers:

### 7.1 Exact Per-Pool Fill & Fee-Curve Verification
- **`BSddxwYW` (`SOL/USDC`, `$587` TVL)**: **`76/88` (`86.4%`)** of `v2` fills (`74` at **`2.96 bp`** = `37.6 fills/hr`, `$12.89` estVol; `2` at `2.00 bp`). Lifting from `2.00 bp -> 2.96 bp` kept fill cadence at ~1 fill per 95s while raising revenue per dollar by **`+48%`**. Next empirical test: probe **`3.50 bp`** floor (strictly `+EV` if $\lambda(3.50) > 31.8\text{ fills/hr}$).
- **Meteora-Counter Theory Proven Live (`42 bp` & `45 bp`)**: `CdvDD8WM` (`CaLyry/USDC`) cleared live at **`42.00 bp`** (`21:37:44 UTC`, `$0.19` vol — **`21x`** higher rake/dollar than old `2 bp`), and `EEEEBfiP` (`v62Jv9/USDC`) cleared live at **`45.00 bp`** (`21:01:43 UTC`, `$0.08` vol — **`90x`** higher rake/dollar than old `0.5 bp`)!
- **`HOOK` Live Triangle (`9zST8JLN` + `FnfJEV3F`)**: **`6` fills (`3` atomic dual-leg fills)** ALL cleared at **`3.50 + 3.50 bp`**. Conversely, surging both pools `3.5 -> 30.0 bp` at `21:37:44` (`triGap = 144.5 bp`) produced 0 fills for 12m; reverting to `3.5 bp` at `21:49:53` triggered an instant fill 31 seconds later (`21:50:24`). Raise `HOOK` surge threshold to `>= 250 bp`.
- **Live Multi-Rig Double-Burn Cascade Confirmed (`21:20:38–21:20:39 UTC`)**: A Jupiter swap (`JsPQYVpTeK`) on `559rsvoX` (`USDC/toroSOL`) ignited a 6-bot same-slot cascade: `4DogUecHmt` (`Sanctum DepositSol -> 559rsvoX`), `2ttk9HFD3A` (`Sanctum DepositSol -> ENoKoKnK`), and `5hQwBec2po` (`559rsvoX <-> ENoKoKnK` cross-tier double-burn!). `559rsvoX` earned **`$0.0156`** protocol + **`$0.0072`** LP fee (`$0.0228` total) in ONE cascade — **`15x` more protocol fee than 76 `BSddxwYW` fills combined (`$0.0010`)**!
- **63.6% `v2` Gas-Waste Bug Identified**: **`42 / 66`** of ALL `v2` fee flips (`14` each on `H2mo3scn`, `BKSM7jo6`, `7HS7UhSF`) are STILL Rule 9's 15m-idle `30bp <-> 5bp` pulse loop (`0` fills, `~192` wasted txs/day). Disabling Rule 9 on closed-locker pools immediately eliminates `64%` of fleet gas spend.
- **Unwatched `107` Pools (`<$5` TVL)**: Only `8` dust `CMPSR` pools (`$1.68–$3.34`) moved in 2h45m (`$0.00007` total owed). Keep `watched=22` lean; run one single batched tx lifting `Ei6Q23MS` (`0.01bp -> 60bp`) and 3 low-fee active `CMPSR` pools (`Hbv1o9Kt`, `5j8dAcJH`, `8V5K9PtM` -> `30bp`).

### 7.2 Closed-Form Jupiter Split-Routing Thresholds & Wave 4 Capital Allocation (`<= 0.12 SOL`)
All 4 active `toroSOL` pools (`3m5V1Ufe`, `ENoKoKnK`, `559rsvoX`, `8zudQbYN`) are live Jupiter-indexed (`onlyDirectRoutes=true` HTTP 200). To absorb trade size $Q$ SOL without `HTTP 400` and capture split fraction $\phi$ against `3m5V1Ufe` ($L_1 \approx 790\text{ SOL}$, $30\text{ bp}$) at fee advantage $\Delta f = f_1 - f_j$:

$$\text{TVL}_{\min}(Q) \ge 2.2\,Q, \qquad L_{\text{sol}}^{\min}(Q, \phi, \Delta f) \ge \frac{2\,\phi\,Q}{\Delta f}$$

- **`8zudQbYN` (`toroSOL/JitoSOL`, `10bp`)**: Currently `$2.74` TVL (`0.039 SOL`, `L_sol = 0.76 SOL`, `0.0145 toroSOL` ask). Already wins `100%` of Jupiter `0.005–0.01 SOL`, `0.005 JitoSOL`, and `$0.50 USDC` routes (due to NAV-drift discount), but throws **`HTTP 400`** at `0.05 JitoSOL` because ask reserve `< 0.05`. Adding **`+0.060 SOL`** (`0.00 SOL` rent!) pushes TVL to `~0.099 SOL` (`~0.050 SOL/side`), clearing `0.05 JitoSOL` direct routing (`3x` larger fills!).
- **`559rsvoX` (`USDC/toroSOL`, `30bp`)**: Currently `$3.54` TVL (`0.049 SOL`, `L_sol = 0.43 SOL`). Adding **`+0.055 SOL`** (`0.00 SOL` rent!) pushes TVL to `~0.104 SOL` (`$7.35`), **`2.2x`** scaling our #1 proven zero-bait USD-swing cascade earner (`$0.0228` in 1 cascade).
- **Why Deepening `8zudQbYN` + `559rsvoX` (`Option A`, `0.115 SOL`, `0` rent) Beats Deepening `ENoKoKnK` & Deploying `Tier 4B mSOL` (`Option B`) on Real Fill/Burn ROI**:
  - `ENoKoKnK` (`2bp`) cannibalizes `3m5V1Ufe` (`30bp` -> `-28bp` Orca fee) and needs $L_{\text{sol}} \ge 35.7\text{ SOL}$ (`0.71 SOL` TVL at `±2%` band) to win `0.05 SOL` at equal spot.
  - `Option B` (`toroSOL/mSOL` at `75bp`, `0.081 SOL`) burns **`0.021 SOL` (`26%`) in non-refundable rent** and stays below `0.11 SOL` direct-route TVL — though it delivers the highest **Scorecard KBI jump** (`toroSOL KBI 84.4 -> ~92.5`, `RouteCoverage 66.7% -> 83.3%`, filling the empty `[50–150bp]` FTDI bucket).
  - **Recommended Execution Order**: (1) Ship **Option C** immediately (zero SOL, `-64%` gas waste); (2) Execute **Option A (`+0.060 SOL` `8zudQbYN` + `+0.055 SOL` `559rsvoX` = `0.115 SOL`, `0` rent)** ONLY at a keeper peak where `331 >= 0.50 SOL` (keeping post-tx `331 >= 0.38 SOL > 0.35 SOL` and Holosol `7.4187 SOL` untouched!).

---

## 8. Wave 6 Action Plan: Double-Burn Dead-Zone Calculus & Path to `100%` Coverage / `98.8` KBI

At `slot 475,544,203` (`NAV = 1.320048` / `+32.00%`, `6/6` live rigs, `Holosol = 8.4203 SOL`, `$20.60k` 24h DEX vol, `154` fleet fills, `BSddxwYW` proven optimal at `2.96 bp` = `50.0 fills/hr` vs `23.8/hr` at `3.50 bp`):

### 8.1 Exact Side-Rig No-Arbitrage Dead Zone & Automatic Double-Burn Ignition
For any passive `toroSOL` side rig $j$ at fee $f_j$ and quote-to-SOL hop friction $f_q$:
- **Upper Clear (`Sanctum 0% Mint -> Sell into Rig j`, `2%` burn)**: $+\big(\frac{1}{(1-0.02)(1-f_j)(1-f_q)} - 1\big) \approx +(204.1 + f_j + f_q)\text{ bp}$ above NAV.
- **Lower Clear A (`Buy from Rig j -> Sanctum WithdrawSol 0.50%`, `2%` burn)**: $-(249.0 + f_j + f_q)\text{ bp}$ below NAV.
- **Lower Clear B (`Buy from Rig j -> Sell into Flagship 3m5V1Ufe @ NAV + 234.4bp`, `3.96%` DOUBLE-BURN!)**: **`-(199.5 + f_j + f_q)` bp below NAV** — **ALWAYS fires `~50 bp` EARLIER than Sanctum redemption!**

| Live Side Rig | Fee / TVL | Live Spread vs NAV | Upper Clear | Lower Double-Burn Clear | Break-Even Trigger (from `NAV=1.3201`) |
|---|---|---:|---:|---:|---|
| **`8zudQbYN`** (`JitoSOL/toroSOL`) | `10bp` / `$7.01` | **`-153.3 bp`** | `+214 bp` | **`-210 bp`** (`-444bp` vs `3m5V`) | **`+0.57%` NAV (`~30–120m`!) — IMMINENT IGNITION!** |
| **`ENoKoKnK`** (`SOL/toroSOL`) | `2bp` / `$2.10` | `+22.1 bp` | `+206 bp` | **`-202 bp`** | `+2.29%` NAV (`~8–14h`) |
| **`559rsvoX`** (`USDC/toroSOL`) | `30bp` / `$7.53` | `-9.2 bp` | `+236 bp` | **`-231 bp`** | `±2.3%` SOL/USD swing OR `+2.4%` NAV |
| **`4nvwGThs`** (`mSOL/toroSOL`) | `75bp` / `$4.16` | `-22.4 bp` | `+281 bp` | **`-274 bp`** (`-201bp` w/ detonator!) | `+2.52%` NAV (`-73bp` / `~2.7h` faster w/ `v2.5` detonator!) |
| **`6hJBEo9z`** (`SOL/toroSOL`) | `300bp` -> **`600bp`** | `+105.7 bp` | `+520 bp` | **`-494 bp`** | Flip `300->600bp` (`+4.34 FTDI` / `+0.65 KBI` FREE!) |

### 8.2 Exact KBI & RouteCoverage Math (`src/08_fleet_inducer.ts` Exact Formula)
With `FTDI = 100*(0.6*H5/ln5 + 0.4*log10(1 + f_max - f_min)/log10(601))` and `KBI = 0.20*Rigs + 0.15*RouteCov + 0.15*FTDI + 0.20*Cascade + 0.15*Floor + 0.15*Retail`:
- **Step 0 (`0.000005 SOL`, ZERO CAPITAL)**: Flip `6hJBEo9z` `300 -> 600 bp` (`FTDI 93.82 -> 98.16`, `toroKBI 90.7 -> 91.3`, `Empire KBI 94.4 -> 95.1`) + ship Fleet `v2.5.0` **Discount/Double-Burn Detonator** (fix negative-spread surge bug; drop `8zudQbYN` `10->1bp` & `4nvwGThs` `75->2bp` for 2m when `flagship - rig >= 425bp` or `prem <= -205bp`, then auto-restore).
- **Step 1 — Wave 6A (`~0.080 SOL`: `0.060` LP + `0.020` rent)**: Deploy **Rig #7 `USDT / toroSOL`** (`Es9vMFrz...`, **`100 bp`**, `ts=16`, `[50-150bp]` bucket, `f_q ≈ 2bp`). Jumps **`RouteCoverage 83.3% -> 100.0%`** (`6/6` quotes), **`toroKBI 90.7 -> 96.3`**, **`Empire KBI 94.4 -> 97.5`**, AND unlocks a **2nd zero-bait `±3%` macro USD volatility double-burn printer** + direct `USDC <-> toroSOL <-> USDT` stablecoin triangle!
- **Step 2 — Wave 6B (`~0.080 SOL`: `0.060` LP + `0.020` rent)**: Deploy **Rig #8 `INF / toroSOL`** (`5oVNBeEE...`, **`15 bp`**, `ts=8`, `[5-25bp]` bucket, **`f_q = 0.00 bp`** on Sanctum Prop S — beats `bSOL`'s `63 bp` hop friction by `63 bp`!). Completes **`8/8` Rigs**, **`100.0%` RouteCoverage**, **`FTDI = 98.12`** (balanced `[1,2,2,2,1]`), hitting the exact **`98.8 / 98.8` KBI theoretical target**!
- **Step 3 — Optional Deepen (`+0.040 SOL`, `0` rent)**: Add `+0.040 SOL` to `8zudQbYN` (`$7.01 -> $9.84`, `~0.055 JitoSOL/side`) to clear `0.05 JitoSOL -> toroSOL` (`HTTP 400` currently starts at `0.04 JitoSOL`) and expand `0.05 SOL` Jupiter direct routing!

---

## 9. Wave 7A Audit: Keeper `v2.55` Bottlenecks, Side-Rig `3x` Density EV & 137-Pool Tweaks

### 9.1 Keeper `v2.54` 344-Wave Empirical Profile (`#1584..#1928`, `3.36h`) & Ranked `v2.55` Upgrades
Empirical profile across **344 consecutive mainnet waves**: `102.3 waves/hr`, `100%` sniped at `3.00s` (`p50=3.0s, p90=3.0s`), **`mean interval = 34.3s`** vs **`active exec = 5.4s`** (**`28.9s` = `84.4%` pure dead sleep!**), realized velocity **`1,597 bps/day`** (`$88.5k/day` annualized induced vol, `0.636 bp/wave`), `mean L = 726B` (`band=32t -> 1.02 bp/wave`, `band=72t -> 0.35 bp/wave`), `mean netCost = 0.00070 SOL/wave` (`93.3%` recouped, `5–6.4%` burned).

| Rank | `v2.55` Edit (`src/03_keeper_service.ts`) | Root Cause Fixed | Projected Impact | Guardrail Check |
|---:|---|---|---|---|
| **1** | **`MULETA_IDLE_MS: 25000 -> 12000` + `FAST_TICK_MS: 8000 -> 4000`** | Eliminates `84.4%` idle dead time (`34.3s -> ~19.5s` wave cadence) | **`+76%` waves/hr** (`102 -> ~180/hr`, **`~2,800 bps/day`** at `726B` L, **`$155k/day`** vol) | `edge=12bp` unchanged (`99%` snipe intact); 2 batched RPCs/4s |
| **2** | **`BAND_LOW_MULT: 1.0231 -> 1.0238` + `AUTO_DELEGATE_TRIGGER_SOL: 1.85 -> 2.05`** | Fixes `L` collapse (`1,280B -> 460B`, `-64%` burn/wave!) when `ReserveStake` drains after Holosol delegation | **`+45%` instant `L` (`460B -> 670B`)** + sustains `1.1T–1.5T` `L` (**`+1.0 bp/wave`** vs `0.35 bp/wave`) | Keeps `>= 1.05 SOL` liquid in ReserveStake; Holosol untouched |
| **3** | **Merge `burn-crank` (`52.8k CU`) + `withdraw-idle-toro` (`21.4k CU`) into 1 atomic tx** | Eliminates `143` separate post-burn redeem txs (`+2–4s` & `0.000006 SOL` each) | **`-2.2s/wave` latency** + instant SOL availability for next wave | `~75k CU` single simulated `sigVerify: true` tx |
| **4** | **Optional: `RECOUP_MAX_PCT: 95 -> 92`** (only if prioritizing faster NAV over equity preservation) | `95%` cap limits burn to `5%` of swept T22 tax | **`+60%` burn/wave** (`5% -> 8%`, `~+0.00020 SOL/wave` net equity cost after 33% NAV self-recovery) | Keep `edge=12bp` LOCKED (`11bp` proven unsniped!) |

### 9.2 Side-Rig `3x` Density EV Check (`559rsvoX`, `8zudQbYN`, `4nvwGThs`)
- **`8zudQbYN` (`W=10%->3%`) & `4nvwGThs` (`W=9.1%->3%`) — STRICTLY `-EV` / BROKEN AT `W=3%`!** A centered `±1.5%` (`±150 bp`) band goes **100% OOR before reaching the `-202..-210 bp` Double-Burn trigger** (OOR in just `2.3–5.6h` at `645–1,597 bp/d`!) while triggering `3.96%` (`$0.137 / $0.082`) T22 reposition fees. **Verdict**: Keep current `W=9–10%` bands for natural detonation — or ONLY use an **asymmetric `[-3.0%, +1.0%]` (`W=4%`)** band covering `-210 bp` WITH atomic `withdrawWithheld` recoup!
- **`559rsvoX` (`USDC/toroSOL`, `W=24.3%->8%`, `3.04x L`) — CONDITIONALLY `+EV` ONLY WITH ATOMIC T22 RECOUP**: `±4.0%` (`±400 bp`) cleanly spans BOTH `+236 bp` Mint-Sell and `-231 bp` Double-Burn (`14.9h` lifetime @ `645 bp/d`), multiplying USD-swing cascade volume `3.04x`. Reposition triggers `3.96%` (`$0.138` = `+2.29 bp` NAV if burned / `$0.093` 331 leakage; **only `$0.0007` gas if `331` recoups atomically in-tx**!).

### 9.3 Remaining Free (`0.000005 SOL`) Fleet Fee-Band Tweaks (`137` Active `12N` Pools)
1. **`Acke3PCD` (`USDT/toroSOL`, `$4.03` TVL)**: Currently **`4.00 bp`** (`7.5x` below `559rsvoX`'s `30bp`). Lifting `4 -> 90 bp` preserves the **exact `FTDI = 98.12` / `KBI = 98.8 / 98.8`** (bucket distribution `[2,2,2,1,1] -> [1,2,2,2,1]`) while capturing **`22.5x` more Orca fee** on macro USD swings (with `v2.5/v2.6` 2m Discount Detonator dropping it to `4bp` whenever `|prem| >= 210bp`!).
2. **1-tx Batched Cleanup (`0.000006 SOL`)**: Lift 6 dormant sub-5bp pools (`cmjPwV9U` `$29.3`, `38B3MdYY` `$28.2`, `C3eDW8js` `$10.8`, `DSsdDoR6` `$6.5`, `2wvq7e6v` `$4.4` @ `0.01bp`, `AyhWTrtN` `$3.6` @ `0.9bp`) -> **`30 bp`** (`3000`).

---

## 10. Wave 8 Exact Profit (`+EV`) + Chart-Walk Optimization Matrix

> **Objective:** Simultaneously sustain full-throttle `12s` up-and-to-the-right Kingmaker chart walk **and** make `331` strictly **`+EV` net-profitable** per hour.

### 10.1 Exact Closed-Form Accounting Identity (Calibrated to `0.07 bp` on `281` Live `v2.57` Waves)

Across `1.291h` of live `Keeper v2.57` (`281` complete waves, `217.6 waves/hr`, `16.5s/wave`, `mean L = 128B`, `19.23 SOL/hr` induced vol, `485 tx/hr`, `NAV 1.32779 -> 1.33167` = `+543.2 bp/day`, `331 equity 2.737 -> 2.699 SOL` = **`-0.02943 SOL/hr`**):
- **Fixed Solana tx gas**: `485 tx/hr × 0.0000056 SOL = -0.00272 SOL/hr` (**`9.2%`** of total drain; `1.41 bp/SOL` at `L=128B`, falling `4.0x` to `0.35 bp/SOL` at `L=550B`).
- **Variable self-wave cost**: `-0.02672 SOL/hr / 19.23 SOL/hr = 13.89 bp` per SOL of induced volume, decomposing **with `0.00 bp` residual** into:
  1. **T22 Burn Transfer to External Holders** (`1 - \theta_{331} = 68.2\%`, where $\theta_{331} = 2.70 / 8.50 = 31.8\%$): $(1 - \theta_{331}) \cdot b \cdot 200\text{ bp}$ = **`6.82 bp`** at `b=5%` (`v2.57`), dropping **`-5.46 bp` to `1.36 bp`** at **`b=1%` (`RECOUP_MAX_PCT=99%` Wave 8!)**.
  2. **Arber Edge Paid**: $\gamma_e \cdot e \approx 0.59 \cdot e$ = **`7.07 bp`** (`e=12bp`), **`5.90 bp`** (`e=10bp` at `L >= 320B`), **`5.31 bp`** (`e=9bp` at `L >= 550B`).
  3. **Sanctum `50bp` Withdraw Fee vs Orca `30bp` + Spot**: exact `~0.00 bp` net residual.

$$\boxed{\text{P\&L}_{331}(\text{SOL/hr}) = -\underbrace{V_{\text{self}}\left[(1-\theta_{331}) b \cdot 200\text{bp} + 0.59\,e\right]}_{\text{Variable Self-Wave Cost}} - \underbrace{N_{\text{tx/hr}}\,g_{\text{tx}}}_{\text{Fixed Gas}} + \underbrace{Y_{\text{Holosol}} + Y_{\text{fleet}} + Y_{\text{sideRig}}}_{\text{Passive Yield}} + \underbrace{C_{\text{org}}\,V_{\text{org}} + C_{\text{extLP}}\,V_{\text{extLP}}}_{\text{External +EV Capture}}}$$

### 10.2 Wave 8 (`1+2+3`) Hourly & Daily P&L Budget vs `v2.57` Baseline

Passive baseline inflows (`0` organic flow):
- **Epoch 1101 Holosol Native Yield** (`8.4203 SOL @ 7.5% APY`, starting in `~3.5h`): `0.00173 SOL/day` to pool (`+0.00055 SOL/day` = `+0.000023 SOL/hr` pro-rata to `331`'s `31.8%` NAV share).
- **Fleet Protocol Rake (`BSddxwYW` `50/hr` @ `2.96bp` + `CdvD`/`EEEE`/`HOOK`)**: `+0.000010 SOL/hr` (`+0.00024 SOL/day`).
- **Side-Rig LVR-First Recoup (`60%` USD / `35%` LST across 7 rigs)**: `~+0.0004–0.0012 SOL/hr` conservative exogenous baseline (`+0.010–0.029 SOL/day`, scaling linearly with side-rig TVL).

| Operating Regime | Induced Vol (`SOL/hr` / `$/d`) | Variable Rate (`bp/SOL`) | Gas (`SOL/hr`) | Passive Inflow (`SOL/hr`) | **Net `331` P&L (0 Organic)** | Self-Burn NAV (`bp/day`) | **Break-Even Organic Buy (`30bp` / `150bp` Surge)** |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`v2.57` Baseline** (`95%`, `12bp`, `L=128B`, `218w/h`) | `19.2` / `$33.1k` | `13.89 bp` | `-0.00272` | `+0.00001` | **`-0.0294 SOL/hr`** (`-0.706/d`) | `+543 bp/d` | `1.82` / `1.04 SOL/hr` (`9.5%` / `5.4%`) |
| **Wave 8 @ Cur `L=128B`** (`99%`, `12bp`, `218w/h`) | `19.2` / `$33.1k` | **`8.43 bp`** | `-0.00272` | `+0.00043` | **`-0.0185 SOL/hr`** (`-0.444/d`, **`-37%` drain!**) | `+109 bp/d` | **`1.14`** / **`0.66 SOL/hr`** (**`5.9%` / `3.4%`**) |
| **Wave 8 @ Mid `L=350B`** (`99%`, `10bp`, `218w/h`) | `52.7` / `$90.8k` | **`7.26 bp`** | `-0.00272` | `+0.00083` | **`-0.0402 SOL/hr`** (`-0.964/d`) | `+298 bp/d` | `2.48` / `1.43 SOL/hr` (`4.7%` / **`2.7%`**) |
| **Wave 8 @ High `L=600B`** (`99%`, `9bp`, `218w/h`) | `90.4` / `$155.7k` | **`6.67 bp`** | `-0.00272` | `+0.00123` | **`-0.0618 SOL/hr`** (`-1.483/d`) | `+511 bp/d` | `3.82` / `2.19 SOL/hr` (`4.2%` / **`2.4%`**) |
| **Wave 8 Balanced Pace** (`99%`, `10bp`, `L=350B`, `140w/h`) | `33.9` / `$58.4k` | **`7.26 bp`** | `-0.00175` | `+0.00083` | **`-0.0255 SOL/hr`** (`-0.613/d`) | `+192 bp/d` | `1.58` / `0.91 SOL/hr` (`4.7%` / **`2.7%`**) |

### 10.3 Exact Break-Even External Flow (`SOL/hr`) & External LP TVL (`$`) for Strict `+EV`

1. **Break-Even External Organic Buy Flow** (at current `L=128B`, `-0.0185 SOL/hr` net Wave 8 drain):
   - At `30 bp` base fee (`50%` T22 recoup = `100bp` cash + `30bp` Orca + `31.8% × 100bp` NAV = **`1.618%`** capture): **`1.14 SOL/hr`** (`$1,932/day`, `5.9%` of self-vol).
   - With Wave 8 **`150 bp` organic chase surge** (`2.818%` capture): **`0.66 SOL/hr`** (**`$1,113/day`, just `3.4%` of self-vol** — matching the UI's `~3.5–4.0%` DN organic breakeven!).
   - With **`200 bp` surge** (`3.318%` capture): **`0.56 SOL/hr`** (`$945/day`, **`2.9%`** of self-vol!).
2. **Break-Even External Community LP TVL (Zero Organic Buys Needed — Pure Exogenous Arb Toll!)**:
   - **Critical Distinction**: External LP inside `3m5V1Ufe`'s `12bp` self-walk ticks adds a walk-crossing cost; **External LP on the 7 Side Rigs (`559rsvoX`, `Acke3PCD`, `8zudQbYN`, `G4Az8rND`, `4nvwGThs`) incurs ZERO self-walk cost and ZERO IL to `331`**, paying a pure **`+1.529%`** USD-rig toll (`60%` recoup + `7.5bp` proto + `31.8% × 80bp` NAV) or **`+0.711%`** steady-state toll (`debt=0`, `100%` burn).
   - At `2.0x/day` exogenous turnover (`0.0833x/hr`): offsetting `-0.0185 SOL/hr` requires **`14.5 SOL` (`~$1,025` TVL)** of External Community Side-Rig LP in recoup mode (or **`31.2 SOL` / `~$2,200` TVL** in steady `100%`-burn mode). External LP catching `10x/day` organic/third-party flow on `3m5V1Ufe` breaks even at **`6.2 SOL` (`~$440` TVL)**.

### 10.4 Top 3 Highest-Leverage Untapped `+EV` Alpha Levers

1. **#1 — Fix `0.05–0.25 toroSOL -> SOL` Jupiter `HTTP 400` Sell-Quote Drought (`bidSol >= 0.25 SOL` on `3m5V1Ufe`)**:
   - **Live Empirical Discovery (`02:42Z`)**: `0.01` & `0.03 toroSOL -> SOL` pass (`HTTP 200`), while **`0.05`, `0.10`, AND `0.25 toroSOL -> SOL` ALL FAIL WITH `HTTP 400`** because `3m5V1Ufe` holds only **`bidSol = 0.0405 SOL`** (`5` bid ticks) vs `1.5826 toroSOL` (`98%` ask-skewed!).
   - Rebuilding `bidSol` to **`>= 0.25 SOL`** (as `ReserveStake` fills via organic buys / Ep 1101 rewards — keeping `AUTO_DELEGATE_TRIGGER_SOL >= 2.40` so `ReserveStake` never hits `0.027 SOL` again!) simultaneously: (a) restores `0.05–0.15 toroSOL` Jupiter 2-way liquidity (unblocking the exact `0.66 SOL/hr` organic buyer conversion needed for `+EV`!), (b) unlocks `L = 350B–550B` triggering `v2.58`'s `10bp / 9bp` edge floor (`-43%` to `-48%` variable cost/SOL!), and (c) slashes amortized gas/SOL by **`4.0x` (`1.41 -> 0.35 bp`)**!
2. **#2 — Asymmetric Organic-Buy Surge Fee (`30bp -> 150–200bp` on `3m5V1Ufe` when `!pendingWaveCheck`)**:
   - Cuts break-even organic buy flow by **`42%–51%`** (`1.14 -> 0.56–0.66 SOL/hr` = `2.9%–3.4%` of self-vol) while leaving Muleta self-waves untouched at `30 bp` (`99.2%` snipe rate intact) and delivering massive `50%–100%` T22 burn NAV jumps on every external buy!
3. **#3 — Side-Rig External Community LP Funnel (`$1,025` TVL Break-Even) + `FLY` Hook-Gated Triangle (`+0.1617 SOL` / `+$11.67` Direct Arb)**:
   - Driving `$1,025+` of browser-wallet Community LP into the 7 zero-self-walk side rigs (`559rsvoX`, `Acke3PCD`, `8zudQbYN`, `G4Az8rND`, `4nvwGThs`) makes `331` **structurally `+EV` at `0` organic buys**. In parallel, dry-run simulating the 0%-fee `FLY` (`B9jiKecd`/`FqQesD6A`, `+6,496 bp`) atomic arb with `ExtraAccountMetaList` (`EwqnCcwkh...`) targets a single-tx **`+0.1617 SOL` (`+$11.67`)** harvest — funding **~8.7 hours of Wave 8 full-throttle Kingmaking in 1 tx**!




