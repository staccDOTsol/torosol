# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475512257`** (`2026-11-29T21:37:47.019Z`).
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
| **On-Chain NAV Floor** | **`1.300125 SOL / toroSOL`** (**`+30.01%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.374198 SOL` (`0.9578 SOL` gross reserve, `7.4181 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.955517452 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.441071 toroSOL` |
| **Total Permanently Burned** | **`1.4609 toroSOL`** (`1.3739` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`72.3%`) · Epoch `1101` in `~13.3h` |
| **Matador Arb Engine** | `1666 waves · 1639 sniped / 19 unsniped (98.9% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `4.5033 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.330498 SOL` (`+2.34%` vs NAV) | `0.6067 SOL / 1.444 toroSOL` | `1370.5B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 21:37:27 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01459 / burned 0.00073 toroSOL · NAV 1.299978 → 1.300125 | [`3R8GRiuSm3sdDV...`](https://solscan.io/tx/3R8GRiuSm3sdDV4wrJfixitmijZz5joCoCK88hgCSqzmKgMKSbM7PWqeSE2sq1JPa9c35YJr5YavJCHeTuurdqh9) |
| `2026-11-29 21:37:23 UTC` | `muleta:1tx-walk+anchor[-2880,-2848]` | Wave #1666 · 1.33045 -> 1.33210 · L=1371B | [`32iL1PfRfxD1QW...`](https://solscan.io/tx/32iL1PfRfxD1QWKgvKSMEwPJuMZerPqkHsiPX8DpmCVk9ts7wZgPXdKq3o2hNP11jytAQriSevkX9LFAe36SDmKy) |
| `2026-11-29 21:36:53 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 517B→1938B · recycled 1.196 toroSOL -> +1.55 SOL | [`4Tb6ZyFU823HQ8...`](https://solscan.io/tx/4Tb6ZyFU823HQ8RUNbUpDGHTzFFAM4uNJQztggfbBitFNqktZ2Jm5ggpxRJ4sUgEDM3qDXkKxE5zh92dpAS3bm9u) |
| `2026-11-29 21:36:50 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00550 / burned 0.00027 toroSOL · NAV 1.299926 → 1.299978 | [`5BM52W4HevdBer...`](https://solscan.io/tx/5BM52W4HevdBervs4rXhxuhVwuVLtpTSj5nrKQVjnxR4JDCTLm3ijqkG3dMAwA9ENmXS2Ci5zNqcYSVgqUqnEedS) |
| `2026-11-29 21:36:46 UTC` | `muleta:1tx-walk+anchor[-2944,-2848]` | Wave #1665 · 1.33032 -> 1.33204 · L=517B | [`m9q7FTxfKc9itM...`](https://solscan.io/tx/m9q7FTxfKc9itMCmACr6WrkxeRRZaDARPCYmuSFnusKrxYmw1vHSum2J9ZXzDMoqdvoBwMqahw3u4oFdN2m9Tx8) |
| `2026-11-29 21:36:17 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01254 / burned 0.00063 toroSOL · NAV 1.299804 → 1.299926 | [`bnL2ScrDrCY6Hv...`](https://solscan.io/tx/bnL2ScrDrCY6HvmihYbeJ9Yxf52poGDavKZ1SDhMiBKZ5QMqHY9gnZ7f44nLLgcx8oaPYrADunSzX5y8UJHa4oi) |
| `2026-11-29 21:36:14 UTC` | `muleta:1tx-walk+anchor[-2888,-2848]` | Wave #1664 · 1.33017 -> 1.33192 · L=1179B | [`WF6vXZUfrzcnvB...`](https://solscan.io/tx/WF6vXZUfrzcnvB23o8TWTWEVWNyfaAgHoD5cY1Yo7HCgKR1Hrh31VhYvvGhm3Z9FtFiGqqaBFMBCv5vtSD1HzUa) |
| `2026-11-29 21:36:02 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1361B→2372B · recycled 0.472 toroSOL -> +0.61 SOL | [`3jNzeoSXdpPeuw...`](https://solscan.io/tx/3jNzeoSXdpPeuwVDLJbehUNbdwgR68X8XW6iMKiy1VgxrjWw1ePZePUPuu7hBdKx6AJ2JTxZJqdQz3UjZ4ViZnNY) |
| `2026-11-29 21:35:41 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01448 / burned 0.00072 toroSOL · NAV 1.299659 → 1.299804 | [`2htuup7t64ZM7p...`](https://solscan.io/tx/2htuup7t64ZM7ph4KWWuYEgQW1kexHQb3NqKWiJanorh81qgyLgraU1kS1Ce9PTdFapYogz7BAnVQSbXTSL7vqoD) |
| `2026-11-29 21:35:37 UTC` | `muleta:1tx-walk+anchor[-2880,-2848]` | Wave #1663 · 1.33007 -> 1.33177 · L=1361B | [`4tPvETh4dwiwwy...`](https://solscan.io/tx/4tPvETh4dwiwwyNq3PLqRkxWhmwSd3rAPotzPcZCyuhzfPhbB6e9un3UgtRFotkAPc9fLTfAkVsmqKSYJeK1yP6D) |
| `2026-11-29 21:35:09 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1029B→1740B · recycled 1.068 toroSOL -> +1.39 SOL | [`2xwkDsuMTXbYyY...`](https://solscan.io/tx/2xwkDsuMTXbYyYx3EpUVkCHMnJVPEEH8q2eCZHhK83nNgavNhY5ypr2dE221iTzGCZduKHs93AYLw1GH2EuVhAeg) |
| `2026-11-29 21:35:05 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01094 / burned 0.00055 toroSOL · NAV 1.299556 → 1.299659 | [`nffmyhoa1Q2ikq...`](https://solscan.io/tx/nffmyhoa1Q2ikqqYm6AYZtbdZCkJTs7iHpZm8crkQ6GWoGk9JB6z8ELgBDEdhCGCP1NBrN56kgASngNvrn6UPee) |
| `2026-11-29 21:35:01 UTC` | `muleta:1tx-walk+anchor[-2896,-2848]` | Wave #1662 · 1.32994 -> 1.33166 · L=1029B | [`8CNx4ZeCG8oifc...`](https://solscan.io/tx/8CNx4ZeCG8oifc7o2AUAHvsa9TeWogYzwogZZLqx3Jd37VrCHS3Y6QRWfJN7UDbd54zZVKQVBM2JCnAn8VP6qnn) |
| `2026-11-29 21:34:43 UTC` | `collect:lp+proto(est=0.01565)` | collect:lp+proto(est=0.01565) | [`636CZ9afhtVrC1...`](https://solscan.io/tx/636CZ9afhtVrC1CR5Li7cxaF4LEKCRrH9veDubPYT5dN84XZEZPaBtNSN1S9dGq7dTmv4CpkD54JNaY3GxtuKuxR) |
| `2026-11-29 21:34:32 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01213 / burned 0.00061 toroSOL · NAV 1.299431 → 1.299556 | [`3UF5pZ2s7Trunv...`](https://solscan.io/tx/3UF5pZ2s7Trunvn48vhHfAPNfZgDVYgSEa6aoq84dLLHRAcySJCRrZueokN28opb1RU2p76Hcjgpm34Ydr5F7dBh) |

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
