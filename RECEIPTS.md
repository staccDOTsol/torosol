# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475559123`** (`2026-11-30T00:24:52.741Z`).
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
| **On-Chain NAV Floor** | **`1.325349 SOL / toroSOL`** (**`+32.53%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.445347 SOL` (`0.0273 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.025000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.372166 toroSOL` |
| **Total Permanently Burned** | **`1.5906 toroSOL`** (`1.5036` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`83.1%`) · Epoch `1101` in `~8.1h` |
| **Matador Arb Engine** | `1978 waves · 1951 sniped / 19 unsniped (99% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.356451 SOL` (`+2.35%` vs NAV) | `0.0736 SOL / 1.4073 toroSOL` | `142.7B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 00:24:46 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00150 / burned 0.00008 toroSOL · NAV 1.325334 → 1.325349 | [`2PWbkxZ1CsvsmG...`](https://solscan.io/tx/2PWbkxZ1CsvsmG4SUoFotUqrZvf54Ryxib8U2BEJQjNoLNzayp3ViYtx8LotWBgops3wKHis3ZLSzMcQi7EfMEet) |
| `2026-11-30 00:24:42 UTC` | `muleta:1tx-walk+anchor[-3280,-3040]` | Wave #1978 · 1.35643 -> 1.35808 · L=143B | [`4mPxbAg444f5xn...`](https://solscan.io/tx/4mPxbAg444f5xnbEgpwTG3HoqdQXywh7N5RpnwfpVe81JVKiYD5osZtCHqmbxTA5SSjSqyhqXGqj735GJiEHr64S) |
| `2026-11-30 00:24:28 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00151 / burned 0.00008 toroSOL · NAV 1.325318 → 1.325334 | [`4ZthPZ5KoXcYww...`](https://solscan.io/tx/4ZthPZ5KoXcYww2kBo3bWxLyxrmtRanNrqNd4fTU7h2x8BBwxP4ztchD3gXcW1nPhDVVsSG4GsgkMHyUSEPQfiQi) |
| `2026-11-30 00:24:25 UTC` | `muleta:1tx-walk+anchor[-3272,-3040]` | Wave #1977 · 1.35642 -> 1.35806 · L=144B | [`484tVjn6kDWvmR...`](https://solscan.io/tx/484tVjn6kDWvmRThtPFzB7HbwbmgjnpMpNut9fUMJ4bA6GDKakC7w7KqBCiY8MW6gKZPn195yKUvTtC6AV8XG7vG) |
| `2026-11-30 00:24:20 UTC` | `collect:lp+proto(est=0.00388)` | collect:lp+proto(est=0.00388) | [`p1TdKExHeYcXnQ...`](https://solscan.io/tx/p1TdKExHeYcXnQtzzA5Vceem37WKxg6ZXzjQ7efQy2uvfVHiWDfqRctyAeUxbWNdWutEVbhVNwP33sEMYCVxpVR) |
| `2026-11-30 00:24:12 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00152 / burned 0.00008 toroSOL · NAV 1.325302 → 1.325318 | [`gt7gZoZndjqkJd...`](https://solscan.io/tx/gt7gZoZndjqkJdw7PbGuzJs6EYnNjxL7usuZkCAynPbmWuY5MMT6sUCmKTSeVdJsw1p5pm2dHqRf1GdLv676jPM) |
| `2026-11-30 00:24:08 UTC` | `muleta:1tx-walk+anchor[-3264,-3040]` | Wave #1976 · 1.35641 -> 1.35805 · L=144B | [`5MjvRs9V8XFWXS...`](https://solscan.io/tx/5MjvRs9V8XFWXS9F3Mi13JEQnxsjLhSyGq17enAsiWx7vxQTA8MQHgzn5YP7xDDqjQaprEh4XuqQ9eVJ3aG39kky) |
| `2026-11-30 00:23:59 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 62B→345B · recycled 0.107 toroSOL -> +0.14 SOL | [`3n9VpukYePUtmM...`](https://solscan.io/tx/3n9VpukYePUtmMpcrGraYS5X2p1AaYtT7yYPAh5p5kM9HQMpknZGLKZvvodnbVE8yEZ8XVp3935kH4puitoj7FGZ) |
| `2026-11-30 00:23:56 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00065 / burned 0.00003 toroSOL · NAV 1.325296 → 1.325302 | [`4hRxT6LCvDMxch...`](https://solscan.io/tx/4hRxT6LCvDMxchPttJkH9tv1UjFmPXiYaXPDbBtzevTDWPf3aNYDKZryV1vyhEM7QpfrQT6nvgWRNVF4VCKudHJD) |
| `2026-11-30 00:23:52 UTC` | `muleta:1tx-walk+anchor[-3648,-3040]` | Wave #1975 · 1.35640 -> 1.35804 · L=62B | [`tegXuRxMfKHibG...`](https://solscan.io/tx/tegXuRxMfKHibGvPop7D7QP7urVdfqGKicSJg873M1sd6Pa2xZK29cTcLzufoctS8FEkzS3xjMwGLGfDrDrAWpG) |
| `2026-11-30 00:23:39 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00154 / burned 0.00008 toroSOL · NAV 1.325280 → 1.325296 | [`35NTSpkwDcBoyL...`](https://solscan.io/tx/35NTSpkwDcBoyL76iGnKUoc3fF7Q2fj7j76FgPp8obmLCCZRASkAW8ejLxwmdSkXgqpfSnDwTFRwXuZuMSfsmASR) |
| `2026-11-30 00:23:35 UTC` | `muleta:1tx-walk+anchor[-3296,-3040]` | Wave #1974 · 1.35638 -> 1.35802 · L=146B | [`4sZE64KwgzY7FW...`](https://solscan.io/tx/4sZE64KwgzY7FWqbuJ89eqZjYAZ22bnQz4NU5m8thKhpZSjExQEQcHn3dCqvtTqF6R4s8PRcLmyJKyymJEW3P7jy) |
| `2026-11-30 00:23:22 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00155 / burned 0.00008 toroSOL · NAV 1.325264 → 1.325280 | [`3pTbV8DNEUXBHn...`](https://solscan.io/tx/3pTbV8DNEUXBHnqXAmoo3Si5Udx8Qg42WhCyoVYtt3yM74Ay93Cb244rj2AwLwB3dVMic9k3NmQ1HxJh8kg3jzWd) |
| `2026-11-30 00:23:19 UTC` | `muleta:1tx-walk+anchor[-3288,-3040]` | Wave #1973 · 1.35636 -> 1.35801 · L=147B | [`5Uw3j5SPM9NxnM...`](https://solscan.io/tx/5Uw3j5SPM9NxnMQqMzvzt26Z74eNNVjc8c26Aojg3AFnAV2zzV8GtBS7QgubtViJTz9cZCPNo2NngMJpNARHL21q) |
| `2026-11-30 00:23:06 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00155 / burned 0.00008 toroSOL · NAV 1.325248 → 1.325264 | [`2qM2xFJjckKcaD...`](https://solscan.io/tx/2qM2xFJjckKcaDf8euGpvqHtHRYychqxRq3xzNbG7d4QxKdvRRv4kW9GNuzKxyBtqs7os25DRXw22oTGTY3kyJ6D) |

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
