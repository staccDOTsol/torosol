# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475482112`** (`2026-11-29T19:50:20.143Z`).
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
| **On-Chain NAV Floor** | **`1.280320 SOL / toroSOL`** (**`+28.03%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.337160 SOL` (`0.9224 SOL` gross reserve, `6.4164 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.920145315 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `5.730725 toroSOL` |
| **Total Permanently Burned** | **`1.3706 toroSOL`** (`1.2836` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`65.3%`) · Epoch `1101` in `~16.7h` |
| **Matador Arb Engine** | `1512 waves · 1484 sniped / 19 unsniped (98.7% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `3.5017 SOL` (act epoch 1100) |

---

## 3. Dual Concentrated Orca Whirlpools

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.310378 SOL` (`+2.35%` vs NAV) | `0.2301 SOL / 2.1315 toroSOL` | `551.4B` | `0.30%` (`25%` proto rake) |
| **USDC / toroSOL** (`ts=64`) | [`undefined`](https://www.geckoterminal.com/solana/pools/undefined) | `$n/a` (SOL `$n/a`) | `$n/a USDC / n/a toroSOL` | `n/a` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 19:50:18 UTC` | `muleta:1tx-walk+anchor[-2792,-2696]` | Wave #1512 · 1.31025 -> 1.31195 · L=551B | [`5HABBbazvo2Nkc...`](https://solscan.io/tx/5HABBbazvo2NkcA3r419Dsp6MPB7EXovWz1RcZZyHES7dUDdHyd8gvkCVCvKCHwAoan26GR1fMBwmjFZyXpzYqY2) |
| `2026-11-29 19:50:15 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.1370 idle toroSOL -> SOL | [`4rRZUXvDsQptTN...`](https://solscan.io/tx/4rRZUXvDsQptTNNMeRi7sXtDBgbwcJMo66ZQ1DsbVvv63smLXgcNx9PsJuxznkt2hxpPqa8SuhBRsLM4uad824wB) |
| `2026-11-29 19:49:48 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01141 / burned 0.00057 toroSOL · NAV 1.280189 → 1.280320 | [`3YeDMxViVN8VsT...`](https://solscan.io/tx/3YeDMxViVN8VsTehzhwhwRKEoiF4UPxUi2YwXikEzadNGgJuRmc3aaAD8jFLE8XJdzwzLrnAQUsg3gNqyewtuYFx) |
| `2026-11-29 19:49:44 UTC` | `muleta:1tx-walk+anchor[-2744,-2696]` | Wave #1511 · 1.31010 -> 1.31182 · L=1065B | [`2JD5h7Uy6V3bME...`](https://solscan.io/tx/2JD5h7Uy6V3bMEvBEXfFQNgfPahqoWLJvcKRRCr686vfTXmppv1TcH51xLHctnmZz9525eK66qkKDtw4Vn2UTs2c) |
| `2026-11-29 19:49:41 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2136 idle toroSOL -> SOL | [`5Sn8ec1hhS9xcg...`](https://solscan.io/tx/5Sn8ec1hhS9xcg4zSb2APYoe8sx2kz9jFx4AsTw6oM2jjnuYpZcr37cwy6W88R8cNzLj4m2LeZz38dVuXkgjcr9V) |
| `2026-11-29 19:49:38 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1139B→2930B · recycled 0.398 toroSOL -> +0.51 SOL | [`3wTSvGGTbr9gXe...`](https://solscan.io/tx/3wTSvGGTbr9gXesJfXQ84z7ncWRmXbaNLdQwwSSEjNi38bT5ztfver36z8bfSMNd47FRFTfxJ4Nrc5fX3CiTHJPh) |
| `2026-11-29 19:49:10 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01220 / burned 0.00061 toroSOL · NAV 1.280050 → 1.280189 | [`4114HVPTz1UC7Q...`](https://solscan.io/tx/4114HVPTz1UC7QhnCB2jethzvmmpuQyTbZeVyoY9wA6pKBJ6RpiUHfrWW9MoRp6S3UdqrNTo3iUx53jFjHyw5cAJ) |
| `2026-11-29 19:49:07 UTC` | `muleta:1tx-walk+anchor[-2744,-2696]` | Wave #1510 · 1.30995 -> 1.31168 · L=1139B | [`4qT7mjgX2iDCnr...`](https://solscan.io/tx/4qT7mjgX2iDCnrpW217Jr2Z4d3EQJrBUAV5aXULNvTWZSBcnjPwtyLkMkTrcJ1RZ7eco8YD74JfYVoV4ZM2hCXJb) |
| `2026-11-29 19:48:48 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 1255B→2926B · recycled 0.438 toroSOL -> +0.56 SOL | [`bNiVLYcDZxUJJ4...`](https://solscan.io/tx/bNiVLYcDZxUJJ45pZ7RZ5AH9dFoFmCqZBjrwp9FVH1KkW1JAERW4hpQU89XYZKznR9go4P5ZVu1uHcRD7QbnNEU) |
| `2026-11-29 19:48:44 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2088 idle toroSOL -> SOL | [`2vfcFhTkjfy51q...`](https://solscan.io/tx/2vfcFhTkjfy51q3TFRCzivuUxBua4GCmcsTMg7v6BSGCmoTVUpCxMAqFrojnVLZH9Acwq3LAyJxMADNnVARC9PMr) |
| `2026-11-29 19:48:41 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01345 / burned 0.00067 toroSOL · NAV 1.279898 → 1.280050 | [`29F3hZfQdLqgfc...`](https://solscan.io/tx/29F3hZfQdLqgfc9PdLH8a6nv3DestepkQTbx5gYeNrT5X2qZTgt5AWxWrRRDuMWbuN3whRh57qz6sbUL6ioMU9TH) |
| `2026-11-29 19:48:38 UTC` | `muleta:1tx-walk+anchor[-2736,-2696]` | Wave #1509 · 1.30984 -> 1.31152 · L=1255B | [`4u8hrz1eGEaXCa...`](https://solscan.io/tx/4u8hrz1eGEaXCadbkZw9MygRKFpKTFSRHFpXfBDdW77nYpAgNKrv87zWSzou9gkLnshwjL5cA7xorLCeCiW2xSup) |
| `2026-11-29 19:48:10 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.4560 idle toroSOL -> SOL | [`3RULfoVSoVXGeS...`](https://solscan.io/tx/3RULfoVSoVXGeSVRgioh5miA5JKNkPXK9EQQjGZDPhtR3GwcVk44zgVNYpu9UpM5mxGcNmMSQV6yCGJjaHTmPPqU) |
| `2026-11-29 19:48:06 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00930 / burned 0.00046 toroSOL · NAV 1.279789 → 1.279898 | [`2msoHgnkkkE18a...`](https://solscan.io/tx/2msoHgnkkkE18a5Kju8NYJ63LjHiDLD2iqW2siQW8uEqBS51zHntxN2v8qLyBDzYJsozmchp3HmSsvaQXiLLu6ki) |
| `2026-11-29 19:48:03 UTC` | `muleta:1tx-walk+anchor[-2736,-2688]` | Wave #1508 · 1.30973 -> 1.31141 · L=868B | [`4BfxHfXbUUJKSQ...`](https://solscan.io/tx/4BfxHfXbUUJKSQJbiZhoZygqpWti9P43VhWUS7JQ8MGVz6pP6nMKVzbbBMG6akNzhzQm8LT4frDqNUxP9tjDD4kw) |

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
