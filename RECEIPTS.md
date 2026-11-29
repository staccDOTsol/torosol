# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475493616`** (`2026-11-29T20:31:18.544Z`).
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
| **On-Chain NAV Floor** | **`1.291919 SOL / toroSOL`** (**`+29.19%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.491506 SOL` (`1.0768 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `1.074491178 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.798742 toroSOL` |
| **Total Permanently Burned** | **`1.4212 toroSOL`** (`1.3342` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`68.0%`) · Epoch `1101` in `~15.4h` |
| **Matador Arb Engine** | `1581 waves · 1554 sniped / 19 unsniped (98.8% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.318807 SOL` (`+2.08%` vs NAV) | `0.3912 SOL / 1.9432 toroSOL` | `919.7B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 20:30:46 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01515 / burned 0.01515 toroSOL · NAV 1.288553 → 1.291919 | [`vb1edhMBFkoxDL...`](https://solscan.io/tx/vb1edhMBFkoxDLQqagz3Fa4T8eq1FygiAfnZhSYe2jUNoCcLhLQem5dWN6FjMjAFdSMohwNgXQNB7RZk4NdePst) |
| `2026-11-29 20:30:43 UTC` | `muleta:1tx-walk+anchor[-2816,-2760]` | Wave #1581 · 1.31867 -> 1.32039 · L=920B | [`3ARRwqKPitvPDN...`](https://solscan.io/tx/3ARRwqKPitvPDN2uZupYPxscf63mePaJyWZxbEL2kawRT82NpxkVbXCyqBd9Q8b8UoeyPfELnKJBR4fGqFyLb4ou) |
| `2026-11-29 20:30:31 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4815 idle toroSOL -> SOL | [`5BRAVEEqLuxSbf...`](https://solscan.io/tx/5BRAVEEqLuxSbftkGLnc9A5g9M3xvjYWuRJ6Qg3smwF2FPNjyo2CdKSsPANpZtiLcy8rLQ3RES2VtVac4i7L7h8s) |
| `2026-11-29 20:30:12 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01138 / burned 0.00057 toroSOL · NAV 1.288421 → 1.288553 | [`3L5ocXojRpXKXT...`](https://solscan.io/tx/3L5ocXojRpXKXTW2Y1xV461bD6L8yqagzyW9GmZzcHwdeVm2BpVUY2AuYEsXtQ5kE1hj6rKvmiy444HqtE2PZEeK) |
| `2026-11-29 20:30:08 UTC` | `muleta:1tx-walk+anchor[-2800,-2760]` | Wave #1580 · 1.31853 -> 1.32025 · L=1065B | [`DoRm1mdYBuW2JW...`](https://solscan.io/tx/DoRm1mdYBuW2JWKf8YbtpLmH4DWbXDxXh2hXpoi2oqVkp4tDHFvzfiKAaP9P7P6sJVC3WNkcPRPUkgERY2u9Gcc) |
| `2026-11-29 20:29:57 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1926 idle toroSOL -> SOL | [`2JXrnVRBsUtq5R...`](https://solscan.io/tx/2JXrnVRBsUtq5RrLtQfhZcFHFWpkQFoe7k1RPQvubSrZaD9q3iYd7Ss6XzeFB1XYCtEUweGVmwwCwBNHZjxDpKaN) |
| `2026-11-29 20:29:54 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1098B→2848B · recycled 0.382 toroSOL -> +0.49 SOL | [`2n8wBodXNgnVAh...`](https://solscan.io/tx/2n8wBodXNgnVAhGHEwkwfgTg1vrgHeZjHDyeCF7kxUAybgaoQkjRKrz46yTw6AvBKLu5j9bkX4s8GKrKStmGNbdU) |
| `2026-11-29 20:29:35 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01172 / burned 0.00059 toroSOL · NAV 1.288285 → 1.288421 | [`5TT2DHpgyjrYxp...`](https://solscan.io/tx/5TT2DHpgyjrYxpyS7xB9pkEzDqSZ5r8bdpSmts545GLM7sbBcfm1gziVj3oZbsvKfaddqinmbf94edskEyaEJTbS) |
| `2026-11-29 20:29:31 UTC` | `muleta:1tx-walk+anchor[-2808,-2760]` | Wave #1579 · 1.31838 -> 1.32011 · L=1098B | [`4AwQFQYde3iHip...`](https://solscan.io/tx/4AwQFQYde3iHipKM9AfdfNTm6a1cx9qfgcKM9HPx1uRGVG6SoDuFLfc5NRamVjQrnGTY6c9Eo8KMmgYW1ABAQTjx) |
| `2026-11-29 20:29:04 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1211B→2848B · recycled 0.402 toroSOL -> +0.52 SOL | [`4oQrgF3uEZPQfF...`](https://solscan.io/tx/4oQrgF3uEZPQfFXrEj7mT8addFC2fVfY4vP7cx17dyACGJdPAbbWj1VawAHe9GDcSJaU7AE61VSbC1CNR9HoQa5C) |
| `2026-11-29 20:29:01 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2324 idle toroSOL -> SOL | [`4H3ex6qvYv1WK6...`](https://solscan.io/tx/4H3ex6qvYv1WK6NsbWfohXphTL7b9j29Azka1UCMbeZGYzj5EzHQ4Q9Kv9nYfY66rCnUswBbpDXxEbvrXmbgm1eN) |
| `2026-11-29 20:28:58 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01293 / burned 0.00065 toroSOL · NAV 1.288137 → 1.288285 | [`2f91w6GY57BFuG...`](https://solscan.io/tx/2f91w6GY57BFuGHYyM1mV8MzKXPVf57AKYBe4EYaKgk456PMk3ybj8WF2BKgGeLJHKfUW1xxpS5LLmi46BNcvGrv) |
| `2026-11-29 20:28:54 UTC` | `muleta:1tx-walk+anchor[-2800,-2760]` | Wave #1578 · 1.31827 -> 1.31996 · L=1211B | [`2wfMBFrm8N8dMw...`](https://solscan.io/tx/2wfMBFrm8N8dMwPLhnaMhnpuV1T1GeGTR8y9CE8ptNz6NWuh15Nzyqsn3GzpjeQrbJULQXSC53jzAkaupzf9xaST) |
| `2026-11-29 20:28:27 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4399 idle toroSOL -> SOL | [`5ad9bjqatUP9Ca...`](https://solscan.io/tx/5ad9bjqatUP9CaunCe4tYsCZAN9gWDRW4mnbYMsW5ysAq6hjDWTu4wMtYyFMPXUBkjSzEsRkBDMfnsqjyhprWcmp) |
| `2026-11-29 20:28:24 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00897 / burned 0.00045 toroSOL · NAV 1.288030 → 1.288137 | [`3NfYkbjxMMijJs...`](https://solscan.io/tx/3NfYkbjxMMijJshxRJPdUMbqZ3RBPvUkjvaEEsgZPgACBeBjqXN7fNB21kPea8yfKarkSHo9w6h2t4krWxMU26D9) |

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
