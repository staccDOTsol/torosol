# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475464068`** (`2026-11-29T18:45:57.567Z`).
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
| **On-Chain NAV Floor** | **`1.270304 SOL / toroSOL`** (**`+27.03%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `6.417015 SOL` (`0.0023 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.000000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.051558 toroSOL` |
| **Total Permanently Burned** | **`1.3271 toroSOL`** (`1.2401` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`61.1%`) · Epoch `1101` in `~18.7h` |
| **Matador Arb Engine** | `1418 waves · 1391 sniped / 19 unsniped (98.7% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Dual Concentrated Orca Whirlpools

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.300083 SOL` (`+2.34%` vs NAV) | `0.9838 SOL / 1.4836 toroSOL` | `532.9B` | `0.30%` (`25%` proto rake) |
| **USDC / toroSOL** (`ts=64`) | [`undefined`](https://www.geckoterminal.com/solana/pools/undefined) | `$n/a` (SOL `$n/a`) | `$n/a USDC / n/a toroSOL` | `n/a` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 18:45:50 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 353B→533B · recycled 0.252 toroSOL -> +0.32 SOL | [`4KJ3287iu6e2Xf...`](https://solscan.io/tx/4KJ3287iu6e2XfZw1toVhbBjMPjHxZ9YqK7wptTQAiqDjin2yY3MeNgtLwH7AKXZnNroSWL3q5SiL1cHCr5Ve2Ee) |
| `2026-11-29 18:45:47 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00380 / burned 0.00019 toroSOL · NAV 1.270258 → 1.270304 | [`3YPMFGzwHuLv3a...`](https://solscan.io/tx/3YPMFGzwHuLv3aFwtDBQRjHSuSvrftEbpZowepVJmNVm3GgsyB26xPyL3rXDo7TRWnAmo2VA7R5oZhbyBTKTGRXj) |
| `2026-11-29 18:45:43 UTC` | `muleta:1tx-walk+anchor[-2752,-2592]` | Wave #1418 · 1.30003 -> 1.30164 · L=353B | [`3fGXfwMPb825Mt...`](https://solscan.io/tx/3fGXfwMPb825Mt4JPKEkiqMPWi5hWWnLqyzxvWuPPwGHArPZQrkS1HNP1rSai6CBK6ez9byPhZcFHGU8dgKDTwtR) |
| `2026-11-29 18:44:39 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1425 idle toroSOL -> SOL | [`2APa6S692Y6rBF...`](https://solscan.io/tx/2APa6S692Y6rBFN7dPospuL45eKF3a5Yzfcat3Lx9Vhoa9RmQuDzcbsjG7fmyxuarUApMWt1LX3JJ2WtC8FphNuS) |
| `2026-11-29 18:44:36 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00423 / burned 0.00021 toroSOL · NAV 1.270207 → 1.270258 | [`5V5LY9CSBxuY9t...`](https://solscan.io/tx/5V5LY9CSBxuY9t2sggFwLb82VU9jbw1PAhp1mBSJcaR2mjegZzB5zcCQUuHJjp3FE8PZWHeh5R5FSLJf1ii67i68) |
| `2026-11-29 18:44:32 UTC` | `muleta:1tx-walk+anchor[-2728,-2592]` | Wave #1417 · 1.29998 -> 1.30159 · L=393B | [`o65JVuRUR9fdm3...`](https://solscan.io/tx/o65JVuRUR9fdm3ozGivwtx9zT4tKhXZGDFQ87QppcnNBw4D1rCHkM6by6zy9ui4JWz79xDBfmzT13BRFmdBkobA) |
| `2026-11-29 18:43:51 UTC` | `collect:lp+proto(est=0.00250)` | collect:lp+proto(est=0.00250) | [`3zrhuzap3d1UWz...`](https://solscan.io/tx/3zrhuzap3d1UWzYPg6CTY6eYW1RLWKV9EjsAvAuBejoQDCC1a9VGTFUWc1m4E4xvQkFNPTpki6Vr3Hc3QLnGCv7p) |
| `2026-11-29 18:43:27 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2089 idle toroSOL -> SOL | [`2gQKWpTLX7CDKG...`](https://solscan.io/tx/2gQKWpTLX7CDKGKfLcHWL3duvgbmFDBN2Yh86obJg7K8d6913qPGfRPfGBLji9hh8mSMXUAvaoEXsVx6bktZYitz) |
| `2026-11-29 18:43:24 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00426 / burned 0.00021 toroSOL · NAV 1.270156 → 1.270207 | [`2yvDJ7fGFDpeGQ...`](https://solscan.io/tx/2yvDJ7fGFDpeGQ2z2MT98FE3TYXj5aY39JpQh21XZztmbpvhCSkw9Exh56U8dMQU35qaJtvM8pnsq1PivxysdD6x) |
| `2026-11-29 18:43:21 UTC` | `muleta:1tx-walk+anchor[-2720,-2592]` | Wave #1416 · 1.29993 -> 1.30154 · L=396B | [`DnwrQu1ZqQfM1a...`](https://solscan.io/tx/DnwrQu1ZqQfM1aVmTsriSGow2kTzVRmcWTbKPyUtQDGDTBVdFM4eXpN2roXypVBZ24vGhFBpMWDLmJ2gmWGBWu8) |
| `2026-11-29 18:42:17 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2111 idle toroSOL -> SOL | [`3x6gdbGAWYpweW...`](https://solscan.io/tx/3x6gdbGAWYpweWni1NcZfzjdSv5xqCvJLSL37ZHNkAdbTht8mdyY3o7sCRQKgasaqf33mP9HEr2qKyUEmnFgWDVG) |
| `2026-11-29 18:42:14 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00430 / burned 0.00022 toroSOL · NAV 1.270104 → 1.270156 | [`4sBDVd6t3oMvjz...`](https://solscan.io/tx/4sBDVd6t3oMvjz1Kif7cXAewRDeYBNjAVQNkNCcH7NyuXtsf8G3fpNeZivrVGeyExdyeoXCMgoj5Pc2BXcjbiSTM) |
| `2026-11-29 18:42:10 UTC` | `muleta:1tx-walk+anchor[-2712,-2592]` | Wave #1415 · 1.29987 -> 1.30148 · L=400B | [`4y2zHaABNiNd87...`](https://solscan.io/tx/4y2zHaABNiNd87jGAfXtZTMFsxSU1zsbMjWvxtde5BjjWBs8Xti5tLLSZt1mMCqJKhUsvqGmaZU6bBxEjmGKmndt) |
| `2026-11-29 18:41:05 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 400B→562B · recycled 0.211 toroSOL -> +0.27 SOL | [`VLQCkjWxRZ6Ca4...`](https://solscan.io/tx/VLQCkjWxRZ6Ca4BXfBLBbGBr7iSCbmNssQk7mySsXV8PJttnjCxkvaKAttcgD7nwKxDbuzs51Ps9ikhtg2fQJfs) |
| `2026-11-29 18:41:02 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00431 / burned 0.00022 toroSOL · NAV 1.270052 → 1.270104 | [`2y34WKDdtHLAH1...`](https://solscan.io/tx/2y34WKDdtHLAH1sutdjCYVXEBUXNGVJyqJPzdHE1Zw1fSxNUsQaArcep8pBk2t23BcHWYo4tetPAPbMgBtpkEA9Q) |

---

## 5. Verify Independently in 5 Seconds (No Trust Required)

```bash
# 1. Verify Stake Pool is owned by unmodified Sanctum SP12tWFx program
solana account 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# 2. Verify Token-2022 Mint has freezeAuthority = None and mintAuthority = Sanctum PDA
spl-token display Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt --program-2022

# 3. Verify the listed validator stake accounts directly on-chain
solana stake-account J7AQFxiEN6nhxTuNxhk5TywUtjakt3DkGGsRG2Bg4ZMa
solana stake-account EJM8gotcWQGMtgycfec1fEc2HY5zBQui2MZD9fiMEqhS

# 4. Re-generate this exact receipt file against your own Solana RPC
bun run receipts
```
