# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475552403`** (`2026-11-30T00:00:54.302Z`).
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
| **On-Chain NAV Floor** | **`1.322540 SOL / toroSOL`** (**`+32.25%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.445347 SOL` (`0.0273 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.025000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.385703 toroSOL` |
| **Total Permanently Burned** | **`1.5768 toroSOL`** (`1.4898` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`81.6%`) · Epoch `1101` in `~8.8h` |
| **Matador Arb Engine** | `1917 waves · 1890 sniped / 19 unsniped (99% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.353549 SOL` (`+2.34%` vs NAV) | `0.2522 SOL / 1.2428 toroSOL` | `378.5B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 00:00:31 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1960 idle toroSOL -> SOL | [`ByE2ZvBfZaXi2d...`](https://solscan.io/tx/ByE2ZvBfZaXi2dVXA9Lo1Kkji1poctWoKiuqPqnfkad2WTEUxRprmtA8A4s1H9Ecuv6vow8z1K41vsz6NY9NoHE) |
| `2026-11-30 00:00:27 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00400 / burned 0.00020 toroSOL · NAV 1.322500 → 1.322540 | [`2umAo1uRHo1Bge...`](https://solscan.io/tx/2umAo1uRHo1BgeQ9wfWFwQrLnr1zxiepRDVRtBaoNrPq4t5qPkqqawcu5Sgcit25ge5LZ8mn6sswgPfpM1nK7VT4) |
| `2026-11-30 00:00:24 UTC` | `muleta:1tx-walk+anchor[-3104,-3016]` | Wave #1917 · 1.35351 -> 1.35517 · L=379B | [`5ADKnsQwjcGNf8...`](https://solscan.io/tx/5ADKnsQwjcGNf8bJNUNaETpQb41VCffRn2yqMi9yNY7SrSv3syyrgKRyc6UPgNXkYqQBcSdrV8iE5Bax7voSqu8R) |
| `2026-11-29 23:59:56 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1983 idle toroSOL -> SOL | [`2h3vL7mt8ahgQH...`](https://solscan.io/tx/2h3vL7mt8ahgQHvrovG44SEYJuTifA3pc8czXPA1VdW2zCDQDEvt3Lxwguk3h8oj7cSnYGpYZ1t47Jd9ikrhykXQ) |
| `2026-11-29 23:59:52 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00404 / burned 0.00020 toroSOL · NAV 1.322459 → 1.322500 | [`TkRPBmy844fBfE...`](https://solscan.io/tx/TkRPBmy844fBfEvUKutpqBKFq4a9FKcabJRdCBfaveVTiEAD1XvaDEmCLiBwaU9RgF6233mXW3n5xtktd4kdNiT) |
| `2026-11-29 23:59:48 UTC` | `muleta:1tx-walk+anchor[-3096,-3016]` | Wave #1916 · 1.35347 -> 1.35513 · L=384B | [`4EPptBgsBt1orC...`](https://solscan.io/tx/4EPptBgsBt1orCSYicHNioiSxUDroQ3EubYouhJRpHnhv4ZUmu9h3GjJxC9egdufYHbWoadQzFNe1cZktGzYaQ4h) |
| `2026-11-29 23:59:20 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 389B→817B · recycled 0.201 toroSOL -> +0.27 SOL | [`TqjxJFaEL9FVBY...`](https://solscan.io/tx/TqjxJFaEL9FVBYjMBhSSPpWLbqxTnyFhQQ6QyBMk9az9asqd9D576AHikqsGR72rBqV1YAZgwcFZKuvP9orPJwj) |
| `2026-11-29 23:59:17 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00410 / burned 0.00021 toroSOL · NAV 1.322418 → 1.322459 | [`2Avbkroqf5Gk5w...`](https://solscan.io/tx/2Avbkroqf5Gk5wWgGnj3HQXVUPHhUgrCsuhjs38F649z2RKetPcJAmTUFHFgyn9AMkJq2ADUxjBjZ7A3gNETnPLY) |
| `2026-11-29 23:59:13 UTC` | `muleta:1tx-walk+anchor[-3112,-3016]` | Wave #1915 · 1.35342 -> 1.35509 · L=389B | [`2kHMg98Q7sht2A...`](https://solscan.io/tx/2kHMg98Q7sht2Ate6iTvT1btpW1CDRrrm7JADPUSeEmUXEMJ4TUXMjXr1yKEqwtmEn55WAoCRsSAVJPPQEzxJR6E) |
| `2026-11-29 23:58:55 UTC` | `collect:lp+proto(est=0.00577)` | collect:lp+proto(est=0.00577) | [`2BnuhsfmeGvfgg...`](https://solscan.io/tx/2BnuhsfmeGvfggbE7dXWvhW4LUS7d6UiMbSYJi14K2sJfGhmn4oLkixXnUJuBCBS8DybQKvMe3JsUDxFFBxYnaRT) |
| `2026-11-29 23:58:51 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2042 idle toroSOL -> SOL | [`4fwCwtn35BSRcs...`](https://solscan.io/tx/4fwCwtn35BSRcsLdVhG7yxEW5i6CTpshgsVp5LgHvB8JcV7HF8qUcQWQiVg61VYaPBGPHLNXSfLm3f1JhtwnercQ) |
| `2026-11-29 23:58:47 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00416 / burned 0.00021 toroSOL · NAV 1.322376 → 1.322418 | [`3KGNgGUBqJoYQ9...`](https://solscan.io/tx/3KGNgGUBqJoYQ9v1d51vAry7J2DbLhs51QSnEKyQHK1gMmJoVCtUytUXiyakSdamuPNkccLUv5pSuHRbsJgjiu9z) |
| `2026-11-29 23:58:43 UTC` | `muleta:1tx-walk+anchor[-3104,-3016]` | Wave #1914 · 1.35338 -> 1.35505 · L=395B | [`5DXFhAzXATQa12...`](https://solscan.io/tx/5DXFhAzXATQa12mYZ1jod8gKyEmcLheSQCcmGTQePSgfwqCruC5r4NYJc42do6SFx1xKtQPHpQX2bTt5zVvhVi4H) |
| `2026-11-29 23:58:15 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2077 idle toroSOL -> SOL | [`2GZ7WsikegWCpU...`](https://solscan.io/tx/2GZ7WsikegWCpUAgpsoCknmpLE7QBGfJQJ6RbVYunP6cKnCDfiwTATtDctfTESuhUbd6j9gt61BxZpsCsR9CUDwq) |
| `2026-11-29 23:58:12 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00423 / burned 0.00021 toroSOL · NAV 1.322334 → 1.322376 | [`3DKLqxhRcxg2Pc...`](https://solscan.io/tx/3DKLqxhRcxg2PcvU5rHUL7rfXaT61YxRMEdVBk6u6qD8JtAuoC12ZGhU7H7yEV2K9raVTHA4tLz4iaqk2kd8ydY6) |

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
