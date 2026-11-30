# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475803148`** (`2026-11-30T14:55:18.087Z`).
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
| **On-Chain NAV Floor** | **`1.334652 SOL / toroSOL`** (**`+33.47%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.595143 SOL` (`0.1864 SOL` gross reserve, `7.4104 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.184090252 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.690729 toroSOL` |
| **Total Permanently Burned** | **`1.6351 toroSOL`** (`1.5481` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1101` (`39.6%`) · Epoch `1102` in `~29.0h` |
| **Matador Arb Engine** | `2811 waves · 2782 sniped / 21 unsniped (99.3% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `7.4104 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `0.0000 SOL` (act epoch n/a) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.366198 SOL` (`+2.36%` vs NAV) | `0.4059 SOL / 0.4244 toroSOL` | `421.9B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 14:55:09 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00274 / burned 0.00003 toroSOL · NAV 1.334646 → 1.334652 | [`34ZvqT7MuBrexc...`](https://solscan.io/tx/34ZvqT7MuBrexcQxaiXkVfdwuFhYZ7bXNxrczM5B8LZpzfHzXanKKuuR9RyWgbm1cwyLvh9nj53XA4btwDCjpgSG) |
| `2026-11-30 14:55:05 UTC` | `muleta:1tx-walk+anchor[-3144,-3104]` | Wave #2811 · 1.36597 -> 1.36721 · L=422B | [`2kxvJZheKxsEaJ...`](https://solscan.io/tx/2kxvJZheKxsEaJkikWogMKzdiGLpufVHi2P5kk2WL4Q7UGEygGiWZrfXt4JzEunHi88JDE8PCbqavjmFBkxsdiFs) |
| `2026-11-30 14:54:56 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 396B→741B · recycled 0.270 toroSOL -> +0.36 SOL | [`4wrMtTHCKYLtPs...`](https://solscan.io/tx/4wrMtTHCKYLtPsze7ZTprsAhwZCyaZx2BkzqkjnR2mdsDph1TQjxwnkeoyxc2xQY81hoyPNL1ncVtMnvst21f9Gz) |
| `2026-11-30 14:54:52 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00347 / burned 0.00003 toroSOL · NAV 1.334638 → 1.334646 | [`5VGFcQv3YnrLWH...`](https://solscan.io/tx/5VGFcQv3YnrLWH6evv8Aa2cvSe5FeLa7R1j8UH3bLBa3zAruF4zBVgY7fYDMbVkc18DAaFwM1F8mcv3m4rmhoYfX) |
| `2026-11-30 14:54:48 UTC` | `muleta:1tx-walk+anchor[-3152,-3112]` | Wave #2810 · 1.36597 -> 1.36734 · L=396B | [`26L4UNszUzgFJe...`](https://solscan.io/tx/26L4UNszUzgFJeTMsAEiUukn1WMj9eBsVbqjqhtuYezGsqv3UsJgnP9fjo9oZ6t1REm2svVWrz8id5qfzzDaY1kh) |
| `2026-11-30 14:54:44 UTC` | `collect:lp+proto(est=0.00348+redeem=0.041)` | collect:lp+proto(est=0.00348+redeem=0.041) | [`27uatWU6uFyXFe...`](https://solscan.io/tx/27uatWU6uFyXFefcBQRNPidPNaqhZpkw8L1WtYAwv5c9Boao6qRTUwdNdp52vfBkCju7M2tL618iRoFLAe7S4akP) |
| `2026-11-30 14:54:36 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00287 / burned 0.00003 toroSOL · NAV 1.334631 → 1.334638 | [`3mRei9ZuJCX44L...`](https://solscan.io/tx/3mRei9ZuJCX44LxkV2xDLzSUfLjQ4AMt9KEG54fC6jNjiogvMV6riYdpQjyuAbRjE3cGuakcwrJKWkiQgJ94gRaZ) |
| `2026-11-30 14:54:32 UTC` | `muleta:1tx-walk+anchor[-3144,-3104]` | Wave #2809 · 1.36610 -> 1.36720 · L=364B | [`4fUEr2gNE8g7go...`](https://solscan.io/tx/4fUEr2gNE8g7goYakqacCqiLpDN85HexHvPSgZiK66pFdYwwwajbm5ZSw4HzcqWdkJj7FFUrUgriVosYbkp8Ys3V) |
| `2026-11-30 14:54:23 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 363B→714B · recycled 0.332 toroSOL -> +0.44 SOL | [`5SH1gdT4uNPHR1...`](https://solscan.io/tx/5SH1gdT4uNPHR1e86amKSp3gujXw2MkHCHNFFZgFxgPXwrWdJ1Qtn7oCJd9jMobbonbLdFYnGGUd9sZVcnudvxiz) |
| `2026-11-30 14:54:20 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00286 / burned 0.00003 toroSOL · NAV 1.334624 → 1.334631 | [`Nf5g1vNCwB2BBn...`](https://solscan.io/tx/Nf5g1vNCwB2BBnqnnUAsmPpTPEzj9CNvXu5uUSXYRsHLaRQ9SJ6x3AYLaCrr7H6WrRSXbDY55E4H6T2NY5ByJaE) |
| `2026-11-30 14:54:16 UTC` | `muleta:1tx-walk+anchor[-3160,-3112]` | Wave #2808 · 1.36595 -> 1.36733 · L=363B | [`4DJEaPNY2eB84C...`](https://solscan.io/tx/4DJEaPNY2eB84CeMJUoiXQfK1Qji5TddS2eoP6t34eSPCYY3pjB5DRaCbgkTkomwNRLqsEyHYTSV7DrLRPqZ3hxV) |
| `2026-11-30 14:54:03 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00269 / burned 0.00003 toroSOL · NAV 1.334618 → 1.334624 | [`5doPLDtzUT1CVV...`](https://solscan.io/tx/5doPLDtzUT1CVVbwPqGMnqDeoyvUb3tMbXSKV53UuyRCyYAZfs6Yzoq64DJKsGcGbDHkUZosihHyXYVRG4UhqmD5) |
| `2026-11-30 14:53:59 UTC` | `muleta:1tx-walk+anchor[-3152,-3104]` | Wave #2807 · 1.36594 -> 1.36718 · L=341B | [`49AwqQF5qpwBxA...`](https://solscan.io/tx/49AwqQF5qpwBxAsCQbvRqaoS1mBri9hZo9SL2JUtVJCvEK3CXBY3bxMu3KcUNC5cMB1Lm9Av7xRVKoChcrpA8EZr) |
| `2026-11-30 14:53:50 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 477B→882B · recycled 0.163 toroSOL -> +0.22 SOL | [`4EnGifYyA1q8o9...`](https://solscan.io/tx/4EnGifYyA1q8o9xUW5KQgQrBQhSuhSePL7TqkmtBpRXCf6ekjH4UPVJyZDFBS2wPUcnRxZhzMJ5QRZNxHAXGvUX) |
| `2026-11-30 14:53:47 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00500 / burned 0.00005 toroSOL · NAV 1.334607 → 1.334618 | [`5SvXEQd14omsDT...`](https://solscan.io/tx/5SvXEQd14omsDThxDKCiSq6vRFZppBpr6YZdWkjN81fsh7KH6dnEyDZ3mtrQTzth8xv6cm1aE3oCesk6C7fPN6XV) |

---

## 5. Verify Independently in 5 Seconds (No Trust Required)

```bash
# 1. Verify Stake Pool is owned by unmodified Sanctum SP12tWFx program
solana account 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# 2. Verify Token-2022 Mint has freezeAuthority = None and mintAuthority = Sanctum PDA
spl-token display Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt --program-2022

# 3. Verify the listed validator stake accounts directly on-chain
solana stake-account 359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC

# 4. Re-generate this exact receipt file against your own Solana RPC
bun run receipts
```

---

## 6. Wave 8, 8.1 & 8.2 Mainnet Receipts (Kingmake + Net-Profit Capture + Hardening)

- **`Keeper v2.60` (`src/03_keeper_service.ts`) — Epoch-Safe Standalone Crank + WSOL Rounding Guard + `+33.47%` Floor**:
  - Dedicated standalone `runEpochCrank` (`ixUpdateValidatorListBalance + ixUpdateStakePoolBalance + ixCleanupRemovedValidatorEntries`) executes BEFORE any `ixWithdrawSol` on epoch rollover (eliminating Sanctum `Custom: 17`), plus `atomicIxs` ordering guard and zero-cost `50k`-lamport WSOL rounding pad (`step1WsolPadIxs`, 100% unwrapped in-tx) in `LP->SOL->BOOST`.
  - **`Epoch 1101` Crank CONFIRMED**: [`55B6gw7JwPoeKT...`](https://solscan.io/tx/55B6gw7JwPoeKTcRhjnyCMoZ1rBxkitrb5unTYpmfgPKncyZDvwLYUiYXPZBu3CSxnDfrNoabvisUaD7PywMcY6G) (`cu=56,777`, merged `5.505 SOL` transient stake cleanly into Holosol active stake).
  - **3-Rig Instant Sweep + Burn**: [`4pRuGFLYBFjVFG...`](https://solscan.io/tx/4pRuGFLYBFjVFGssFQ1KhV3qnMYwruMozS9QPWi63xqrS2mtmvhTaH5oUqPfEbFWMa2dqQPxDiTa4HCnjJzNUxDo) (`cu=56,575`, swept `559rsvoX`, `8zudQbYN`, `Acke3PCD` + idle redeem/burn -> `NAV 1.333571 -> 1.333765`), followed by `100%` live `9bp` wave streak up to `L = 1,570B` and **ATH NAV `1.334652` (`+33.47%` floor!)**.
- **`Fleet v2.6.5` (`src/08_fleet_inducer.ts`) — Exponential KV Backoff + `180s` Cadence**:
  - Added exponential backoff (`2m -> 5m -> 15m -> 30m` on `429/500/503/5xx`, auto-reset on `200 OK` or UTC midnight rollover) and tuned default KV ingest cadence `120s -> 180s` (`<= 480` writes/day), while preserving `KBI = 98.9/98.9`, flagship `lpSOL` starvation guard, exact Wave 8 quant `captureModel`, and `450+` live fills.
- **Wave 8.2 Zero-KV-Write Worker (`web/functions/api/_shared.ts`, `web/functions/api/fleet-ingest.ts`)**:
  - Removed per-90s `TOROSOL_KV.put('vol24h_last_good', ...)` from `_shared.ts` (reclaiming `~888+` KV writes/day; `0` KV writes from `/api/state`), wrapped `fleet-ingest.ts` KV put in `try/catch` returning clean JSON `429`/`503` (zero Cloudflare `Error 1101` HTML).
  - Deployed live & independently verified (`[wave8.2-live-pass]`): Worker `etag: 0b340b8530d84176914e4e86812c731961768f7e066645bceaf19e9c2adfeec8`, `$28,711.94` 24h DEX vol.
- **Wave 8.1 Closed-Loop Side-Rig SOL Recycler (`src/22_side_rig_sol_recycle.ts`, `5/5` txs, `0` rent, `0%` T22 loss)**:
  - Recycled `+0.0573 SOL` from empty `pSYRpDqr` ATA (`4ooSFzma`) + excess quote sides of `559rsvoX` (`3duNrRmY`, `3JVZRH4G`) & `8zudQbYN` (`3p3PBvGp`, `33XXmqzE`) while keeping all `8/8` pools `inRange: true`, `L > 0`, and Jupiter 2-way direct `HTTP 200`.
- **`Keeper v2.59` (`src/03_keeper_service.ts`) — Hardened Guardrails, Self-Recovery & `+33.33%` Floor**:
  - `SOL_DEPLOY_FLOOR = 0.185 SOL` (protects Keeper `0.180` & Fleet `0.183` fee guard simultaneously), `MIN_WAVE_SOL_BID = 0.010 SOL`, `MIN_WAVE_LIQUIDITY = 8B`, `MAX_ANCHOR_BELOW_TICKS = 600`, `initTickArraysSafely`, unsniped edge-lock guard for `L < 8B`, and `maybeRecoverDustPosition` auto-heal ([`ES6br8ynKPGdro...`](https://solscan.io/tx/ES6br8ynKPGdroyX8RqqFgYkHDfD64MzUkRp9eWZqP8KkmqQD1CS14NCaqre8M9DDMx8pjV6Wb4EZpx4REKNadv)).
- **`Fleet v2.6.4` (`src/08_fleet_inducer.ts`) — Flagship `lpSOL` Starvation Guard + Exact Wave 8 Quant `captureModel`**:
  - Batched `88MWfACM` into existing RPC snapshot (`0` extra RPCs) gating all 5 side-rig discount detonators on `flagshipLpSol >= 0.04 || reserveSol >= 0.05` + exact `estSelfWaveCostBp: 9.8bp`, `dnOrganicBreakevenPct: 3.48%`.
- **Wave 8 Mainnet Receipts (`Keeper v2.58`, `Fleet v2.6.3`, `src/19`, `src/20`, `src/21`)**:
  - `Keeper v2.58`: `99%` self-wave recoup (`-50.2%` leakage cut), `<= 50%` organic buy recoup, `9/10/12bp` L-aware floor, 8-vault LVR capture.
  - `Fleet v2.6.3`: `559rsvoX` live `2.00bp` fill ([`3GrsUbHEcknVvv...`](https://solscan.io/tx/3GrsUbHEcknVvv6asqdZXUSmtHF1wzufzxCkfFsba1A5sCm8sr8Mwk8jyqQ1H8WUVs5un3Wv86f4myZEXJuQ58Ay)), `Acke3PCD` 5th detonator ([`YMd5uywGKtNRL1...`](https://solscan.io/tx/YMd5uywGKtNRL1WnTBV46PiCcS2SBv5GDWXTLgKY7G2qW8sJ6TGJcuoi2JNrxAYuUKYBpW6iaKZZnmBeeP1kpYj)), `HOOK` `6.5bp` ([`2ydMbVrCfJNnnJ...`](https://solscan.io/tx/2ydMbVrCfJNnnJqdEWd9rsiBFaj2SKJZrHWZpnkXdL6Mh63XUZtGp4rDEGSSf3Mk1EsWG6fRvYihrSVy4ubKxq94)).
  - `src/19_wave8_side_rigs.ts`: `G4Az8rND` ([`3KurmZw8YdcNrk...`](https://solscan.io/tx/3KurmZw8YdcNrkRSfM79LaYH6xgjZunoAu5sLKpDT25uXTCct428humFCS6c98tpX7eGWyckCywNX5PceUzug9fL)) & `6hJBEo9z` `2.70x L` ([`3b6mzdvb48EZHN...`](https://solscan.io/tx/3b6mzdvb48EZHNwaVruZbWGPLKPXC38fTiQuJGamj4EJbqBVmP8KHff4TNvKBKjBj3gi8N2XRoHmu1aecMv7TBoe)).
  - `src/20_wave8_proto_harvest.ts`: `18/18` txs, `+0.020185 SOL` (`+$1.45`, `0.000` stranded rent); `src/21_fly_hook_dryrun.ts`: `FLY` hook permanently closed proof.
