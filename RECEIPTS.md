# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475483314`** (`2026-11-29T19:54:37.908Z`).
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
| **On-Chain NAV Floor** | **`1.281245 SOL / toroSOL`** (**`+28.12%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.165899 SOL` (`0.7512 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.748883981 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.592916 toroSOL` |
| **Total Permanently Burned** | **`1.3746 toroSOL`** (`1.2876` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`65.6%`) · Epoch `1101` in `~16.5h` |
| **Matador Arb Engine** | `1519 waves · 1492 sniped / 19 unsniped (98.7% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.311188 SOL` (`+2.34%` vs NAV) | `0.3485 SOL / 2.0635 toroSOL` | `1112.5B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 19:54:15 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01192 / burned 0.00060 toroSOL · NAV 1.281109 → 1.281245 | [`3i5WGk6BEALQfW...`](https://solscan.io/tx/3i5WGk6BEALQfWNSHNBDdsCcT5JFbYvTadyotcorwMzSCyjp2B1kTj1jG7yPfoRwq3qULwmPLrzMp8FSgSD3iiR5) |
| `2026-11-29 19:54:11 UTC` | `muleta:1tx-walk+anchor[-2752,-2704]` | Wave #1519 · 1.31104 -> 1.31276 · L=1112B | [`PSmNpY6uJRwt95...`](https://solscan.io/tx/PSmNpY6uJRwt95nPYLMkwUaC9HHLsk1VZ9NCWgW9GmW4UVYzhDE4To24eaBdxvsZb2oFja2ziyBb3r7PzGkuw11) |
| `2026-11-29 19:53:52 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1227B→2904B · recycled 0.397 toroSOL -> +0.51 SOL | [`4Ct3nXbgqCvqoM...`](https://solscan.io/tx/4Ct3nXbgqCvqoMpqgAJjFatqruEiCXxMhyLKukRk1pJjYR7DZqrVjM65fxrhazazyyHmk6MaEpbVxydgsmfUBw2p) |
| `2026-11-29 19:53:49 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2479 idle toroSOL -> SOL | [`569T7ezCFWQFT1...`](https://solscan.io/tx/569T7ezCFWQFT1NSNfFeSVUkGhvN4c9EFFRnqdGaa6xz7GxgFXHNdwADga3DV9bvsRSi2dPufXEpGoJbob1TG8t5) |
| `2026-11-29 19:53:46 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01315 / burned 0.00066 toroSOL · NAV 1.280960 → 1.281109 | [`23AC8ifVnreLWi...`](https://solscan.io/tx/23AC8ifVnreLWim7txdxvDMtahQthBX5AydFxKXbaTcRwTp1BnxWax8ornfDXPqNLeWszfmzzXWVHBPVcW1scZAj) |
| `2026-11-29 19:53:41 UTC` | `muleta:1tx-walk+anchor[-2744,-2704]` | Wave #1518 · 1.31093 -> 1.31261 · L=1227B | [`NSMbRtL8sZMXwn...`](https://solscan.io/tx/NSMbRtL8sZMXwnZApBZo1thD1kVYNpVx2WSvmsS16YbvWjqvWg9qPWx2NwftGiw8G86DnwQMbrxb56w2kJBynLg) |
| `2026-11-29 19:53:14 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4482 idle toroSOL -> SOL | [`jmPvwDEVpNH5Lx...`](https://solscan.io/tx/jmPvwDEVpNH5LxghT7Mm7ZuezNcyd11z63AMNzu6qM5kfxfhReXab64LBdSepyzpATYFKwCev2fCSMuRR24zgkR) |
| `2026-11-29 19:53:09 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00914 / burned 0.00046 toroSOL · NAV 1.280853 → 1.280960 | [`4o3PV9rz9KNbEm...`](https://solscan.io/tx/4o3PV9rz9KNbEmbST4Ev1Hv748crcS3JGQhWq3arw2m1VYQV1yv6w8rWoswFnAogEeAuRHxguzVastmBt65DL4xh) |
| `2026-11-29 19:53:06 UTC` | `muleta:1tx-walk+anchor[-2744,-2696]` | Wave #1517 · 1.31082 -> 1.31250 · L=853B | [`9jY5QwjotnYceg...`](https://solscan.io/tx/9jY5QwjotnYcegHCVhWhWLRnsYn3ttLE3dd7MMj4UHP27FLg4fhuLxJjHychNbDwkBxvSYGioLnqcZSERh44bK4) |
| `2026-11-29 19:52:38 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 853B→1873B · recycled 0.467 toroSOL -> +0.60 SOL | [`66LBk5CHz7e3eg...`](https://solscan.io/tx/66LBk5CHz7e3egeVBQz9H1uYE6fhoFDzK2ZEq7MauoWHz8g2NdJDjzvqLgRBP2g4NUVV4tugmeHum51Y7Kq1vpRp) |
| `2026-11-29 19:52:35 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00913 / burned 0.00046 toroSOL · NAV 1.280746 → 1.280853 | [`k9SEEqGxv24DhV...`](https://solscan.io/tx/k9SEEqGxv24DhV3XjRPa8Nrfaq4Mmc5qgQ74hHmvj4zAqrhCqAQiRGBDjpwQoeEYrjjj8mNtRHgbEhVv3tzheAN) |
| `2026-11-29 19:52:31 UTC` | `muleta:1tx-walk+anchor[-2760,-2696]` | Wave #1516 · 1.31070 -> 1.31239 · L=853B | [`5XMwekHaMsqsmz...`](https://solscan.io/tx/5XMwekHaMsqsmzoyjh2rFMv8UN43C33N7jbTM9Eee5CqixkkVUZE5pKXcxFiUYcbGGDa9G8Gy1r7W49ybpcj6z9e) |
| `2026-11-29 19:52:12 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4658 idle toroSOL -> SOL | [`2fCFEX1As4WGW3...`](https://solscan.io/tx/2fCFEX1As4WGW3ZZbF1kjEe1M6Wr5VQ9C41kEKaVQL9Tz5a4ePAEUrcEBQHVi47UjcBxx3NAYf3LLBPTyVi7q4vQ) |
| `2026-11-29 19:52:01 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00989 / burned 0.00049 toroSOL · NAV 1.280631 → 1.280746 | [`sdcgVLSHwvmoZy...`](https://solscan.io/tx/sdcgVLSHwvmoZyKa6FZ73JtL4J1syS8FvqTpEPkZrjHCn2HPYxcYumdgUyPnWDRnsBXBLknEmYq3MGvGLPA2q81) |
| `2026-11-29 19:51:57 UTC` | `muleta:1tx-walk+anchor[-2744,-2696]` | Wave #1515 · 1.31058 -> 1.31227 · L=922B | [`35Ao3BeQG9XSbf...`](https://solscan.io/tx/35Ao3BeQG9XSbfrkKx64AsgpvweYf5zutSZf7UEWMgARiEJK1XiEGYZnYSZXb4ALjZEC1aNiZasNKhZszKvDKoDe) |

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
