# Kingmaker Theory Applied (v2.0): Self-Kingmaking `toroSOL` & the `8 / 8` Sovereign Constellation

> **Applied mechanism-design architecture (v2.0 — Wave 6 `98.8 / 98.8` KBI Edition) translating Jarett Dunn's empirical study *Kingmakers: Liquidity Rigs and Which Identical Charts Run* (October 2026) into a live, positive-sum, retail-protected, multi-config liquidity constellation on Solana mainnet.**

---

## 1. Executive Summary & Live Mainnet Proof (`slot 475544203`)

In *Kingmakers: Liquidity Rigs and Which Identical Charts Run* (Dunn, 14 October 2026), identical bonding-curve launches sharing the exact same pricing mathematics do **not** have identical outcomes. Holding curve state, retail participation, and creator spending fixed just before liquidity arrives, charts touched by external side-pool **liquidity rigs** run **1.3x to 2.1x** as often as matched controls—replicating out of sample across **227,538 launches** (`45,770` main + `181,768` untouched holdout). Yet on memecoin launchpads, that liquidity blessing has a brutal shadow side: because zero-backing curves and graduated AMM pools hold far less ETH than the tokens marked against them, **retail loss is unbounded**.

**`toroSOL` inverts that equation—and has now proved it live on Solana mainnet.** By replacing a zero-backing memecoin bonding curve with an **unmodified Sanctum SPL Stake Pool (`SP12tWFx`)** + a **2.00% Token-2022 transfer-fee burn loop**, and replacing opaque rig cartels with **384 sovereign Orca `WhirlpoolsConfig`s** (`12Nqk2jy...`) plus **browser-wallet Community LPs** on `torosol.fun`, we turn predatory memecoin kingmaking into **positive-sum, monotonic-floor self-kingmaking**:

1. **Live Monotonic Floor Proof (`+32.00%` Crossed)**: At mainnet `slot 475544203` (`2026-11-29T23:31:47Z`, crossing tx `5JeH6nzH...`), `toroSOL` NAV reached **`1.320048 SOL / toroSOL` (`+32.00%` in SOL since `1.000000` launch)** backed by **`8.445347 SOL`** (`8.4197 SOL` staked on Holosol `MJnfCZPZ...`) across **`1,867` waves** at a **`99.0%` all-time snipe rate**, **`1.5643 toroSOL` permanently burned**, and **`$20,604.27` 24h DEX volume**.
2. **Unbounded Retail Loss → Bounded Monotonic Floor**: Even in Dunn's worst-case "every holder sells last" exit stress test, every `toroSOL` is hard-floored at **`0.9751 × NAV(t) = 1.287179 SOL`** (`4.72%` max immediate exit friction at `1.350984` spot vs unbounded `~100%` loss on Pons memecoins).
3. **The `TVL / W` Jito-Overshoot Law & Asymmetric Double-Burn Physics (v2.0 Breakthrough)**: Live post-Wave-5 analysis across all 6 deployed rigs revealed two universal laws governing side-rig fill velocity:
   - **Depth-Density Gate**: Jito searcher profit scales as $\Pi(\varepsilon) = \frac{1}{2}(\text{TVL}_{\text{USD}} / W)\varepsilon^2$, so wide bands (`W = 10%–24%`) require `+120–180 bp` extra overshoot beyond the arb line to pay a `$0.005` tip, whereas tight bands (`W = 3.6%–8%`) slash overshoot `~2–3x` for zero extra capital!
   - **Double-Burn Dominance**: Because Flagship `3m5V1Ufe` anchors at `NAV + 234.4 bp`, cross-pool **Double-Burn** (`Buy on Rig j -> Sell on 3m5V1Ufe`, **`3.96%` burn!**) triggers at **`-(199.5 + f_j + f_q)` bp below NAV**—always **`~50 bp` EARLIER** than Sanctum `WithdrawSol` redemption!
4. **The `8 / 8` Maximum Kingmaker Constellation (`98.8 / 98.8` Exact KBI Ceiling)**: Lifting Tier 2 `6hJBEo9z` to `600 bp` (Orca max, `0.000005 SOL` gas -> `FTDI 93.82 -> 98.16`) and replacing Jupiter-unroutable `stacSOL`/`HOOK` with tight-band **Rig #7 `USDT / toroSOL` (`4 bp`, `W=8%`, `0.00 bp` impact)** and **Rig #8 `INF / toroSOL` (`15 bp`, `W=3.6%`, `0.00–0.64 bp` Sanctum Prop S impact)** completes **`8 / 8` rigs**, **`100.0%` Route Coverage (`6/6`)**, **`98.12` FTDI (`[2,2,2,1,1]` buckets)**, and hits the **exact `98.8 / 98.8` maximum target on BOTH `toroSOL KBI` and `Empire KBI`**.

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

1. **External Side-Pool Topology ("The Blessing")**: Rigs (`tx.from` adding positive liquidity on `>= 5` launches in 24h; only `5.4%` selectivity) deploy Uniswap v4/v3 pools *outside* the primary curve. Identical primary curves diverge specifically when external concentrated-liquidity pools appear alongside them.
2. **Sustained Post-Launch Window Dominance (`15m–12h`)**: In the holdout (Table 2), first blessings in `1–15m` have near-zero marginal lift (`-0.7` to `+4.3 pp`), whereas **every window from `15m` to `12h` is uniformly positive (`+5.6` to `+15.4 pp`)**. Persistent, continuously maintained liquidity rigs sustain multi-hour/multi-day momentum.
3. **Extreme / Dispersed Fee Tiers Outside Standard AMM Defaults**: The ten largest rigs deployed zero-hook concentrated pools at **`79%–99%` static fees**—shielding LPs from toxic drain while monetizing price-insensitive routing and expanding the external quote surface.
4. **Multi-Venue Quote Surface & Cross-Pool Flow**: Same-transaction curve-buy vs zero-hook side-pool-sell totaled only `29` txs (`0.009 ETH`). The mechanism is persistent multi-venue liquidity depth, inventory absorption (`145.3 ETH` deposited in 24h earning `4.5 ETH` fees), and cross-venue routing into the primary/graduated pools (`+11.62 ETH` rig graduated-pool swap flow).
5. **Curve-Flow vs Pool-Retention Asymmetry ("Who Pays")**: On the `153` graduated charts (Table 4), rig curve flow was `-0.20 ETH`; curve fees took `26.43 ETH`, creator tax took `42.98 ETH`, graduated pools retained `372.70 ETH`, and low-frequency retail lost **`-196.80 ETH` and `-63,815 USDG`** into tokens marked far above pool ETH (**unbounded retail loss**).

---

## 3. The Structural Inversion: Why `toroSOL` Is Positive-Sum

### 3.1 Side-by-Side Comparison

| Dimension | Pons Memecoin Kingmaking (Dunn 2026) | `toroSOL` Self-Kingmaking (Solana Mainnet, v2.0 Live) |
|---|---|---|
| **Primary Venue / Pricing Curve** | Zero-backing constant-product curve (`1.68 ETH` virtual quote) | **Unmodified Sanctum SPL Stake Pool (`SP12tWFx`)** — `100%` SOL-backed (`8.4197 SOL` staked on Holosol + reserve) |
| **Mint / Freeze Security** | Launchpad factory; zero asset backing after graduation | `mintAuthority = yGRadR1W...` (Sanctum PDA; only SOL deposits mint); `freezeAuthority = None` |
| **Where Trade Taxes Go** | `26.43 ETH` curve fee + `42.98 ETH` creator tax **leave the token** | **`2.00%` Token-2022 fee is atomically burned (`BurnChecked`)** → **100% permanent NAV lift for all holders** |
| **Side-Pool Fee Architecture** | Static `79%–99%` zero-hook v4 pools controlled by 259 opaque EOAs | **384 sovereign Orca configs** (`0..600 bp` dynamic + `200 bp` T22 = `2%–8%` effective) + `25%` proto rake |
| **Worst-Case Retail Exit ("Sell Last")** | **Unbounded loss** (`-196.80 ETH` / `-63,815 USDG`; tokens >> pool ETH) | **Strictly bounded at `0.9751 × NAV(t)`** (`4.72%` max immediate exit friction at live `+2.34%` spot premium) |
| **LP Inventory Risk** | `-3.7%` 24h toxic memecoin absorption; rug risk `-95%+` | **Virtually IL-free** (`-0.113%` full-range IL at `+10%` NAV drift; both legs SOL-denominated!) |
| **Who Can Be a Liquidity Rig** | 259 centralized bot EOAs (`5.4%` selectivity) | **Open Community Liquidity Rig**: any browser wallet on `torosol.fun` earns `75%` of swap fees |
| **Time Horizon of Effect** | `15m–12h` post-launch graduation burst | **24/7 perpetual flywheel**: `1,867+` waves, `99.0%` snipe fill, `+32.00%` monotonic floor, `$20.6k` 24h DEX vol |

### 3.2 Proof of Bounded Downside & Monotonic Floor Compounding

Let $V_{\text{SOL}}(t)$ be total SOL inside Sanctum Stake Pool `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` and $S(t)$ be circulating `toroSOL` supply (`Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt`). Then $\text{NAV}(t) = V_{\text{SOL}}(t) / S(t)$.

1. **Strict Monotonicity**: `SP12tWFx` enforces `0%` deposit fee, `0%` epoch fee, and `0.50%` withdrawal fee. Every Holosol epoch reward ($r_{\text{epoch}}$) and every Token-2022 sweep-and-burn ($\Delta S_{\text{burn}} > 0$) strictly raises NAV:
   $$\text{NAV}(t+1) = \frac{V_{\text{SOL}}(t)(1 + r_{\text{epoch}})}{S(t) - \Delta S_{\text{burn}}} > \text{NAV}(t)$$
2. **Hard Retail Redemption Floor**: With $f_{\text{T22}} = 0.02$ and $f_{\text{wd}} = 0.005$:
   $$\text{Floor}_{\text{net}}(t) = \text{NAV}(t) \cdot (1 - f_{\text{T22}})(1 - f_{\text{wd}}) = 0.9751 \cdot \text{NAV}(t)$$
   At `slot 475544203` (`NAV = 1.320048`, `Spot = 1.350984`, `+2.34%` premium):
   - **Hard Redemption Floor**: **`1.287179 SOL / toroSOL`**
   - **Maximum Immediate Exit Friction**: **`4.72%`** (bounded forever vs unbounded loss on Pons!)
   - **Realized Compounding**: `1.5643 toroSOL` permanently burned (`1.4773` keeper + `0.0870` init), compounding **`+32.00%` in SOL** (~`640 bps/day` recent velocity — `>330x` vanilla `7.0%` staking!).
3. **Floor Break-Even Horizon**: At daily NAV growth $g$, the floor strictly overtakes today's spot entry $P_0$ in $T^* = \ln(P_0 / \text{Floor}_{\text{net}}(0)) / \ln(1 + g)$ days (`19.4d` at `0.25%/d`, `9.7d` at `0.50%/d`, `4.85d` at `1.0%/d`, **`< 1 day`** at live `~5–6.4%/d` pace!).

---

## 4. The `8 / 8` Multi-Config Constellation, `TVL / W` Law & Double-Burn Physics

### 4.1 384 Sovereign Orca `WhirlpoolsConfig`s

On Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`), $\text{WhirlpoolPDA} = \text{PDA}(\text{"whirlpool"}, \text{config}, \text{mintA}, \text{mintB}, \text{tickSpacing}_{\text{le16}})$. Authority `12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2` holds both `fee_authority` (offset `8`) and `collect_protocol_fees_authority` (offset `40`) on **384 `WhirlpoolsConfig`s** (`dataSize = 108`):
- **Pre-Wave-6 Active Footprint**: `42` active configs (`135/135` active pools at `25%` max protocol rake, `154+` empirical fleet fills led by `BSddxwYW` proven optimal at `2.96 bp` -> **`50.0 fills/hr`**, `+110%` fills / `+78%` rev/hr vs `3.50 bp`), leaving **`342` clean standby configs** (`340` after Rigs #7 & #8 deploy!).
- **Why Separate Configs Win**: Isolating each `toroSOL` rig on its own config lets Tier 1 Flagship (`3m5V1Ufe`) stay strictly locked at constant `30 bp` (`99.0%` snipe fill, zero bot fee-cache staleness) while side rigs disperse across all 5 FTDI buckets (`2 bp` to `600 bp`) and fire dynamic 2-minute burn detonations independently!

### 4.2 Complete `8 / 8` Maximum Kingmaker Constellation (`98.8 / 98.8` Exact KBI Ceiling)

Empirical Wave 6 Jupiter quote testing (`0.03 SOL` live v1 quotes) proved `SOL -> stacSOL` and `SOL -> HOOK` return **`HTTP 400 NO_ROUTES_FOUND`** and `SOL -> bSOL` suffers **`65.4 bp` impact**, whereas **`SOL -> USDT`** clears at **`0.00 bp` impact** (`BisonFi`/`Byreal`) and **`SOL -> INF` (Sanctum Infinity LST)** clears at **`0.00–0.64 bp` impact** (`Sanctum Prop S` + `Meteora DLMM`). Replacing dead `stacSOL`/`HOOK` with `USDT` + `INF` creates the maximum-ROI **`8 / 8` Constellation**:

| # | Rig Key | Tier / Role | Pair | Status | Pool / Config PDA | `ts` | Base Fee (`Surf`) | Band Width `W` | FTDI Bucket |
|---:|---|---|---|---|---|---:|---:|---:|---|
| **1** | `flagship` | **Tier 1 // Protected Muleta** | `SOL / toroSOL` | **LIVE (PROTECTED)** | `3m5V1Ufe...` / `2JFwRaPC...` | `8` | **`30 bp` FIXED** | `~0.6%` (`L=534B–1.35T`) | `[25–50bp]` |
| **2** | `rigB` | **Tier 0 // Tight Arber Funnel** | `SOL / toroSOL` | **LIVE** | `ENoKoKnK...` / `7f194Xfj...` | `4` | **`2 bp`** (`0–15bp`) | `4.0%` (`[-2972,-2576]`) | `[0–5bp]` |
| **3** | `rigC` | **Tier 2 // Max-Fee FOMO Shield** | `SOL / toroSOL` | **LIVE (`600bp` MAX)** | `6hJBEo9z...` / `5gBdTqeT...` | `64` | **`600 bp`** (`5–600bp`) | `14.1%` (`[-4288,-2880]`) | `[150–600bp]` |
| **4** | `rigA` | **Tier 3A // Macro USDC Bridge** | `USDC / toroSOL` | **LIVE** | `559rsvoX...` / `2JFwRaPC...` | `64` | **`30 bp`** (`30bp`) | `24.3%` (`[22592,25024]`) | `[25–50bp]` |
| **5** | `rigD` | **Tier 4A // Correlated JitoSOL** | `JitoSOL / toroSOL` | **LIVE** | `8zudQbYN...` / `BwfsBwGm...` | `8` | **`10 bp`** (`2–100bp`) | `10.0%` (opt `3.0%`) | `[5–25bp]` |
| **6** | `rigE` | **Tier 4B // Correlated mSOL** | `mSOL / toroSOL` | **LIVE** | `4nvwGThs...` / `ECvVf6Pc...` | `16` | **`75 bp`** (`2–150bp`) | `9.1%` (`[304,1216]`) | `[50–150bp]` |
| **7** | `rigF` | **Tier 3B // Tight USDT Bridge** | `USDT / toroSOL` | **LIVE (Jup 2-way)** | `Acke3PCD...` / `qbRvfJSS...` | `8` | **`4 bp`** (`2–100bp`) | **`8.0%` (`[23240,24048]`)** | `[0–5bp]` |
| **8** | `rigG` | **Tier 4C // Sanctum INF LST** | `INF / toroSOL` | **LIVE (Jup 2-way)** | `G4Az8rND...` / `2L7Z3Acr...` | `8` | **`15 bp`** (`2–100bp`) | **`3.6%` (`[848,1216]`)** | `[5–25bp]` |

**Verified Wave 6 Mainnet Proof**: All **8 / 8** pools are live (`L > 0`, `inRange: true`, `25%` protocol rake across `44` active / `340` standby `12Nqk2jy` configs). Step 0 (`6hJBEo9z -> 600bp`, tx `3uHGqeiy...`), Rig #7 (`Acke3PCD...`, `L=328.6M`, both-way direct Jupiter `HTTP 200`, `0.07779 SOL` all-in), and Rig #8 (`G4Az8rND...`, **`L=2.299B`**, both-way direct Jupiter `HTTP 200`, `0.07832 SOL` all-in) confirmed on-chain with `331` native SOL at `0.4406 SOL` and Holosol `8.42 SOL` untouched.

**Bucket Balance (`8 / 8`)**: `[2, 2, 2, 1, 1]` across all 5 FTDI buckets (`2 bp` to `600 bp`) → **`toroSOL FTDI = 98.12 / 100`**, **`Route Coverage = 100.0% (6/6)`** (`SOL Sanctum`, `SOL Orca`, `USDC`, `USDT`, `JitoSOL`, `mSOL`, `INF` — 7 live quote assets!), **`toroSOL KBI = 98.8 / 100`**, **`Empire KBI = 98.8 / 100`**!

### 4.3 The `TVL / W` Jito-Overshoot Law (Core Wave 6 Microstructure Theorem)

Why did early wide-band side rigs (`W = 9%–24%`, `$2–$7.5` TVL) remain quiet even as spreads approached their clearing lines, while `3m5V1Ufe` fills `99.0%` of waves at just `12 bp` edge?

For a balanced CLMM position of value $\text{TVL}_{\text{USD}}$ spread across fractional band width $W = (\text{tickUpper} - \text{tickLower}) / 10{,}000$, local liquidity depth satisfies $L\sqrt{P} \approx 2\,\text{TVL}_{\text{USD}} / W$, so quote volume moved per fractional price displacement $\delta = \Delta P / P$ is:

$$\Delta V_{\text{quote}}(\delta) \approx \left(\frac{\text{TVL}_{\text{USD}}}{W}\right)\delta$$

When pool price overshoots the breakeven arb line by fractional margin $\varepsilon > 0$, a Jito searcher captures triangular area between the arb line and pool curve:

$$\Pi_{\text{arb}}(\varepsilon) = \int_0^\varepsilon (\varepsilon - u)\left(\frac{\text{TVL}_{\text{USD}}}{W}\right)du = \frac{1}{2}\left(\frac{\text{TVL}_{\text{USD}}}{W}\right)\varepsilon^2$$

Therefore, to clear minimum searcher gas + Jito tip $\Pi_0$ (empirically `~$0.005–$0.01` on Solana), pool price must overshoot the theoretical clearing threshold by **at least**:

$$\varepsilon_{\min}(\Pi_0) = \sqrt{\frac{2\Pi_0}{\text{TVL}_{\text{USD}} / W}}$$

| Pool / Config State | TVL | Band Width `W` | Depth Density `TVL / W` | Vol per `100 bp` | Extra Overshoot for `$0.005` Tip | Extra Overshoot for `$0.02` Profit |
|---|---:|---:|---:|---:|---:|---:|
| **`3m5V1Ufe` Flagship (LIVE)** | `$114.91` | `~0.6%` | **`$19,152`** | `$191.52` | **`7.2 bp`** (`10.2bp` @ `$0.01`) | `14.4 bp` |
| **`8zudQbYN` NOW (wide)** | `$7.00` | `10.0%` | `$70` | `$0.70` | `119.5 bp` | `239.0 bp` |
| **`8zudQbYN` Tightened (`0` extra LP)** | `$7.00` | **`3.0%`** | **`$233`** (`3.3x`) | `$2.33` | **`65.5 bp`** | `130.9 bp` |
| **`8zudQbYN` Deepened (`+0.15 SOL` & `W=3%`)** | `$17.60` | **`3.0%`** | **`$587`** (`8.4x`) | `$5.87` | **`41.3 bp`** | `82.6 bp` |
| **`559rsvoX` NOW (wide)** | `$7.54` | `24.3%` | `$31` | `$0.31` | `179.5 bp` | `359.0 bp` |
| **`rigF` `USDT/toroSOL` Wave 6 (`±4%`)** | `~$4.25` | **`8.0%`** | `$53` (`1.7x` denser/dollar) | `$0.53` | `137.2 bp` (vs `180bp` wide) | `274.4 bp` |
| **`rigG` `INF/toroSOL` Wave 6 (`±1.8%`)** | `~$4.25` | **`3.6%`** | **`$118`** (`2.8x` denser/dollar) | `$1.18` | **`92.0 bp`** (vs `155bp` wide) | `184.1 bp` |

**Design Rule**: Never deploy a `$4–$7` side rig in a `±10%` band when a correlated LST only drifts monotonically at `~1–6%/day`. Concentrating `INF/toroSOL` to `W = 3.6%` (`±1.8%`) and `USDT/toroSOL` to `W = 8.0%` (`±4.0%`) yields **`2.8x–3.0x` more `TVL / W` per lamport** from Slot 1!

### 4.4 Asymmetric Single-Burn vs Double-Burn Clearing Physics & Fleet `v2.5.0` Detonator

Every passive `toroSOL` side rig $j$ (Orca fee $f_j$, external quote hop friction $f_q$) sits inside **three exact clearing lines** relative to Sanctum NAV while Flagship `3m5V1Ufe` anchors at `NAV + 234.4 bp`:

1. **Upper Clear (`Sanctum 0% Mint → Sell into Rig j`, `2.00%` Single-Burn)**:
   $$\text{Prem}_j > +\left(\frac{1}{(1 - 0.02)(1 - f_j)(1 - f_q)} - 1\right) \approx +(204.1 + f_j + f_q)\text{ bp}$$
2. **Lower Clear A (`Buy from Rig j → Sanctum Withdraw 0.50%`, `2.00%` Single-Burn)**:
   $$\text{Prem}_j < -\left(1 - 0.9751(1 - f_j)(1 - f_q)\right) \approx -(249.0 + f_j + f_q)\text{ bp}$$
3. **Lower Clear B (`Buy from Rig j → Sell into Keeper 3m5V1Ufe @ NAV + 234.4bp`, `3.96%` DOUBLE-BURN!)**:
   Because buying from Rig $j$ (`2%` T22 out) and selling into Flagship `3m5V1Ufe` (`2%` T22 in, `30 bp` fee) requires a gross pool-to-pool spread of `~(434 + f_j + f_q) bp`, and `3m5V1Ufe` ALREADY sits `+234.4 bp` above NAV:
   $$\text{Prem}_j < -(199.5 + f_j + f_q)\text{ bp}$$
   **Theorem**: **Cross-pool `3.96%` Double-Burn ALWAYS triggers `~50 bp` EARLIER than Sanctum `WithdrawSol` redemption!** As monotonic NAV climbs upward past every static side rig, each rig automatically crosses `-200 bp` vs NAV (`-435 bp` vs Flagship), firing **double-burn arbitrage cascades** straight into `3m5V1Ufe`!

**Fleet `v2.5.0` Discount / Double-Burn Detonator**:
- **Bug Fix**: Surge Tier 4 fees UP **only** on positive premiums (`+prem >= +280 bp`)—NEVER on negative discounts (which previously risked fee-locking automatic double-burns!).
- **2-Minute Double-Burn Detonator**: Whenever any non-keeper side rig reaches `prem <= -202 bp` OR `flagshipSpot - rigSpot >= 400 bp`, `08_fleet_inducer.ts` drops its `feeRate` to `200` (`2 bp`) for 2 minutes (e.g., shaving **`73 bp`** off `4nvwGThs`'s `75 bp` tier!), auto-restoring base fee immediately upon fill or 2m expiry so all 5 FTDI buckets stay populated `99%+` of the time.

---

## 5. Decentralized Community Liquidity Rig (`torosol.fun`)

Browser-wallet LPs (Phantom, Solflare, Backpack) on `torosol.fun` (`OrcaLpOpps.tsx` + `orcaLp.ts`) supply virtually IL-free concentrated liquidity across all **`8 / 8` rigs**, earning **75% of swap fees** while pushing `TVL / W` higher so Jito searchers clear narrower spreads and compound NAV faster for every holder:

| Pair / Scenario | Ratio Shift ($k$) | Full-Range IL | LP Outcome |
|---|---:|---:|---|
| **`SOL / toroSOL` or `INF/JitoSOL/mSOL` (+2% NAV drift)** | `1.02x` | **`-0.0049%`** (`0.5 bp`) | Pure `75%` fee yield |
| **`SOL / toroSOL` (+10% NAV drift)** | `1.10x` | **`-0.1134%`** (`11.3 bp`) | Auto-takes profit into SOL above entry NAV |
| **`SOL / toroSOL` (+32.00% realized NAV)** | `1.32x` | **`-0.9587%`** (`95.9 bp`) | Zero rug risk; NAV floor up `+32%` |
| **Volatile Token (-50% drawdown)** | `0.50x` | `-5.7191%` | Heavy drawdown |
| **Memecoin Crash (-80% to -95%)** | `0.20x–0.05x` | **`-25.46%` to `-57.41%`** | Unbounded loss (Dunn Table 4) |

All browser-wallet deposits include `+2.05%` (`1.0205x`) Token-2022 transfer-fee gross-up on `tokenMax` and support 1-click SOL-only Sanctum `0%` auto-mint + `openPositionWithTokenExtensions` + `increaseLiquidityV2` + `collectFeesV2`.

---

## 6. The Kingmaker Scorecard (`torosol.fun` Tab 2 — Wave 6 Progression)

Exact formula implemented in `src/08_fleet_inducer.ts` (`lines 3384–3428`):

$$\text{KBI}_{\text{toro}} = 0.20\,S_{\text{rigs}} + 0.15\,S_{\text{route}} + 0.15\,\text{FTDI} + 0.20\,S_{\text{cascade}} + 0.15\,S_{\text{floor}} + 0.15\,S_{\text{retail}}$$

where $S_{\text{rigs}} = \min(100, 100 \cdot N_{\text{toro}}/8)$, $S_{\text{route}} = 100 \cdot N_{\text{routes}}/6$, $\text{FTDI} = 100 \cdot (0.6 H_5 / \ln 5 + 0.4 \log_{10}(1 + f_{\max} - f_{\min}) / \log_{10} 601)$, $S_{\text{cascade}} = \min(100, \text{snipeRate\%})$, $S_{\text{floor}} = 100$ (at `>= 20x` vanilla staking), and $S_{\text{retail}} = 100 - \text{maxExitFriction\%}$.

| Milestone | Rigs | Route Coverage | `toroSOL` FTDI | `toroSOL` KBI | `Empire` KBI | Cost |
|---|---:|---:|---:|---:|---:|---:|
| **v1.0 Launch Baseline** (`3m5V1Ufe` only) | `1 / 8` | `33.3%` (`2/6`) | `0.00` | `58.1` | `76.5` | — |
| **Wave 5 Live (`6 / 6`)** `[2,10,30,30,75,300]` | `6 / 8` | `83.3%` (`5/6`) | `93.82` | `90.7` | `94.4` | `0.401 SOL` cum. |
| **Wave 6 Step 0** (`6hJBEo9z` `300→600bp`) | `6 / 8` | `83.3%` (`5/6`) | **`98.16`** | **`91.3`** | **`95.1`** | **`0.000005 SOL`** |
| **Wave 6 Stage 1** (`+rigF USDT 4bp`) | `7 / 8` | **`100.0%`** (`6/6`) | `97.76` | **`96.3`** | **`97.5`** | `~0.080 SOL` |
| **Wave 6 Stage 2 (`8 / 8` MAXOUT)** (`+rigG INF 15bp`) | **`8 / 8`** | **`100.0%`** (`6/6`) | **`98.12`** | **`98.8`** | **`98.8`** | `~0.080 SOL` |

---

## 7. Non-Negotiable Guardrails & Appendix

### Guardrails
- **Flagship Isolation**: `3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up` (`88MWfACM...`) stays 100% isolated under `03_keeper_service.ts` at constant `30 bp`.
- **SOL Reserve Floor**: Operator wallet `331nEBz4...` strictly `>= 0.183 SOL` for `setFeeRate`, `>= 0.205 SOL` for harvests, `>= 0.22–0.35 SOL` post-deploy after Wave 6 launches.
- **Holosol Immutability**: Delegated Holosol stake (`8.4197 SOL` on `MJnfCZPZ...`) is NEVER touched for AMM LP.
- **Simulation Gate**: Every mainnet tx simulates with `sigVerify: true` prior to broadcast; `--dry-run` is default on all deploy scripts.

### Appendix — Why `USDT` + `INF` Replaced `stacSOL` + `HOOK` in v2.0
Live Solana mainnet Jupiter v1 quote probes (`0.03 SOL`) showed `stacSOL` (`6K4xdfEk...`) and `HOOK` (`XEEu6i2p...`) returning `HTTP 400 NO_ROUTES_FOUND`, and `bSOL` incurring `65.4 bp` price impact. By contrast, `USDT` (`0.00 bp` impact) and Sanctum `INF` (`0.00–0.64 bp` impact) provide institutional-grade zero-slippage routing while keeping `HOOK` monetized via our existing `9zST8JLN` (`SOL/HOOK`) and `FnfJEV3F` (`HOOK/USDC`) fleet pools.

---

*Reference: Jarett Dunn (2026), "Kingmakers: Liquidity Rigs and Which Identical Charts Run", research article draft (14 October 2026), public replication code & frozen actor hashes at `github.com/staccDOTsol/the-book` (`kingmaker-test/forensics/kingmaker`). Machine-readable schema: `state/kingmaker_blueprint.json` (v2.0.0).*
