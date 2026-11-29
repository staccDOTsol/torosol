# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475540455`** (`2026-11-29T23:18:24.246Z`).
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
| **On-Chain NAV Floor** | **`1.318749 SOL / toroSOL`** (**`+31.87%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.850819 SOL` (`0.4328 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.430471452 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.711527 toroSOL` |
| **Total Permanently Burned** | **`1.5577 toroSOL`** (`1.4707` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`78.8%`) · Epoch `1101` in `~10.2h` |
| **Matador Arb Engine** | `1844 waves · 1817 sniped / 19 unsniped (99% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.349648 SOL` (`+2.34%` vs NAV) | `0.2271 SOL / 1.0565 toroSOL` | `593.4B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 23:18:23 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00627 / burned 0.00031 toroSOL · NAV 1.318687 → 1.318749 | [`4ka1ModBPvzmd5...`](https://solscan.io/tx/4ka1ModBPvzmd5PWCiFTcU6C2GA3sCbSjf1H1r8r9ZrjqJxnZL2mKPK2XNNeoYz5vVZ13f6B5AsdzkLqG4bYjvCQ) |
| `2026-11-29 23:18:19 UTC` | `muleta:1tx-walk+anchor[-3040,-2992]` | Wave #1844 · 1.34958 -> 1.35127 · L=593B | [`4tPXQQ1erCK8fF...`](https://solscan.io/tx/4tPXQQ1erCK8fFM5XVk6Bun85R43yAJrdG4FzPUcP5JeMCBjZiEfie224AadpCgtGr7biN72w6SSS8BYddd8WE8c) |
| `2026-11-29 23:18:00 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 609B→1807B · recycled 0.125 toroSOL -> +0.16 SOL | [`4zrfgcNegfkeiD...`](https://solscan.io/tx/4zrfgcNegfkeiDDSK1B8RQDbM49Mdfsn5ESnoXHYMMwpjuDLh113PVK3uQZKpA7xys6KnrX3qy2RtwRkK85LMmnN) |
| `2026-11-29 23:17:57 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1912 idle toroSOL -> SOL | [`4KKnc7R6YTvT4d...`](https://solscan.io/tx/4KKnc7R6YTvT4dLhT8ZFYm91bMwUEX3nV6PCk74JkuTQh5WKRA9hVvKrBw5iv19TKwkRKvcBidgM37LeJeTiNXE9) |
| `2026-11-29 23:17:54 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00644 / burned 0.00032 toroSOL · NAV 1.318624 → 1.318687 | [`4iBE3wK7vC7TwX...`](https://solscan.io/tx/4iBE3wK7vC7TwXTgastTjjSZuHxA2v5hxbQpseuLfq8887waPCyPMCrTiB74gto5Pdc96WD39xE2Gc5HxrFsVjU7) |
| `2026-11-29 23:17:50 UTC` | `muleta:1tx-walk+anchor[-3056,-2992]` | Wave #1843 · 1.34952 -> 1.35120 · L=609B | [`4QkjFxv89JyFN9...`](https://solscan.io/tx/4QkjFxv89JyFN9Bg4S8V2bM3XKKEHud9tha6JRoNfxJaydvf3ZZi7djZCZ9yJZYjZEZsi95YPqeuHfJ7zNCXJZdy) |
| `2026-11-29 23:17:33 UTC` | `collect:lp+proto(est=0.00771)` | collect:lp+proto(est=0.00771) | [`3Bo4hR2sGWR7bg...`](https://solscan.io/tx/3Bo4hR2sGWR7bgqRTyDvezMYLWfDmGoq9x8wvW6LCC7W9KHQTg8dycEv6iit5NHr1Shry8Tz1XUjtV3cYLUi1LWS) |
| `2026-11-29 23:17:21 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.3247 idle toroSOL -> SOL | [`44Eyh67UL8v6MJ...`](https://solscan.io/tx/44Eyh67UL8v6MJQ5WQyZm8v8m8AqbAsJhkmsuEbujwJ6canMktf3nhrfVb48MiSDQFZwe1zhKNoJMWmo7LFvf1FM) |
| `2026-11-29 23:17:18 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00662 / burned 0.00033 toroSOL · NAV 1.318559 → 1.318624 | [`QaUMGGJgC1dtb6...`](https://solscan.io/tx/QaUMGGJgC1dtb6GemkVX3XS1itPbcqPbKrTXBxKm5LZhKG8skPmY7D4DNZnPaJzkXaQrw8jizYxutWEgeR4Yd6F) |
| `2026-11-29 23:17:14 UTC` | `muleta:1tx-walk+anchor[-3048,-2992]` | Wave #1842 · 1.34945 -> 1.35114 · L=627B | [`2kRfU5NucZGkU7...`](https://solscan.io/tx/2kRfU5NucZGkU7dQGweEpM3AfF2TevJiHY4fUeSFNEa5a6yCiiaAxe515V3oWbavWu58Kcmztw3K8zRndetdjCeh) |
| `2026-11-29 23:16:47 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.3346 idle toroSOL -> SOL | [`66yZRRRVvRozXk...`](https://solscan.io/tx/66yZRRRVvRozXk3TVY47UwfXDnWUDXkBGSeoZffNKv8sWqAMcfRKhNNwJeUMUJyXWQhCVzuyQRymogHgPXc8yC9U) |
| `2026-11-29 23:16:43 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00682 / burned 0.00034 toroSOL · NAV 1.318493 → 1.318559 | [`AkBxYtR4ZugpPS...`](https://solscan.io/tx/AkBxYtR4ZugpPSNXMSLu77diMdhAsfD2CvBTG3xJmdofdhg4BNdDacix9FC73cJVZa1HQmJiy63izgnRkfmkZsu) |
| `2026-11-29 23:16:40 UTC` | `muleta:1tx-walk+anchor[-3040,-2992]` | Wave #1841 · 1.34938 -> 1.35107 · L=646B | [`KpC3CENbLKvKx5...`](https://solscan.io/tx/KpC3CENbLKvKx5QaicZsAGcxAKG9ze6UcvzU3E9XcVadNFR8zjPyD5CbgB9UAjcvkaXq9iEFduspVuiiSdaMLNc) |
| `2026-11-29 23:16:12 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 666B→2066B · recycled 0.345 toroSOL -> +0.45 SOL | [`2E643xG68RpnaA...`](https://solscan.io/tx/2E643xG68RpnaAmPwKHhJpYkPAbHTU4zSpfwjwS9dTewXY5WCyAowq116GTG6c4kGBB7Ux5tC6jUVY6cCGMBVmvG) |
| `2026-11-29 23:16:09 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00703 / burned 0.00035 toroSOL · NAV 1.318424 → 1.318493 | [`3nh7eLsj3ouwSE...`](https://solscan.io/tx/3nh7eLsj3ouwSEuYTfwUWGWmTDgRKNN7AHVKgU9RwpZVciSyraB2GwwkcZxFhhj4Qs7F3NjX21VriSxqoAJuTiYD) |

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
