# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475489358`** (`2026-11-29T20:16:09.634Z`).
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
| **On-Chain NAV Floor** | **`1.285645 SOL / toroSOL`** (**`+28.56%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.085394 SOL` (`0.6707 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.668379163 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.511157 toroSOL` |
| **Total Permanently Burned** | **`1.3931 toroSOL`** (`1.3061` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`67.0%`) · Epoch `1101` in `~15.8h` |
| **Matador Arb Engine** | `1556 waves · 1529 sniped / 19 unsniped (98.8% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.315706 SOL` (`+2.34%` vs NAV) | `0.4478 SOL / 1.3882 toroSOL` | `992.1B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 20:16:06 UTC` | `muleta:1tx-walk+anchor[-2776,-2736]` | Wave #1556 · 1.31564 -> 1.31728 · L=992B | [`5vvtrV8LQKFXkd...`](https://solscan.io/tx/5vvtrV8LQKFXkdB17Cu1a5tffnj3cvAy8cRiKQvFtQpJvmMq9B6kZKo6hsjiUpAGdiiTpRbCfX4CpPmSzadWqfEh) |
| `2026-11-29 20:15:38 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 544B→2665B · recycled 0.697 toroSOL -> +0.90 SOL | [`5hvYEHVemqWcHk...`](https://solscan.io/tx/5hvYEHVemqWcHk3TLgQKsBRVjs5865bDseC3HBiBiQSzYK5gtSe5HcMjfTXWwAkMtqTTUhqTArPr2HA6F2QtmppQ) |
| `2026-11-29 20:15:35 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00582 / burned 0.00029 toroSOL · NAV 1.285456 → 1.285522 | [`2wTSQtD1DTkX7o...`](https://solscan.io/tx/2wTSQtD1DTkX7ourtxt2PawTywnddNKtQqwUyvX3zQByr8nxS949NJeyzCoimZdmzERfB9CRanrN3FGEbvJf4M7Y) |
| `2026-11-29 20:15:31 UTC` | `muleta:1tx-walk+anchor[-2832,-2736]` | Wave #1555 · 1.31551 -> 1.31722 · L=544B | [`3NnPKu8fvcsdT3...`](https://solscan.io/tx/3NnPKu8fvcsdT3X7oZ4LQUr3eHfnLwcwxz66SpWrKTuVAN7LAZbfJ4PYRaYVgSQhJfypMVESXtuumzLEKtFTARUA) |
| `2026-11-29 20:15:28 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1397 idle toroSOL -> SOL | [`4X19HoFBu9DUop...`](https://solscan.io/tx/4X19HoFBu9DUopWX5jMTbMZ3fAiShN41qexEMmeNmz9dj8moX756TMoqdxbBLffokHBp9LkS1MU5YaViZeHSVfix) |
| `2026-11-29 20:15:00 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01124 / burned 0.00056 toroSOL · NAV 1.285326 → 1.285456 | [`2w8cjPqFirSDgx...`](https://solscan.io/tx/2w8cjPqFirSDgxYAzdzrDFbKKdkvMYJdihY9q7W2XrAYgnNvxQRrTJCACWeACSYAVTDnUP1Mz71LGje1wXSYMxr9) |
| `2026-11-29 20:14:56 UTC` | `muleta:1tx-walk+anchor[-2784,-2736]` | Wave #1554 · 1.31536 -> 1.31708 · L=1052B | [`hKjDPsw9Jaqs3e...`](https://solscan.io/tx/hKjDPsw9Jaqs3eTogPrLVNhDSYbV92DPJwSa3NbhjmQqgQ9PdFrjxM982SkwEDCej2LG1MjkfKDKuxvmDBjN9Hg) |
| `2026-11-29 20:14:53 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1963 idle toroSOL -> SOL | [`2fB1pYX8cXcpyr...`](https://solscan.io/tx/2fB1pYX8cXcpyr9QrNsnme8iQge7JSkK5RTNANuqTQhp4sHG9TuwbAZ8nDdyFfov3ZekWda5S3c8GzNA7R1JaspT) |
| `2026-11-29 20:14:50 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1113B→2905B · recycled 0.388 toroSOL -> +0.50 SOL | [`4ePMcgEwKk4Nxh...`](https://solscan.io/tx/4ePMcgEwKk4NxhzGCd3h5p5XY3uSYD5beyzkQoWPpS7BTXUiGvun7Do4QyFpnqZ1fu2FTXTEwMsYgG6b4GCo4Rd7) |
| `2026-11-29 20:14:23 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01191 / burned 0.00060 toroSOL · NAV 1.285189 → 1.285326 | [`NSTHE8CRmkwgqE...`](https://solscan.io/tx/NSTHE8CRmkwgqEX2sj8j3WowzQ933gG2PnerwzPE1snLvq2J8d533TxQYXBfcwyjFAF7cSwzuNsyQcJQChFs8Em) |
| `2026-11-29 20:14:19 UTC` | `muleta:1tx-walk+anchor[-2784,-2736]` | Wave #1553 · 1.31521 -> 1.31694 · L=1113B | [`4Vc1gAnrjdAYFH...`](https://solscan.io/tx/4Vc1gAnrjdAYFHYwvv43SNtr4BTYZ63gWpbhWzVj7i39AoPbUjeAg8mJyk53hHdj8ZMqCwofhH5x4BSeSsDg9juh) |
| `2026-11-29 20:14:00 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1226B→2868B · recycled 0.416 toroSOL -> +0.54 SOL | [`311Ltw7Uf2HC8i...`](https://solscan.io/tx/311Ltw7Uf2HC8iBURnpApgeabHxnUJzJbjXRKo9RKoq5kmjafHyBrHbCsRoyAgrGuSqrnnZ7GqWZZtCjWymKdSSM) |
| `2026-11-29 20:13:57 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2277 idle toroSOL -> SOL | [`59Py93XmVQw9v3...`](https://solscan.io/tx/59Py93XmVQw9v3cJ5E1QaRbfnBSAQMBrZW7yZ1D7zF8iAFPmLiMoC3bTQKwVkaBYRZNks6VLzYgRHeKhy5xMYWeM) |
| `2026-11-29 20:13:54 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01313 / burned 0.00066 toroSOL · NAV 1.285039 → 1.285189 | [`27a5oFyCry9QJa...`](https://solscan.io/tx/27a5oFyCry9QJaf2D9yDZp1mzQbnnyNsvGdCRacJT9m5onUYsL6zsARBU3Q7TSuvc6GD1pcn7L8cyWoxYd19Akoi) |
| `2026-11-29 20:13:50 UTC` | `muleta:1tx-walk+anchor[-2776,-2736]` | Wave #1552 · 1.31510 -> 1.31679 · L=1226B | [`yZGw6uAX6KwpKG...`](https://solscan.io/tx/yZGw6uAX6KwpKGoBy4gYp8N8pyMfy3a57tBRPZXmfwuWHsTns9shYXmMwEczYFzJ5SXDeZXZSZfM8aBnoY8xjb3) |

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
