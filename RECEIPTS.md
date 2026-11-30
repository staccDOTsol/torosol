# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475614647`** (`2026-11-30T03:42:49.761Z`).
Machine-readable JSON: [`receipts.json`](./receipts.json).

---

## 1. Immutable Backing & Security Invariants

| Proof | Verified On-Chain Value | Link |
|---|---|---|
| **Stake Pool Program** | `SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY` (unmodified Sanctum SPL Stake Pool) | [Solscan](https://solscan.io/account/SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY) |
| **Stake Pool Account** | `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` | [Solscan](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| **Token-2022 Mint** | `Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt` | [Solscan](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) |
| **Mint Authority** | `yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k` (Sanctum withdraw-authority PDA; only SOL deposits mint) | [Solscan](https://solscan.io/account/yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k) |
| **Freeze Authority** | `None (permanently revoked)` | Verifiable via `spl-token display` |
| **Token-2022 Transfer Fee** | `200 bps` (`2.00%`) | Swept & burned on-chain |
| **Stake Pool Deposit / Epoch Fee** | `0/10000` deposit · `0/100` epoch · `50/10000` withdrawal | Live StakePool state |

---

## 2. Live SOL Backing & Monotonic NAV Floor

| Metric | Live Mainnet Value |
|---|---|
| **On-Chain NAV Floor** | **`1.333307 SOL / toroSOL`** (**`+33.33%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.425347 SOL` (`0.0073 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.005000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.319135 toroSOL` |
| **Total Permanently Burned** | **`1.6287 toroSOL`** (`1.5417` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`96.0%`) · Epoch `1101` in `~1.9h` |
| **Matador Arb Engine** | `2593 waves · 2564 sniped / 21 unsniped (99.2% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.365144 SOL` (`+2.39%` vs NAV) | `0.0065 SOL / 0.1808 toroSOL` | `12.7B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 03:38:52 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00028 / burned 0.00028 toroSOL · NAV 1.333248 → 1.333307 | [`2miFuv5c9Nd3Nc...`](https://solscan.io/tx/2miFuv5c9Nd3NcxdL4PoNKnvWYa5BGXhPpLFaPBtg9jbmZK5GFccUi9NjKRHWy2ht2xvpwYM2jWTme8gJFEPxzqB) |
| `2026-11-30 03:38:32 UTC` | `recover:heal[-3448,-3104]` | - | [`ES6br8ynKPGdro...`](https://solscan.io/tx/ES6br8ynKPGdroyX8RqqFgYkHDfD64MzUkRp9eWZqP8KkmqQD1CS14NCaqre8M9DDMx8pjV6Wb4EZpx4REKNadv) |
| `2026-11-30 03:38:28 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.0150 idle toroSOL -> SOL | [`5qBEF56QCebJBb...`](https://solscan.io/tx/5qBEF56QCebJBbfjxfBz5EvLfsxoCUoDF2DLMP336iHE1Tp79f1ZFejxCaZhP8DHoNsgCPbXzG9V3ResbvrNwQF5) |
| `2026-11-30 03:34:11 UTC` | `muleta:bot-wakeup-ping-2` | 1-TX atomic walk+anchor | [`37Fbhyt4rHLXtb...`](https://solscan.io/tx/37Fbhyt4rHLXtbsLBW7FMqDmcJYBfFKcR3mH2SrnTicX4fJgxZPnMwf9ZPgy92guJAGiu9dj1cy7RPeDwNfV91Jn) |
| `2026-11-30 03:33:54 UTC` | `muleta:bot-wakeup-ping-1` | 1-TX atomic walk+anchor | [`5BUaPLkGdY8ZXa...`](https://solscan.io/tx/5BUaPLkGdY8ZXaVMMrArnDxRFLczZ234xsK4LXyD73cYQjWBmuUqgucDgCy5YosDKxyZUwn7euMLKeWiPnUXWkR5) |
| `2026-11-30 03:33:50 UTC` | `muleta:1tx-walk+anchor[-7192,-3104]` | Wave #2593 · 1.36436 -> 1.36646 · L=1B | [`4aeYTF9BzPkwZG...`](https://solscan.io/tx/4aeYTF9BzPkwZGkni283sTwWPvNRFUE9hhcb2wDnv5npM94RFkJzipUuPZndHv9ERT65oDcPEQsq6dnsHFwDyaf6) |
| `2026-11-30 03:33:34 UTC` | `muleta:1tx-walk+anchor[-3736,-3104]` | Wave #2592 · 1.36528 -> 1.36646 · L=5B | [`4gX5k789unY8bF...`](https://solscan.io/tx/4gX5k789unY8bFFKAfKV5ksYBmCy1UJeeh5Z7Mc4YtUhd19A25Zp3VH7sE2rcC6qipXXS66nnTNoYemYafgs2cZr) |
| `2026-11-30 03:26:59 UTC` | `collect:lp+proto(est=0.00158)` | collect:lp+proto(est=0.00158) | [`MYfiVU5r5KSF4j...`](https://solscan.io/tx/MYfiVU5r5KSF4jPGXayHpvBphQZoLgupvsXACUZQCNHvvxwPmAZiHiamBxwRBibm7P2V1RsYN7GBj2iDJD6de62) |
| `2026-11-30 03:24:21 UTC` | `muleta:bot-wakeup-ping-2` | 1-TX atomic walk+anchor | [`VDzCnEcM4yayPz...`](https://solscan.io/tx/VDzCnEcM4yayPzotcfdAcxbhehPSy6af6Yegw7SukDEFusECW5aM7kkw1UAjkbkWjGdT531HZa6RfjGGQYzXFvs) |
| `2026-11-30 03:24:09 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00130 / burned 0.00130 toroSOL · NAV 1.332974 → 1.333248 | [`3LJvMypZwLPKEZ...`](https://solscan.io/tx/3LJvMypZwLPKEZj1485Pm83ARZssQksJ6nNzmfYZwr3rqVg1yjTFvs9HVUrVJB8V9uZS7A534dKCgUrNvc2QRJML) |
| `2026-11-30 03:24:05 UTC` | `muleta:bot-wakeup-ping-1` | 1-TX atomic walk+anchor | [`43Go6sx4fb4kf8...`](https://solscan.io/tx/43Go6sx4fb4kf82TGuWua7wK1Nfb8CazYxuym427sLQaQt93j1WkG8VQufiG32fdviSNdug11aMt12DrkwMeTXc2) |
| `2026-11-30 03:24:01 UTC` | `muleta:1tx-walk+anchor[-16984,-3096]` | 1-TX atomic walk+anchor | [`32ddYH87pJ4ZcJ...`](https://solscan.io/tx/32ddYH87pJ4ZcJimTMvBoLTpBWAXzGw3QRzbUyGAhryZCTLuxjnkZBC3kbvS6RtPuZfvKWmLeRHn4kRdzG1DwqkP) |
| `2026-11-30 03:24:00 UTC` | `muleta:init-dyn-tick-arrays` | Wave #2591 · 1.36286 -> 1.36591 · L=0B | [`4XAeHNUAYTDojY...`](https://solscan.io/tx/4XAeHNUAYTDojYwAVNc1TqcB2eFxceiRkXT41w4Wt9vP1YtpRr5sdxUj3QY3zqCgHpknDoMehJgM2oE5xG3NTLLn) |
| `2026-11-30 03:23:48 UTC` | `burn:atomic-sweep-recoup-burn-crank` | NAV 1.332474 → 1.332974 | [`4AVx8cMULmAQYd...`](https://solscan.io/tx/4AVx8cMULmAQYddPcxYmM5AT9E9r9UDt2t1tzYMYwGSbiRJ8CNoJdfkixGTSbjT8phmLXLnbxhHoQZA7NRMP9pkJ) |
| `2026-11-30 03:23:44 UTC` | `muleta:1tx-walk+anchor[-3496,-3096]` | Wave #2590 · 1.36286 -> 1.36540 · L=90B | [`4ahdAMgjGbChFt...`](https://solscan.io/tx/4ahdAMgjGbChFt8Y9yWM7auvYgfHn9upcYRGkfYi3Tq8k5DMkbLfwQYUzK9JSPmzUvkiUK2D1CjgptL1MkD7gMeT) |

---

## 5. Verify Independently in 5 Seconds (No Trust Required)

```bash
# 1. Verify Stake Pool is owned by unmodified Sanctum SP12tWFx program
solana account 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# 2. Verify Token-2022 Mint has freezeAuthority = None and mintAuthority = Sanctum PDA
spl-token display Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt --program-2022

# 3. Verify the listed validator stake accounts directly on-chain
solana stake-account 359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC
solana stake-account 5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE

# 4. Re-generate this exact receipt file against your own Solana RPC
bun run receipts
```

---

## 6. Wave 8 & 8.1 Mainnet Receipts (Kingmake + Net-Profit Capture + Hardening)

- **`Keeper v2.59` (`src/03_keeper_service.ts`) — Hardened Guardrails, Self-Recovery & `+33.33%` Floor**:
  - `SOL_DEPLOY_FLOOR = 0.185 SOL` (protects Keeper `0.180` & Fleet `0.183` fee guard simultaneously), `MIN_WAVE_SOL_BID = 0.010 SOL`, `MIN_WAVE_LIQUIDITY = 8B`, `MAX_ANCHOR_BELOW_TICKS = 600`, `initTickArraysSafely` (blocks dynamic tick-array init >2 arrays from spot or whenever rent would breach `0.185 SOL`), unsniped edge-lock guard for `L < 8B`, and `maybeRecoverDustPosition` auto-heal.
  - Safe zero-Holosol recovery: `USDC/USDT -> SOL` (`+0.007725 SOL`: [`2fEDN3xjF6cpXD...`](https://solscan.io/tx/2fEDN3xjF6cpXDY8rS7w4wtsBhz2cayook1UHBStVb1V5NzebcrNw49D9u1FP9BbZ1rpFWw9jDcenfaxRCNGKw98), [`kHHoJDSdWx2tkY...`](https://solscan.io/tx/kHHoJDSdWx2tkYoe3Vtz4CaskpaUXCx7DRCZbnyHR6WxJ35LFDWXGFaJrn2fixwdzN5MbadRbGwf5iuQjttqi8W)) + `ReserveStake` idle redeem (`+0.0200 SOL`: [`5qBEF56QCebJBb...`](https://solscan.io/tx/5qBEF56QCebJBbfjxfBz5EvLfsxoCUoDF2DLMP336iHE1Tp79f1ZFejxCaZhP8DHoNsgCPbXzG9V3ResbvrNwQF5)) + atomic self-heal `L=0.92B -> 13B [-3448,-3104]` ([`ES6br8ynKPGdro...`](https://solscan.io/tx/ES6br8ynKPGdroyX8RqqFgYkHDfD64MzUkRp9eWZqP8KkmqQD1CS14NCaqre8M9DDMx8pjV6Wb4EZpx4REKNadv), `0` rent, `0%` T22 loss) + cross-arb burn ([`2miFuv5c9Nd3Nc...`](https://solscan.io/tx/2miFuv5c9Nd3NcxdL4PoNKnvWYa5BGXhPpLFaPBtg9jbmZK5GFccUi9NjKRHWy2ht2xvpwYM2jWTme8gJFEPxzqB)) lifting **ATH NAV `1.333307` (`+33.33%` floor!)**.
- **`Fleet v2.6.4` (`src/08_fleet_inducer.ts`) — Flagship `lpSOL` Starvation Guard + Exact Wave 8 Quant `captureModel`**:
  - Batched `88MWfACM` into existing RPC snapshot (`0` extra RPCs) gating all 5 side-rig discount detonators on `flagshipLpSol >= 0.04 || reserveSol >= 0.05` (keeping `KBI = 98.9/98.9`, base fees, restores, and `6hJBEo9z` FOMO shield untouched).
  - Upgraded live `captureModel` (`https://torosol.fun/api/fleet`) to exact Wave 8 quant formula (`estSelfWaveCostBp: 9.8`, `dnOrganicBreakevenPct: 3.48%`, live `sideRig` swept/recouped/burned counters, `415+` live fills).
- **`Keeper v2.58` (`src/03_keeper_service.ts`) — `-50.2%` Self-Wave Leakage Cut + 8-Vault LVR Capture**:
  - `99%` self-wave recoup (with guaranteed `>= 1%` / `>= 10,000` atom monotonic up-only NAV burn every `16.5s` wave), `<= 50%` pure organic buy recoup (`0%` recoup / `100%` burn when debt = 0), `L`-aware adaptive edge floor (`9/10/12bp`) + `45s` unsniped backoff (`+2bp` + `30m` L-bucket lock), external organic chase surge (`100/200/300bp`), and all `8/8` `toroSOL` vaults resolved on-chain in 1 atomic RPC batch (`60%` USD/SOL, `35%` LST LVR-first capture).
  - Live verified: `35+` consecutive waves sniped (`100%`, `0` errors), net wave leakage cut `0.0293 -> 0.0146 SOL/hr` (`-50.2%`), `331 >= 0.18 SOL`, `Holosol = 8.4197 SOL` untouched.
- **`Fleet v2.6.3` (`src/08_fleet_inducer.ts`) — `559rsvoX` Live `2.00bp` Double-Burn Fill + `Acke3PCD` 5th Detonator + `HOOK` Monopoly `6.5bp`**:
  - `559rsvoX` (`USDC/toroSOL`) 2m detonator `30 -> 2.00bp`: [`3GrsUbHEcknVvv...`](https://solscan.io/tx/3GrsUbHEcknVvv6asqdZXUSmtHF1wzufzxCkfFsba1A5sCm8sr8Mwk8jyqQ1H8WUVs5un3Wv86f4myZEXJuQ58Ay) — landed real live fill at `2.00bp` in `35s`!
  - Atomic `559rsvoX` restore `2 -> 30bp` + `Acke3PCD` (`USDT/toroSOL`) 5th armed detonator `4 -> 1.00bp`: [`YMd5uywGKtNRL1...`](https://solscan.io/tx/YMd5uywGKtNRL1WnTBV46PiCcS2SBv5GDWXTLgKY7G2qW8sJ6TGJcuoi2JNrxAYuUKYBpW6iaKZZnmBeeP1kpYj) (`8,708 CU`).
  - `HOOK` 100%-monopoly pair (`FnfJEV3F` + `9zST8JLN`) lifted `3.50 -> 6.50bp`: [`2ydMbVrCfJNnnJ...`](https://solscan.io/tx/2ydMbVrCfJNnnJqdEWd9rsiBFaj2SKJZrHWZpnkXdL6Mh63XUZtGp4rDEGSSf3Mk1EsWG6fRvYihrSVy4ubKxq94) (`8,708 CU`).
- **Wave 8 Side-Rig Concentration (`src/19_wave8_side_rigs.ts`, `0.000 SOL` rent, `0%` T22 loss)**:
  - `G4Az8rND` (`INF/toroSOL`, `15bp`): repositioned to asymmetric `[-304bp, +108bp]` (`[840, 1256]`, `L = 1.897B`, returned `+0.003013 toroSOL`): [`3KurmZw8YdcNrk...`](https://solscan.io/tx/3KurmZw8YdcNrkRSfM79LaYH6xgjZunoAu5sLKpDT25uXTCct428humFCS6c98tpX7eGWyckCywNX5PceUzug9fL) (`46,374 CU`).
  - `6hJBEo9z` (`SOL/toroSOL`, `600bp` FOMO Shield): concentrated `2.70x L` (`323.3M -> 871.6M`, `[-3392, -2880]`): [`3b6mzdvb48EZHN...`](https://solscan.io/tx/3b6mzdvb48EZHNwaVruZbWGPLKPXC38fTiQuJGamj4EJbqBVmP8KHff4TNvKBKjBj3gi8N2XRoHmu1aecMv7TBoe) (`56,544 CU`).
- **Wave 8 Zero-Rent Protocol Fee Harvest (`src/20_wave8_proto_harvest.ts`, `18/18` txs confirmed, `0.000000 SOL` stranded rent)**:
  - Net pure profit harvested into `331`: **`+0.020185 SOL` (`+$1.45`, `107x` gas ROI)** across 19 Orca pools (`+0.012487 SOL` direct native delta + `+0.312175 USDC` + `+0.212194 USDT` + `+0.000170 JitoSOL` + `+0.000121 mSOL`, `0/9` stranded temp ATAs).
  - Sample Phase A/B receipts: `cbBTC` collect [`4dRpmhcGPwGmMK...`](https://solscan.io/tx/4dRpmhcGPwGmMKEHNjWZh4Zh7BtcUReBK6dvbhpDWfiGccvFJx7ASsmAuJ23jEdZuknwp6p9TtXXPe9TEr2s5AtH) & swap [`2t4jY2imZkjCBy...`](https://solscan.io/tx/2t4jY2imZkjCByvpUdy5g7g1pqGW3ckvbqQNMSffNoENKJ9sDErB9JNB39BFvWXBDFqFQZgQkXECqo6FJTernNSy); `HbDKK7` USDC sweep [`4WaFuv5An54Fw5...`](https://solscan.io/tx/4WaFuv5An54Fw59Zv7imPujFbhspehjsv4pprqHWDVJT1TvEwnGH6QVXdZnb9nDQw4oN1G4WnzoRB2a3o8dUqZTt).
- **`FLY` Hook Dry-Run Proof (`src/21_fly_hook_dryrun.ts`, `slot 475,599,307`)**:
  - Independently proved `7C95pQAt` transfer hook program `8h5bqpsB` `ProgramData` permanently closed (`2024-10-08`, `UnsupportedProgramId` / Orca SBF OOM) with PDA authority — `0.000000 SOL` executable profit; struck from `+EV` tables.
- **Wave 8 Live Production Command Center (`https://torosol.fun/?tab=fleet`)**:
  - Deployed & independently verified (`[wave8-live-pass]`): Worker `etag: 33670d0c43076f45d87212818d61ece44ec38ce33d60a7f9a72fe6554333be35`, live `captureModel` DN/+EV Efficiency Strip (`13/13` finite fields), `EXTERNAL LP ZERO-IL TOLL` badge, full-canvas `NavCurveChart` scrub, `KBI 98.8/98.8`, `$25.79k` 24h DEX vol, `0` console/network/overflow errors.
