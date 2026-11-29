# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475477540`** (`2026-11-29T19:34:02.373Z`).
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
| **On-Chain NAV Floor** | **`1.277005 SOL / toroSOL`** (**`+27.70%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `6.966723 SOL` (`0.5520 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.549708600 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.455518 toroSOL` |
| **Total Permanently Burned** | **`1.3562 toroSOL`** (`1.2692` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`64.2%`) · Epoch `1101` in `~17.2h` |
| **Matador Arb Engine** | `1484 waves · 1457 sniped / 19 unsniped (98.7% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Dual Concentrated Orca Whirlpools

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.306833 SOL` (`+2.34%` vs NAV) | `0.3006 SOL / 1.9605 toroSOL` | `1253.1B` | `0.30%` (`25%` proto rake) |
| **USDC / toroSOL** (`ts=64`) | [`undefined`](https://www.geckoterminal.com/solana/pools/undefined) | `$n/a` (SOL `$n/a`) | `$n/a USDC / n/a toroSOL` | `n/a` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 19:34:01 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2293 idle toroSOL -> SOL | [`MQhwRLd7qcWVgv...`](https://solscan.io/tx/MQhwRLd7qcWVgvFBaJPTSo4UJ5MDUAcxwz1gYzvM7EpdHb37yNU7nuTzvTDJjZfPJwMZoQdJvicYn2eCD81C8sR) |
| `2026-11-29 19:33:58 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01345 / burned 0.00067 toroSOL · NAV 1.276854 → 1.277005 | [`4T9WRnX2Je6nQu...`](https://solscan.io/tx/4T9WRnX2Je6nQugZ9aNV6ER3QX2BR11FJ1FRS8j5x6c3FKKrb8kfkXKaqznpEqyrwzpXeWyt93b3xVbQKuwo1V7b) |
| `2026-11-29 19:33:22 UTC` | `muleta:1tx-walk+anchor[-2712,-2672]` | Wave #1484 · 1.30672 -> 1.30840 · L=1253B | [`34a6Da5eywNccW...`](https://solscan.io/tx/34a6Da5eywNccWFNeThd3pbhSgkgLFupxbxAe48mpr1uaBUbe9gcfhMBA7WmWM1iHnTi1YJ4g1FGHHstYcHqeVcf) |
| `2026-11-29 19:32:54 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4574 idle toroSOL -> SOL | [`3nd145VMirG26R...`](https://solscan.io/tx/3nd145VMirG26Rj44cVsgqXYAzxpY2YZdMdxwaFaLdVxccaSmuL6V9pJef8fV42wPMHb4wwSzAUb57vR9thLaVzS) |
| `2026-11-29 19:32:51 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00933 / burned 0.00047 toroSOL · NAV 1.276745 → 1.276854 | [`3QL8XWs5f4ybMq...`](https://solscan.io/tx/3QL8XWs5f4ybMqSLsWUhLw93Bv96mDbCrHyo3Pvx2gFNAHnYMXFPih4kL2vmeS7ajmGgxjX74F8gxZ4EA7o4CFo4) |
| `2026-11-29 19:32:46 UTC` | `muleta:1tx-walk+anchor[-2712,-2664]` | Wave #1483 · 1.30661 -> 1.30829 · L=870B | [`4s7ZekDSpN2cvo...`](https://solscan.io/tx/4s7ZekDSpN2cvocbWPcoAXERxFubyhZ7U6UuNtsi76oZKMhcCGfkzi1R9WRf4UdTQ3L2WeHLkJ9Zwht4AR7ACBzn) |
| `2026-11-29 19:32:19 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 860B→1923B · recycled 0.495 toroSOL -> +0.63 SOL | [`3kfH8mcDm96vj1...`](https://solscan.io/tx/3kfH8mcDm96vj11DwDC9S2RHE5ncUorRX9aV7JadWv71rpCp45TPWW8Jxz9Qp5yfygS3Z4WVdRXWeBgyhEAFjnBg) |
| `2026-11-29 19:32:16 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00923 / burned 0.00046 toroSOL · NAV 1.276639 → 1.276745 | [`2BpRrMrRYk3ACT...`](https://solscan.io/tx/2BpRrMrRYk3ACTdjGzCTbvWN5dqcjUjZ9WZLQJfoDG7vW6qY4iefZGbZgSn4GqZvgzAXGi2dzoCCrhiky4bK3Nxq) |
| `2026-11-29 19:32:11 UTC` | `muleta:1tx-walk+anchor[-2728,-2664]` | Wave #1482 · 1.30649 -> 1.30818 · L=860B | [`5uZUDznEof3tnt...`](https://solscan.io/tx/5uZUDznEof3tntQMDdP59fxJa5hCfbbJB4qY9cg24TN8QkFgA8vDqGb72LmiK23iTsdT4ZxFWKJmrvv6ayo8TCo) |
| `2026-11-29 19:31:44 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4526 idle toroSOL -> SOL | [`2c8yPZvwajHhyq...`](https://solscan.io/tx/2c8yPZvwajHhyqC6chndciuvA3BgC8F9sY4AP8K6gYpCrv9jfz5GVT2MgkP7pkdT4LUcWcTq57jgFps3R7zg6kh) |
| `2026-11-29 19:31:41 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01010 / burned 0.00050 toroSOL · NAV 1.276522 → 1.276639 | [`2wSKpWEY4Twkt6...`](https://solscan.io/tx/2wSKpWEY4Twkt6h8xpQSw227JVchQHx8YsuPbBkNELy2ZoAzPZRhXHsw2tP8c5YLQsZAVpt7LkLex2ZZBMEjh7Py) |
| `2026-11-29 19:31:37 UTC` | `muleta:1tx-walk+anchor[-2712,-2664]` | Wave #1481 · 1.30637 -> 1.30806 · L=941B | [`4M5rkd8rrzKwiH...`](https://solscan.io/tx/4M5rkd8rrzKwiHbUGzikBSenw8aNNoUy2vLshdM7WRMhsR2zLseVRJoLLnzQLZkYqPSmz3rqZdkeG9HBGfvMBUFg) |
| `2026-11-29 19:31:10 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.5182 idle toroSOL -> SOL | [`2wzmMyMRwnFpgk...`](https://solscan.io/tx/2wzmMyMRwnFpgkVw9bMq4zkRFMCWediATNfYeEt6v3NzHANKN3YLcYfhFVFmi11P29mShnEbU1zRjFCRr5gjC3eb) |
| `2026-11-29 19:31:06 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01057 / burned 0.00053 toroSOL · NAV 1.276400 → 1.276522 | [`5E1oJpTJmDpenm...`](https://solscan.io/tx/5E1oJpTJmDpenm99xad9xKNdKfMNBDGM7T2RSSsFBDe5NtuCyPvp6Cr9BtzpGVboWToRpmmdhiCGwQBhW9zyjiEY) |
| `2026-11-29 19:31:02 UTC` | `muleta:1tx-walk+anchor[-2704,-2664]` | Wave #1480 · 1.30625 -> 1.30794 · L=985B | [`21j6kfxNrF2sPQ...`](https://solscan.io/tx/21j6kfxNrF2sPQ8Egn93fZuigtXfwsGF84Q2pYBTQ6DuH7wbT9AwxyuvZYcGL8ny1Nhc2wW3r99fEX1AbL9QJhob) |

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
