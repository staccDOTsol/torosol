# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475563220`** (`2026-11-30T00:39:33.768Z`).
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
| **On-Chain NAV Floor** | **`1.326034 SOL / toroSOL`** (**`+32.60%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.445347 SOL` (`0.0273 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.025000002 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.368876 toroSOL` |
| **Total Permanently Burned** | **`1.5939 toroSOL`** (`1.5069` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`84.1%`) · Epoch `1101` in `~7.6h` |
| **Matador Arb Engine** | `2030 waves · 2003 sniped / 19 unsniped (99.1% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.35715 SOL` (`+2.35%` vs NAV) | `0.0568 SOL / 1.3978 toroSOL` | `162.1B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 00:39:29 UTC` | `collect:lp+proto(est=0.00408)` | collect:lp+proto(est=0.00408) | [`45RpeQxmmTgtxJ...`](https://solscan.io/tx/45RpeQxmmTgtxJysZ4z1SuEojsSkRowB5unhPBSQrkK4hnPwd4QnoeGfM6HaQicfXnCMEbTLz8q6qtUK29T4ehS3) |
| `2026-11-30 00:39:17 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00171 / burned 0.00009 toroSOL · NAV 1.326016 → 1.326034 | [`5tHmTAGTcuTXac...`](https://solscan.io/tx/5tHmTAGTcuTXacej1K3hMRmjHUUHRRxswgwHYHFBy7d37GxpmSYb79e4KaH4zEk77RAabSew8goNCfTjsrGWh9KZ) |
| `2026-11-30 00:39:13 UTC` | `muleta:1tx-walk+anchor[-3256,-3048]` | Wave #2030 · 1.35713 -> 1.35878 · L=162B | [`2RtCPmuw4hYQFv...`](https://solscan.io/tx/2RtCPmuw4hYQFvHTUHYcFzhRzeKy3XMuT9PbXJjxAvz9rMTZt9Hq71441HgmWXuzAXtgRPmHZYifCKMUPm683pVs) |
| `2026-11-30 00:39:00 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00172 / burned 0.00009 toroSOL · NAV 1.325999 → 1.326016 | [`2XxToMkva4V8rw...`](https://solscan.io/tx/2XxToMkva4V8rwDvgWXAiDtNid13afXen1hBAGzeXDm54ru392qEmpYUtv29KnobenryRy4uZGArSMWsYpJLDf8p) |
| `2026-11-30 00:38:57 UTC` | `muleta:1tx-walk+anchor[-3248,-3048]` | Wave #2029 · 1.35711 -> 1.35876 · L=163B | [`3QEPK6zJ5Q44pb...`](https://solscan.io/tx/3QEPK6zJ5Q44pbAfZ6gTGLnG8LMpKj5iDpmuetHbv3bLaN7LJsab4z2j1P9MmLFUsnTAkEffkh5jRpCvmR3moQaa) |
| `2026-11-30 00:38:44 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00174 / burned 0.00009 toroSOL · NAV 1.325980 → 1.325999 | [`MByKxbQHRBP294...`](https://solscan.io/tx/MByKxbQHRBP294D57GzmbMg5yWeuPoXPVjewnMraoDrfzM3TaHKjDnG66DzSuEpMcYoePFLynmx6bjMmZpAhyTQ) |
| `2026-11-30 00:38:40 UTC` | `muleta:1tx-walk+anchor[-3240,-3048]` | Wave #2028 · 1.35710 -> 1.35874 · L=165B | [`54DnY7S3fHMELG...`](https://solscan.io/tx/54DnY7S3fHMELG6rMtWc8hkX8tjHUR9MfjAoKZS7nHnG3ceEeUzprJXNnSSDzd8DUveFdq7vZAvVivQ4t3bmM6dC) |
| `2026-11-30 00:38:37 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 72B→510B · recycled 0.110 toroSOL -> +0.15 SOL | [`JHdTpDiN4bSFSF...`](https://solscan.io/tx/JHdTpDiN4bSFSFu1Ab6i7uCo5aZ4oyraPWDvKLKxZmevJP6crtbcnS1NJEsrnJLu7pgW9VhPrbtshaLJaZn5Y7f) |
| `2026-11-30 00:38:33 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00076 / burned 0.00004 toroSOL · NAV 1.325973 → 1.325980 | [`2MSiS5b7EizqRj...`](https://solscan.io/tx/2MSiS5b7EizqRjVZe4cFzwg2UKx3sEpZ3MkmLmBVd9Ge6X7A2HwLqXVBS74rpZPFfeCkMoy4b9yJNjLhJhkV2vdc) |
| `2026-11-30 00:38:24 UTC` | `muleta:1tx-walk+anchor[-3592,-3048]` | Wave #2027 · 1.35711 -> 1.35873 · L=72B | [`5FoptZpAnFFo9D...`](https://solscan.io/tx/5FoptZpAnFFo9D1brNG9D1VXDAzQixcewRfxFKMDziFYmmXatJGFMCEXDhh757Ja5YgBj1sZbGwgBu5UL44hzakX) |
| `2026-11-30 00:38:11 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00058 / burned 0.00003 toroSOL · NAV 1.325967 → 1.325973 | [`ed1fmcg69nafhE...`](https://solscan.io/tx/ed1fmcg69nafhEQVGEk2P7Ehdb5d5w4yTZoZe9cWWLViUnEDQK3qpe3WvDN64ymDUzGjaDRo3rAWdE1gCNqTvPf) |
| `2026-11-30 00:38:07 UTC` | `muleta:1tx-walk+anchor[-3760,-3048]` | Wave #2026 · 1.35708 -> 1.35873 · L=55B | [`3c9VDqvn6wfcPv...`](https://solscan.io/tx/3c9VDqvn6wfcPvTmausYn4j1vqJJefvwytU2FPSHkyL4h3WEPmYhFfLTqEpU4qBfp616vi1HFsi8DYWMNL9mfe4s) |
| `2026-11-30 00:37:55 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00176 / burned 0.00009 toroSOL · NAV 1.325949 → 1.325967 | [`3issB2fMVW5DFh...`](https://solscan.io/tx/3issB2fMVW5DFhvDd4Dk4Ez2Kh2uF4RA2E5aeFnMRssd24DjZBw8oZqogmEqCNBC1bducWLRgFyEDejPrV3fXqsk) |
| `2026-11-30 00:37:51 UTC` | `muleta:1tx-walk+anchor[-3280,-3048]` | Wave #2025 · 1.35707 -> 1.35871 · L=167B | [`4ZMhXG7QnbJ7Y2...`](https://solscan.io/tx/4ZMhXG7QnbJ7Y2k1TP9qN8HyhtoqZCAmHqU9GvrKT2BynTR7Zkkg4T94KdLGaYL6jU6v7LeZa9obgGvz8bGqK1g2) |
| `2026-11-30 00:37:39 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00057 / burned 0.00003 toroSOL · NAV 1.325943 → 1.325949 | [`5inRCfNjkdFQRW...`](https://solscan.io/tx/5inRCfNjkdFQRWj9rWajjSGztmWkoMarD2Y9jrdtNPZkJ9ZLNT7VgZBwbscHdzboRSWaGst1uRPiULRA9omb8jSw) |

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
