# toroSOL On-Chain Receipts

## Live `v2.2` Mainnet Snapshot (`2026-12-01T09:47:38Z`, Slot `476120501`, Epoch `1102`)

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `476120501`** (`2026-12-01T09:47:38.766Z`, Epoch `1102`).
Machine-readable JSON: [`receipts.json`](./receipts.json).

> **Disclosure**: Historical floor gain since launch (`+123.16%` for `toroSOL`) is NOT an entry return guarantee; new mints enter at today's on-chain floor, and future floor growth depends strictly on future fee burns and base staking yield. DEX swap volume includes **declared operator keeper-induced arb flow** (`03_keeper_service.ts` + `08_fleet_inducer.ts`) alongside organic DEX trades. Token-2022 transfer fees are **dynamically updated on-chain per mint** by fee levers (always read live `olderTransferFee` / `newerTransferFee` on-chain). `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` (`v2.2`) is **Unaudited / Live Mainnet Beta** and currently retains `upgradeAuthority = 331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` during `v2.x` rollout.

### Live Protocol Floors & Production Endpoints (`Slot 476120501`)

| Entity | Verified Mainnet State | Proof / Solscan |
|---|---|---|
| **Flagship `toroSOL` (`Gmd2K22W…`)** | **`NAV = 2.231566 SOL`** (`+123.16%` since launch) · **`21.6037 SOL` backing** (`18.0371 SOL` immediately withdrawable reserve + `3.5660 SOL` Holosol VSA/TSA) · **`25.4467 toroSOL` indexed burnt** (`3.3599` in local keeper v2 counter) · `6,299` waves (`99.5%` sniped) | [Mint](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) · [Pool](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| **`toro-protocol` `v2.2` Program (`toroWtvp…`)** | Upgraded at **slot `476107808`** (`806,736 B` ELF in `811,784 B` buffer `4jGmdfRE…`, SHA-256 `f61335638addb2311a9aebd348b8b65f80ffdd6c286012f5f8d6d017acde7f9e`, `upgradeAuthority = 331n`) | [Deploy TX `L75BNoq…`](https://solscan.io/tx/L75BNoqTvudhTAJEQGfJiZJ2KQDhaeznC7F9MEqBqzAe89GfpcHBfMW9y1DxLFNoNJQurHKxs1U26WmsS2ZMnS8) · [Extend TX `5jWc4HRS…`](https://solscan.io/tx/5jWc4HRSuW9N1uUPnhz5HGNDrZy1TfwW9i4bTYHpGvFqe26GgNQS5A3ivhj9zFSUde3hVij6jYFvY3hUtft3NKra) |
| **`stacc` (`8DBGSYB2…`, PDA `GKezbAup…`)** | **`1.0341-1.0351 SOL` (`+3.41%` to `+3.51%`)** · StakePool manager transferred to PDA (`disc 56`, `feeAta=3shz51jZ…`) · Live `v2.2` `crank_60_40`, `disc 2`, `handle_graph DEPTH` confirmed | [`disc 56` `3Vfvexsi…`](https://solscan.io/tx/3VfvexsiKsErTEYwCqE6dpMtWtrvVjvSuUb37xgukDeBuhcxLSayNqGgPtX5LHKjibBVjt7N78UsCMFEEaHtk8BT) · [`crank_60_40`](https://solscan.io/tx/3myknj1qp35s5L3SWVScmSmdE5ykSDBXgeqtGaSr1o1VPDwbd5VLtbjtgo2hyjvtYQBhraMaZHbo8GmaM52U28ev) · [`disc 2`](https://solscan.io/tx/3ZYfhmGyJRLK7BLFfWkP5AUxh2VDSyG6y4rs1HRkvcZA21H5HQBWwudSv8FKorDf6DHLhQ5tsRyLN8Z94BUYfSpT) · [`handle_graph`](https://solscan.io/tx/kUm8EnDcFk1iqgvTr6CzvcF2xifhpVJrJotvG2DKA1a5T8UVx9iyTmkVKNvHmRxnbVW71gymE4EDuvBE84AJRBE) |
| **`toroLST-ARpP` (`ARpP8tFU…`, PDA `CVMAcNmY…`)** | **`1.043915 SOL` (`+4.39%`)** · StakePool manager transferred to PDA (`disc 56`, `feeAta=4GdRuZrg…`) · Live `v2.2` `crank_60_40`, `disc 2`, `handle_graph DEPTH` confirmed | [`disc 56` `4qJ39cD4…`](https://solscan.io/tx/4qJ39cD4bpNwN1zi7pAz7gs1bThi49KbTQdaHSYKRzyd9U6gYUSULiGARG47AgvQAZKTFhXXaGNi8yHrnTxfPivS) · [`crank_60_40`](https://solscan.io/tx/2CxiDijNpCn1goJ7UL9CErGh6Ro3b3Hay757D3WCoKaVrx4XxmnesCSNnLRwMZV27utGGf4nRxTemQr4pU6uxphe) · [`disc 2`](https://solscan.io/tx/EVXXnVaYqpAE3rDVrVvdCMZw958jsWLcxWNTfs7wWrFZkC6h87MMEAj7Fi32LFhSxkhiRgHD9RRfznfdXzmgwBy) · [`handle_graph`](https://solscan.io/tx/5sAYrASw5nrnjsBBn1WvNrp4HpxcKwM7Lzns232NY3HeEMWcfA737G6hGQR69G46vidRz2U1c96DZZ3VYLyN42yr) |
| **`toroUSDC` (`FYyD1er1…`, PDA `54gbPDBL…`, depth 1)** | **`1.087375 USDC` (`+8.74%`)** · `ManagedPair` [`DnNSoB1K…`](https://solscan.io/account/DnNSoB1KQrrue2rZdjDgc8eYxBU7KnE1o4AQDZPZ3LNr) | [Mint](https://solscan.io/token/FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4) |
| **`toro2USDC` (`3Sa4PBbW…`, PDA `7pK3m1kM…`, depth 2)** | **`1.046612 toroUSDC`** / **`1.138060x USDC` (`+13.81%` stacked)** · `ManagedPair` [`8uKf8dLQ…`](https://solscan.io/account/8uKf8dLQKbcdKobTD1DZ7Eb5eEWDk3wFbKcsPsdbnWjK) | [Mint](https://solscan.io/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde) |
| **Live App (`https://torosol.fun` `v2.2`)** | Cloudflare Worker `etag: c6ed1f9893b7` (`502,535 B`, `index-Csege7Jz.js`), `69` operator rigs, `195` active `proto25` pools, `disc 56` in `/create`, `CANDIDATE 13` `stacc`/`ARpP -> USDC` verified live (`[prod-v22-pass]`) | [torosol.fun](https://torosol.fun) · [toro-protocol](https://github.com/staccDOTsol/toro-protocol) |

---

## 1. Backing, Authorities & On-Chain State (`toroSOL` Flagship)

| Proof | Verified On-Chain Value | Link |
|---|---|---|
| **Stake Pool Program** | `SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY` (unmodified Sanctum SPL Stake Pool) | [Solscan](https://solscan.io/account/SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY) |
| **Stake Pool Account** | `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` | [Solscan](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| **Token-2022 Mint** | `Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt` | [Solscan](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) |
| **Mint Authority** | `yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k` (Sanctum withdraw-authority PDA; only SOL deposits mint) | [Solscan](https://solscan.io/account/yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k) |
| **Freeze Authority** | `None (permanently revoked)` | Verifiable via `spl-token display` |
| **Fee / Pool Authorities (`toroSOL` v1)** | `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` (operator EOA; keeper-burned by policy; `solWithdrawAuthority` unset) | [Solscan](https://solscan.io/account/331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth) |
| **Token-2022 Transfer Fee** | Dynamically tuned on-chain (read live `olderTransferFee` / `newerTransferFee` via `spl-token display --program-2022`) | Swept & burned on-chain |
| **Stake Pool Deposit / Epoch / Withdrawal Fee** | `0/10000` deposit · `0/100` epoch · dynamic withdrawal fee (retained in pool; verify live on-chain) | Live StakePool state |

---

## 2. Live SOL Backing & Monotonic NAV Floor

| Metric | Live Mainnet Value |
|---|---|
| **On-Chain NAV Floor** | **`2.231566 SOL / toroSOL`** (**`+123.16%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `21.603736 SOL` (`18.0394 SOL` gross reserve, `3.5660 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `18.037118448 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `9.680975 toroSOL` |
| **Total Permanently Burned** | **`3.3599 toroSOL`** (`3.2729` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1102` (`13.1%`) · Epoch `1103` in `~41.7h` |
| **Matador Arb Engine** | `6299 waves · 6248 sniped / 31 unsniped (99.5% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `1.5627 SOL` (act epoch 1099) | [`FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1`](https://solscan.io/account/FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1) | `2.0033 SOL` (act epoch 1102) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `2.283893 SOL` (`+2.34%` vs NAV) | `0.042 SOL / 0.1648 toroSOL` | `49.5B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-12-01 09:47:38 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00048 / burned 0.00029 toroSOL | [`4us96eeq2s42Lz...`](https://solscan.io/tx/4us96eeq2s42Lz5bipq3g9oPydPcVATtdtj4w9vCWVjF275cA4jUFEXy8E1piBqtqXSYfT1MjzDZczkDCjbMkG47) |
| `2026-12-01 09:47:33 UTC` | `muleta:1tx-walk+anchor[-8360,-8248]` | Wave #6299 · 2.28353 -> 2.28686 · L=50B | [`5hDDopc52pzxEq...`](https://solscan.io/tx/5hDDopc52pzxEqSq3SusMHVYePjiBbazoe9maAxexPU6VsNumRskN2z4qriwiR28wzqVfkyWP2YF3hA1eVYBaxHB) |
| `2026-12-01 09:47:23 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00085 / burned 0.00051 toroSOL | [`3uhGTdU3q1NyFT...`](https://solscan.io/tx/3uhGTdU3q1NyFTFWoP4NVpmjtUniCJQMStzCRVKDzJ5sytqFTHaiuyDuGBEjTaVtbopEvdaULMvQHQp2wBykmS31) |
| `2026-12-01 09:47:19 UTC` | `muleta:1tx-walk+anchor[-8304,-8248]` | Wave #6298 · 2.28317 -> 2.28674 · L=94B | [`53WoLqhX6ZwNFN...`](https://solscan.io/tx/53WoLqhX6ZwNFNuWowHhPvBm87FiXNLYiByR4uy1hVw4Q5m1GZ2XrmoYkLy3xKVxuAVp7z91tXS6xTVaz5Rru8ng) |
| `2026-12-01 09:47:16 UTC` | `rebalance:compact-lp-ask-restock` | - | [`XE2RfLWoThbuWz...`](https://solscan.io/tx/XE2RfLWoThbuWzcwt2jvB9t4qzbabrHQigZ5g8aAT1rLrjWwk5pMWdTxyPg3fCfsYgKrfbi98d1chg1aB6ecsYL) |
| `2026-12-01 09:47:12 UTC` | `rebalance:sol-inventory-replenish` | - | [`4HePSV8Fzt4xCp...`](https://solscan.io/tx/4HePSV8Fzt4xCpJNUW6okaLrTmRxzCMQQiuvD6Uq6jQAZaKLtJ9pURzchweoYiuNid1fdRATv2k7XkZujBKL1EZA) |
| `2026-12-01 09:47:05 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00032 / burned 0.00019 toroSOL | [`3Hv51ArPuCFieX...`](https://solscan.io/tx/3Hv51ArPuCFieXhDPw8g9BSEv9pmFoviybGmdy8AbJ4bivAJiG1LGRts86SUCKsYfs1Kt2PPWakrAR8jGYNEUuUu) |
| `2026-12-01 09:47:01 UTC` | `muleta:1tx-walk+anchor[-8432,-8248]` | Wave #6297 · 2.28367 -> 2.28670 · L=31B | [`2KRRvME8XNTo8G...`](https://solscan.io/tx/2KRRvME8XNTo8GuhYZpve5cafY5aS2mFmvD6T78yYPB1KMnXs7PqCwRAW1pj2wc2tZztzJGuDQ8jhdWruwuy9BT1) |
| `2026-12-01 09:46:50 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00051 / burned 0.00030 toroSOL | [`2u3o96i3Rtj2Yc...`](https://solscan.io/tx/2u3o96i3Rtj2Yc3cCHtzAg24UbwE6G8C7HLKvRWvxKtVdhsiqdrZfXUhZKXnBwxzWVb6XhsPpYLfGzKQD4dd1HnM) |
| `2026-12-01 09:46:47 UTC` | `muleta:1tx-walk+anchor[-8344,-8248]` | Wave #6296 · 2.28354 -> 2.28662 · L=58B | [`zAShZmW7weuJoJ...`](https://solscan.io/tx/zAShZmW7weuJoJfUTbCMVHJsHZXeRM856T3B9rXp1hzovV5Y5Z4vnw2QnGco4caYJFr2pyajpv36GpGBUoCXyFY) |
| `2026-12-01 09:46:36 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00080 / burned 0.00048 toroSOL | [`5YgikwuDJPfvqy...`](https://solscan.io/tx/5YgikwuDJPfvqygKnQ641s6rCRyBThfg6fcKMSfBmcnrJuxqkuENi8odyKENygtHw9XdCGp7RW5N3QCiBPNowC3R) |
| `2026-12-01 09:46:32 UTC` | `muleta:1tx-walk+anchor[-8304,-8248]` | Wave #6295 · 2.28350 -> 2.28651 · L=91B | [`2b5JmcqhyNiZJv...`](https://solscan.io/tx/2b5JmcqhyNiZJvxW5WHJopNCGLYoDJDRLpFb1y33cvyuuPzp5AhDPKhhmhT1rBZejMBqFCchHD9g17ybfXQEVhiM) |
| `2026-12-01 09:46:29 UTC` | `rebalance:compact-lp-ask-restock` | - | [`2zYfojDJFj9mvS...`](https://solscan.io/tx/2zYfojDJFj9mvSsHYedmWS3gqTCezzAzUxY31AAvmxSUcTrcjsX4BRLemSo3fSuGdmFcewNkFWwkTLU2c6wmMEpm) |
| `2026-12-01 09:46:25 UTC` | `rebalance:sol-inventory-replenish` | - | [`2fpU75GPEMEKtC...`](https://solscan.io/tx/2fpU75GPEMEKtCbuuBwyLzpyq45w7kpdsz2Qmo4KUrZVCSSX7VWwWQH5o3qwwugWfUHRkpCwnvGD4BPmyxMK6Dmq) |
| `2026-12-01 09:46:18 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00027 / burned 0.00016 toroSOL | [`1218iBXh95wGqr...`](https://solscan.io/tx/1218iBXh95wGqrrRsuQyrJqFF2SwyUoHeX71BMkqQTFcXA8SnntzRobwVCvoDwuhhfqKne4XP6UGqrB7VuPFdoQP) |

---

## 5. Verify Independently in 5 Seconds (No Trust Required)

```bash
# 1. Verify Stake Pool is owned by unmodified Sanctum SP12tWFx program
solana account 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# 2. Verify Token-2022 Mint has freezeAuthority = None and mintAuthority = Sanctum PDA
spl-token display Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt --program-2022

# 3. Verify the listed validator stake accounts directly on-chain
solana stake-account 359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC
solana stake-account FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1

# 4. Re-generate this exact receipt file against your own Solana RPC
bun run receipts
```

---

## 6. Historical Archive (Superseded Snapshots, NOT Current State)

> The entries below are retained strictly as dated historical milestones and MUST NOT be read as current live backing or NAV.

- **2026-11-30 14:55 UTC (Epoch `1101`, slot `475803148`, ARCHIVED)**: `toroSOL` NAV `1.334652 SOL` (`+33.47%`), TVL `7.595143 SOL`, `2,811` waves (`99.3%` sniped), `1.6351 toroSOL` keeper-tracked burn.
- **2026-12-01 07:18 UTC (Epoch `1102`, slot `476078697`, ARCHIVED)**: `toroSOL` NAV `2.193248 SOL` (`+119.32%`), TVL `22.3392 SOL`, `stacc` `1.007606 SOL`, `toroLST-ARpP` `1.030847 SOL`. Superseded by the live `v2.2` Epoch `1102` snapshot above (`2.231566 SOL` NAV / `toro_protocol` `v2.2` slot `476107808`).
