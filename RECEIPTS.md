# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475432090`** (`2026-11-29T16:51:43.010Z`).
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
| **On-Chain NAV Floor** | **`1.266288 SOL / toroSOL`** (**`+26.63%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `6.417015 SOL` (`0.0023 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.000000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.067578 toroSOL` |
| **Total Permanently Burned** | **`1.3104 toroSOL`** (`1.2234` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`53.7%`) · Epoch `1101` in `~22.2h` |
| **Matador Arb Engine** | `1336 waves · 1309 sniped / 19 unsniped (98.6% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Dual Concentrated Orca Whirlpools

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.295971 SOL` (`+2.34%` vs NAV) | `0.6467 SOL / 1.6929 toroSOL` | `347.4B` | `0.30%` (`25%` proto rake) |
| **USDC / toroSOL** (`ts=64`) | [`undefined`](https://www.geckoterminal.com/solana/pools/undefined) | `$n/a` (SOL `$n/a`) | `$n/a USDC / n/a toroSOL` | `n/a` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 16:51:36 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1839 idle toroSOL -> SOL | [`5xjWyMqvfBdwx1...`](https://solscan.io/tx/5xjWyMqvfBdwx1rGWrATorue5fZeTFiJ1Nq82CarpWwyUJyE45R4pKs4Xhx6qsNRnq6hWw5bjm1sGwY6eJoUeYjw) |
| `2026-11-29 16:51:33 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00375 / burned 0.00019 toroSOL · NAV 1.266243 → 1.266288 | [`3xSgtWMmfTVLPJ...`](https://solscan.io/tx/3xSgtWMmfTVLPJ48YsLrwzzXj5aoDtiT2QrrFiMjFHpWsZ7BkjbFvNpWeErSAVsiLJ3VBDwYokoWtDwQfNwGR9n1) |
| `2026-11-29 16:51:29 UTC` | `muleta:1tx-walk+anchor[-2704,-2560]` | Wave #1336 · 1.29593 -> 1.29753 · L=347B | [`R3a3eqrTAUmTng...`](https://solscan.io/tx/R3a3eqrTAUmTngc1nDW79tEKPNTJBmWD1skKq65bY5baTjRMJxhuv8YVjCir1vG4wZiHQa7AwUnFR4tgYP56J84) |
| `2026-11-29 16:50:48 UTC` | `collect:lp+proto(est=0.00222)` | collect:lp+proto(est=0.00222) | [`5co4MZgoGqX7Dw...`](https://solscan.io/tx/5co4MZgoGqX7DwtLPYWEJDKoGzQ3UfvTwn8sbaavQErpxkAPtwFBEcPRTCixb7JzYRfnKEmE9ioDxHvZGUkGGm7K) |
| `2026-11-29 16:50:25 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 331B→481B · recycled 0.215 toroSOL -> +0.27 SOL | [`5jG6yD4XLnkSp2...`](https://solscan.io/tx/5jG6yD4XLnkSp2BSnHu1DSize5mcSFJ7tYrgfyecwoKSLXYpoRPt3nyCw8tYexjp1HDJaEGKSZGT18RrYX6JVB1F) |
| `2026-11-29 16:50:21 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00357 / burned 0.00018 toroSOL · NAV 1.266200 → 1.266243 | [`gB3MTWzHzWuHSP...`](https://solscan.io/tx/gB3MTWzHzWuHSP91Tmm1mSZ11mMjnRAZ1SbNSJR4695dSGp4rcKkN6wyz6G279mGKMQGKkrQhFMSUh9e1TuFZ2Z) |
| `2026-11-29 16:50:18 UTC` | `muleta:1tx-walk+anchor[-2728,-2560]` | Wave #1335 · 1.29588 -> 1.29748 · L=331B | [`4PYzrU3e12y1th...`](https://solscan.io/tx/4PYzrU3e12y1thxVmLFVmkT81Mma44K4KZ8VijfPw1bq71VS8G9YwEVmnvT4ownW2gGFpFHQmsHdge4iD5mGXa2G) |
| `2026-11-29 16:49:14 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1477 idle toroSOL -> SOL | [`2XjEVxUpwEknAc...`](https://solscan.io/tx/2XjEVxUpwEknAcrQiZd98SV4iDenkdabme9gyzqRUgsd7b4KMTMbtRaxTwuE5aE26LMSappx4nfk5SpZW8ySp3f3) |
| `2026-11-29 16:49:11 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00382 / burned 0.00019 toroSOL · NAV 1.266154 → 1.266200 | [`4PNizzoaNr2URM...`](https://solscan.io/tx/4PNizzoaNr2URMToCDbD5yeUyGXAbJ7mD235qxGhzz4aeE6QS3i6jYEGZM4nJ8ZyLfER6UakrMxa9ANuhRQKPMdW) |
| `2026-11-29 16:49:08 UTC` | `muleta:1tx-walk+anchor[-2712,-2560]` | Wave #1334 · 1.29583 -> 1.29744 · L=354B | [`4i7yV3j5agx9TW...`](https://solscan.io/tx/4i7yV3j5agx9TWTqffsMyjZZw2nX397YvbFQq4iUa7BCMUR1tsDYyjM5HXwiNeyTgDsMEZzgZaK6AYFTRjWMgvWF) |
| `2026-11-29 16:47:24 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1889 idle toroSOL -> SOL | [`4pzqu68uQyxSeo...`](https://solscan.io/tx/4pzqu68uQyxSeog6Uqu3otZNrgZyaNeNG89VuidngU5jVXVAZ1SrYXo3UNrnqUFBga6yYpFCCNo188bN9CeXVz4y) |
| `2026-11-29 16:47:21 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00385 / burned 0.00019 toroSOL · NAV 1.266108 → 1.266154 | [`36Xt5o7wnp9Hj6...`](https://solscan.io/tx/36Xt5o7wnp9Hj6YkdNESxtp7U6iocko1XmPwFH4YH7F58hQA9GowcCKyKnHivgUtvWfQj3aB9WkinHSqwqLpRyMJ) |
| `2026-11-29 16:47:18 UTC` | `muleta:1tx-walk+anchor[-2704,-2560]` | Wave #1333 · 1.29578 -> 1.29739 · L=357B | [`4KPmT8qzkojsWM...`](https://solscan.io/tx/4KPmT8qzkojsWMcjrDjcqP3oXqmbfntLVH5mVPkgQesE8D2u4nHqWbR4Md1zupcY8eSGT3Kg7J3uMgtb7b6msThb) |
| `2026-11-29 16:46:14 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 360B→499B · recycled 0.191 toroSOL -> +0.24 SOL | [`5G5BQydx8knfmp...`](https://solscan.io/tx/5G5BQydx8knfmpkWqycDhG8TDwa4NAPM6CYGY8WzD7nmwLYv9LedMzRjaFcYWn7yW6DXPYrQcVE93fw6d4wcxnG8) |
| `2026-11-29 16:46:11 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00389 / burned 0.00019 toroSOL · NAV 1.266061 → 1.266108 | [`2f8qbhoWNYWQPV...`](https://solscan.io/tx/2f8qbhoWNYWQPV3DLfApXDNxfQCUPRZndPAm4GtViWbXepQ5o8SmCiRZDABf6XFcS1i9vpK7D23okMQJpxKLLt6N) |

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
