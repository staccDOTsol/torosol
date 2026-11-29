# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475409122`** (`2026-11-29T15:29:57.915Z`).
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
| **On-Chain NAV Floor** | **`1.264976 SOL / toroSOL`** (**`+26.50%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `6.482695 SOL` (`0.0680 SOL` instant ReserveStake + `6.4164 SOL` Helius 0% staked) |
| **Circulating Supply** | `5.124758 toroSOL` |
| **Total Permanently Burned** | **`1.3050 toroSOL`** (`1.2180` keeper + `0.0870` init) |
| **Epoch & Helius Yield ETA** | Epoch `1100` (`48.4%`) · Epoch `1101` in `~24.8h` |
| **Matador Arb Engine** | `1302 waves · 1275 sniped / 19 unsniped (98.5% all-time)` |

### Native Helius 0% Validator Stake Accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| Holosol 0% (`MJnfCZPZ...`) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Dual Concentrated Orca Whirlpools

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.286716 SOL` (`+1.72%` vs NAV) | `0.0212 SOL / 1.8471 toroSOL` | `353.4B` | `0.30%` (`25%` proto rake) |
| **USDC / toroSOL** (`ts=64`) | [`undefined`](https://www.geckoterminal.com/solana/pools/undefined) | `$n/a` (SOL `$n/a`) | `$n/a USDC / n/a toroSOL` | `n/a` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 15:29:35 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00629 / burned 0.00031 toroSOL · NAV 1.264898 → 1.264976 | [`5FgLoyvNqNgPdx...`](https://solscan.io/tx/5FgLoyvNqNgPdxTjYCWFTCWBmUP5o6QbcErRa3bb12giQE3WWsYmqFpMgsMRVbftrBRU3uKTnBsufsLKsfpPLK2M) |
| `2026-11-29 15:29:22 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01271 / burned 0.00064 toroSOL · NAV 1.264742 → 1.264898 | [`5t3ndQ78e2zgT1...`](https://solscan.io/tx/5t3ndQ78e2zgT1Xdr43uSvdpufgWroYDouH1DUUwK2TSnp1CPcRLUYhMPBwoL2wqQLzp9FdoKemUt8qkE2sCXwzX) |
| `2026-11-29 15:27:59 UTC` | `collect:lp+proto(est=0.00103)` | collect:lp+proto(est=0.00103) | [`pLuuZgAFuFZAYH...`](https://solscan.io/tx/pLuuZgAFuFZAYHmQjmLH5afYTNjhRdKKE4bj4zBRbpTHYsSuPZSr9eS9oL4NCd9d5Z2GQ7Gb1Y4kLUKjr2FkSh1) |
| `2026-11-29 15:27:56 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00698 / burned 0.00035 toroSOL · NAV 1.264673 → 1.264742 | [`2x1T7dFnQNRwod...`](https://solscan.io/tx/2x1T7dFnQNRwodU8iRWfhQLNTr1crVCMDz6rqFHuba8suK1fQ6W5n6XX9VrEiH1CnntkzRTida6PzCT9whQC5bCG) |
| `2026-11-29 15:27:53 UTC` | `muleta:1tx-walk+anchor[-2640,-2520]` | Wave #1302 · 1.28868 -> 1.29721 · L=353B | [`3siJMKjRd31A3j...`](https://solscan.io/tx/3siJMKjRd31A3jwd21CV2FDtWZn9GkhiATP47CwdLaxeYoDMGwA968Fkvjj6oRQn5ZY3DeKVUb2qpZ5rfjJQ3o8Z) |
| `2026-11-29 15:27:49 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01235 / burned 0.00062 toroSOL · NAV 1.264544 → 1.264673 | [`4b3nYbe8HjAaKm...`](https://solscan.io/tx/4b3nYbe8HjAaKm1tddu63qQmBaoWAovA9A7UUWWwNJJAtbAgeikY12aphNL7uu1yTPbgkwtoqinsWb6eTMz49vso) |
| `2026-11-28 15:23:41 UTC` | `collect:lp+proto(est=0.00116)` | collect:lp+proto(est=0.00116) | [`5qkzXkX9xW42Bb...`](https://solscan.io/tx/5qkzXkX9xW42BbqCZrYSuvXNwAUiZkBxNd7YNKE8HG59qAeD2KZpTZrYGmxKR5kfj4SVSEyoahppAVDtgpgy59KH) |
| `2026-11-28 15:22:29 UTC` | `muleta:bot-wakeup-ping-2` | 1-TX atomic walk+anchor | [`eCbwdWV2gC7NdP...`](https://solscan.io/tx/eCbwdWV2gC7NdPJU67reGG7wjNdNk9peXp2Jj5EZtq2GGRNcJzsxajv1An2L7aPVEhaESrBEy86qNa7u8DDE6QG) |
| `2026-11-28 15:22:12 UTC` | `muleta:bot-wakeup-ping-1` | 1-TX atomic walk+anchor | [`2mu3jrhz3GjoRN...`](https://solscan.io/tx/2mu3jrhz3GjoRNAw9JZrzT3PWwz3BmZLYQYhoiMDJFcxk3TCsV945b3r36vzoAGq8pREdbVRVeapxwz9ra6HbgFu) |
| `2026-11-28 15:22:07 UTC` | `muleta:1tx-walk+anchor[-8736,-2464]` | 1-TX atomic walk+anchor | [`3AQBBAsUTpEBNj...`](https://solscan.io/tx/3AQBBAsUTpEBNjcQ2DiamSSBzTaRMmWrXuvdshVroWpL14oWfLbu1TB9QtZjXVVLucaBQ7iiypbDkKqdjERLZyyA) |
| `2026-11-28 15:22:06 UTC` | `muleta:init-dyn-tick-arrays` | Wave #1301 · 1.28619 -> 1.28861 · L=5B | [`3qXA8961o6SykX...`](https://solscan.io/tx/3qXA8961o6SykXCAuNnc1cjD9XwFiqFpLjWSFtoPG6sJnNPGj5eioYyc9hg7KoPhioCL5BccsifjDdYYhLb4tgFr) |
| `2026-11-28 15:19:53 UTC` | `muleta:1tx-walk+anchor[-6888,-2464]` | Wave #1300 · 1.28765 -> 1.28874 · L=6B | [`RfY76hLx6tHe1F...`](https://solscan.io/tx/RfY76hLx6tHe1FvGckrVCZr7uYmkpRaqLSBqJ1e6pWnx4qxiwZhE8TawRkkkDVER8PrwVvf7yWL861B6C2HdcRm) |
| `2026-11-28 15:19:50 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00709 / burned 0.00035 toroSOL · NAV 1.256596 → 1.256661 | [`5F7nR2LSa8ycm5...`](https://solscan.io/tx/5F7nR2LSa8ycm5X5P6qnxM15VTrCKP2pFvtUzggr1uhoWurHhWrNx87Z9mwZ6Ft1Qc4Kf7jN313yYibBKjDvFuhj) |
| `2026-11-28 13:28:30 UTC` | `muleta:bot-wakeup-ping-2` | 1-TX atomic walk+anchor | [`3FHnJ2rFUbTqTi...`](https://solscan.io/tx/3FHnJ2rFUbTqTiUqznRLfECVaWc4DJxL4s5EvohD5UazXRnLVGBUJQ6moAmzoqeDUyYuced8iqu4Ge31ri3iK429) |
| `2026-11-28 13:28:14 UTC` | `muleta:bot-wakeup-ping-1` | 1-TX atomic walk+anchor | [`sgmUegLBz4WLsv...`](https://solscan.io/tx/sgmUegLBz4WLsvSgweR6UVnwCrLhqEQA1bBerd6sQoynUerrTgwdzg9DBdLxTjE1fUrdZ19jpW1HKqbaBkCUdhW) |

---

## 5. Verify Independently in 5 Seconds (No Trust Required)

```bash
# 1. Verify Stake Pool is owned by unmodified Sanctum SP12tWFx program
solana account 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# 2. Verify Token-2022 Mint has freezeAuthority = None and mintAuthority = Sanctum PDA
spl-token display Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt --program-2022

# 3. Verify live Helius 0% stake accounts directly on-chain
solana stake-account J7AQFxiEN6nhxTuNxhk5TywUtjakt3DkGGsRG2Bg4ZMa
solana stake-account EJM8gotcWQGMtgycfec1fEc2HY5zBQui2MZD9fiMEqhS

# 4. Re-generate this exact receipt file against your own Solana RPC
bun run receipts
```
