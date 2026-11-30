# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475588327`** (`2026-11-30T02:09:00.806Z`).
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
| **On-Chain NAV Floor** | **`1.330069 SOL / toroSOL`** (**`+33.01%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.499090 SOL` (`0.0810 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.078742743 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.389962 toroSOL` |
| **Total Permanently Burned** | **`1.6132 toroSOL`** (`1.5262` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`89.9%`) · Epoch `1101` in `~4.9h` |
| **Matador Arb Engine** | `2319 waves · 2292 sniped / 19 unsniped (99.2% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.36128 SOL` (`+2.35%` vs NAV) | `0.0405 SOL / 1.5826 toroSOL` | `157.7B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 02:08:50 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00166 / burned 0.00008 toroSOL · NAV 1.330052 → 1.330069 | [`5gf16tu7ojFUBa...`](https://solscan.io/tx/5gf16tu7ojFUBaR7oCFcgtzBfkC1sWbc1j4D7BP2Z8j8bb7Ju13GrLqVJW8SMsvwuS8noPaU6g1kd49b5UMHTE9E) |
| `2026-11-30 02:08:46 UTC` | `muleta:1tx-walk+anchor[-3320,-3080]` | Wave #2319 · 1.36172 -> 1.36291 · L=158B | [`49TNT5m9HShVDc...`](https://solscan.io/tx/49TNT5m9HShVDczcuZpFKC6Pf2VcZqT9ivxEavcCdC6jxEas523ozpKUormtHSaH2snWZcfYi9pULWuUZZXWQkNN) |
| `2026-11-30 02:08:33 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00121 / burned 0.00006 toroSOL · NAV 1.330039 → 1.330052 | [`ezzuEj8KMmmss8...`](https://solscan.io/tx/ezzuEj8KMmmss8dEAkKMVSMpjVSYbjs2LXmr7HBVxqFU1Hj1iKvUDU1ds8Vu9WRx5xQ6qutE1a5GAmjPg2jxVGL) |
| `2026-11-30 02:08:30 UTC` | `muleta:1tx-walk+anchor[-3312,-3080]` | Wave #2318 · 1.36125 -> 1.36290 · L=159B | [`672xFcxJVcqXTo...`](https://solscan.io/tx/672xFcxJVcqXToYtWgVxvomyhS7noCNjhMKQ3RV8u1D8sGAHYTcqFKJzEvHwukapb7NY153U9Lgu2SQArTNN5w2Y) |
| `2026-11-30 02:08:17 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00168 / burned 0.00008 toroSOL · NAV 1.330021 → 1.330039 | [`5p9brahyHheJw3...`](https://solscan.io/tx/5p9brahyHheJw3juoGUN7T4rif2ajdFWLfAfGbshEcLGNE357rw5S72zYHpimYpGJsbRPfW9woy4WazKj7TX2ukj) |
| `2026-11-30 02:08:14 UTC` | `muleta:1tx-walk+anchor[-3304,-3080]` | Wave #2317 · 1.36123 -> 1.36288 · L=160B | [`36myuBbSbA5CcF...`](https://solscan.io/tx/36myuBbSbA5CcFPDBScvZnGi65aGLHuYvoQ9HZm5rFGvWWzYKHZkDFzgBMemoAvdqerFyHewhNhif4Q1TqfQk4SG) |
| `2026-11-30 02:08:01 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00170 / burned 0.00008 toroSOL · NAV 1.330004 → 1.330021 | [`3heCkdTfkRd4at...`](https://solscan.io/tx/3heCkdTfkRd4atL9fP1oshV9X92TcRKRhUmwZCEphz4rnhZgxvctET49KKcTG3ycWK2AR9AWPttSiKQXNc6JGUeQ) |
| `2026-11-30 02:07:57 UTC` | `muleta:1tx-walk+anchor[-3296,-3080]` | Wave #2316 · 1.36122 -> 1.36286 · L=161B | [`4VCYeKc98MmLHi...`](https://solscan.io/tx/4VCYeKc98MmLHivkYMHHc49n92Luge2u6WX5eoHcaovK5HosfAwB1reUdGt4rwvVwyiUz4uyvkXTnsaSZBtY3dBS) |
| `2026-11-30 02:07:45 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00114 / burned 0.00006 toroSOL · NAV 1.329992 → 1.330004 | [`4LvAwCt4pLiMWp...`](https://solscan.io/tx/4LvAwCt4pLiMWpqPTgiWaF2CzYi6wjZJK7FE3ShMxBRXRHnbWMaNKABwidQuu354AodzRMNHpHm1KmDuR9Ty9Yp5) |
| `2026-11-30 02:07:41 UTC` | `muleta:1tx-walk+anchor[-3392,-3072]` | Wave #2315 · 1.36121 -> 1.36285 · L=108B | [`NyQiA9w1eUT13M...`](https://solscan.io/tx/NyQiA9w1eUT13MoTYRTDohFXTZDtwHZDaRK83oTbZiYzbCD1G7jj8n8WhV9zMvEvMQSAMcc8S1xjUzBT1G4F2mo) |
| `2026-11-30 02:07:29 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00114 / burned 0.00006 toroSOL · NAV 1.329980 → 1.329992 | [`2zWTc19fwQRkyi...`](https://solscan.io/tx/2zWTc19fwQRkyiZQ8uGepj291DY88zrDCrndur4HFiaMP3NeBxPxeWb8YLCsFY4UiSSeGm6nfdWCdLFLbbvH33Sa) |
| `2026-11-30 02:07:25 UTC` | `muleta:1tx-walk+anchor[-3384,-3072]` | Wave #2314 · 1.36119 -> 1.36284 · L=109B | [`4PdEjnrBquXp7b...`](https://solscan.io/tx/4PdEjnrBquXp7bykYtTmaZ67LND2KMLv3tGGa2aNzmB1G5Ay6JdmQs4bHFDoWK4p8ALd37NDFUp7hL7aVPxd7LFc) |
| `2026-11-30 02:07:12 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00115 / burned 0.00006 toroSOL · NAV 1.329968 → 1.329980 | [`oD2SLUx6mVw39q...`](https://solscan.io/tx/oD2SLUx6mVw39qoARQ1bHof1MRp2iuXzqavpggZsqJeWnCEyzELakr1ngpsvtxVzAYbjGNZzK29pyXarcxWQ3pB) |
| `2026-11-30 02:07:08 UTC` | `muleta:1tx-walk+anchor[-3376,-3072]` | Wave #2313 · 1.36118 -> 1.36283 · L=109B | [`5QQpxzLytULNK3...`](https://solscan.io/tx/5QQpxzLytULNK35MoSWeyKz4n4jbqFBXkt12pfUPLC69mZnB7Nxehw4EK1ytbqorWpEvmZXvz8bx7KkieEHX9oWU) |
| `2026-11-30 02:06:59 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 100B→221B · recycled 0.061 toroSOL -> +0.08 SOL | [`2tWBET8xeQYcH3...`](https://solscan.io/tx/2tWBET8xeQYcH3AhbgEYy82UbaXCgJtR9XVJdvXdebM7WWwSDsSLeWiq7a2Be7d72GrMyGrEvUtkTvdSkssRXqba) |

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
