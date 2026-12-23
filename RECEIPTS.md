# toroSOL On-Chain Receipts

## Current live snapshot (`2026-12-23T16:15:29Z`, slot `485061703`, epoch `1122`)

See [`LIVE_SNAPSHOT.md`](./LIVE_SNAPSHOT.md) and [`live_snapshot.json`](./live_snapshot.json). Flagship NAV is `3.320088408982` SOL/toroSOL on `20.370775422` SOL backing. Live withdrawal fee is `22/10000`. Live pool validators are `5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK` and `B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9`. Wave 4 program `62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP` has programData present. Legacy `toroWtvp`, `62c8`, BlenderVaults, BlenderVenue, and BlenderBinary program accounts remain executable while their programData accounts are missing. Remeasure at `2026-12-23T16:20:40Z` slot `485063152` confirmed the same flagship totals.

The sections below are the historical `2026-12-01` epoch `1102` record and are not the current live state.

## Historical `v2.2` + Fix Wave 1 Mainnet Snapshot (`2026-12-01T10:19:36Z`, Slot `476129481`, Epoch `1102`)

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `476129481`** (`2026-12-01T10:19:36.016Z`, Epoch `1102`).
Machine-readable JSON: [`receipts.json`](./receipts.json).

> **Disclosure**: Historical floor gain since launch (`+124.87%` for `toroSOL`) is NOT an entry return guarantee; new mints enter at today's on-chain floor, and future floor growth depends strictly on future fee burns and base staking yield. DEX swap volume includes **declared operator keeper-induced arb flow** (`03_keeper_service.ts` + `08_fleet_inducer.ts` + `59_launch_muleta_waver.ts`) alongside organic DEX trades. Token-2022 transfer fees are **dynamically updated on-chain per mint** by fee levers (always read live `olderTransferFee` / `newerTransferFee` on-chain). `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` (`v2.2`) is **Unaudited / Live Mainnet Beta** and currently retains `upgradeAuthority = 331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` during `v2.x` rollout.

### Live Protocol Floors, Fix Wave 1 Receipts & Production Endpoints (`Slot 476129481`)

| Entity | Verified Mainnet State | Proof / Solscan |
|---|---|---|
| **Flagship `toroSOL` (`Gmd2K22W…`)** | **`NAV = 2.248656 SOL`** (`+124.87%` since launch) · **`21.8298 SOL` backing** (`18.2631 SOL` immediately withdrawable reserve + `3.5660 SOL` Holosol VSA/TSA) · **`30.3924 toroSOL` indexed burnt** (`3.4337` local keeper v2 counter) · `6,418` waves (`99.5%` sniped) | [Mint](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) · [Pool](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| **`toro-protocol` `v2.2` Program (`toroWtvp…`)** | Upgraded at **slot `476107808`** (`806,736 B` ELF in `811,784 B` buffer `4jGmdfRE…`, SHA-256 `f61335638addb2311a9aebd348b8b65f80ffdd6c286012f5f8d6d017acde7f9e`, `upgradeAuthority = 331n`) | [Deploy TX `L75BNoq…`](https://solscan.io/tx/L75BNoqTvudhTAJEQGfJiZJ2KQDhaeznC7F9MEqBqzAe89GfpcHBfMW9y1DxLFNoNJQurHKxs1U26WmsS2ZMnS8) · [Extend TX `5jWc4HRS…`](https://solscan.io/tx/5jWc4HRSuW9N1uUPnhz5HGNDrZy1TfwW9i4bTYHpGvFqe26GgNQS5A3ivhj9zFSUde3hVij6jYFvY3hUtft3NKra) |
| **`stacc` (`8DBGSYB2…`, PDA `GKezbAup…`)** | **`1.039780 SOL` (`+3.98%`)** · PDA StakePool manager (`disc 56`) · Live Fix Wave 1 recoup + muleta + harvest-burn confirmed (`0` chart spikes) | [`disc 56`](https://solscan.io/tx/3VfvexsiKsErTEYwCqE6dpMtWtrvVjvSuUb37xgukDeBuhcxLSayNqGgPtX5LHKjibBVjt7N78UsCMFEEaHtk8BT) · [recoup](https://solscan.io/tx/4grtGA8Mtj986hnRxXsHV4qdAYzhgPgBKGTxtLiKFsKeFDhxWAMUeJw8MJfoEiYdoGA1E3mWurqjDw7Ef85VYmXr) · [muleta](https://solscan.io/tx/2CJrpmtkyravhw4qSr6v217aznsRUstLxdkeGu5Y8DtiVsH7AHtspLXgQ1c78Udxv3EAy8otXXK2SSCfhP92cFTh) · [harvest](https://solscan.io/tx/4BzyG142Akdshfiq7mDVLdKaU5VxEKMdQ5rmqcz2bYkCwXdGA3bYExFPTALKVKzpAzsWJSnF1wEDZMih1otU9aAJ) |
| **`toroLST-ARpP` (`ARpP8tFU…`, PDA `CVMAcNmY…`)** | **`1.044972 SOL` (`+4.50%`)** · PDA StakePool manager (`disc 56`) · Fix Wave 1 (`MIN_WAVE_SOL_ATOMS = 15M`) unblocked recoup + muleta + harvest-burn (`0` chart spikes) | [`disc 56`](https://solscan.io/tx/4qJ39cD4bpNwN1zi7pAz7gs1bThi49KbTQdaHSYKRzyd9U6gYUSULiGARG47AgvQAZKTFhXXaGNi8yHrnTxfPivS) · [recoup](https://solscan.io/tx/2NbsgLkhevMBBF4xZkoDCy2vYhXBctk3LvxCt1nwgHJUv2jCRtp9cryNsLBFcR9qcsmnreLjHduzfMZ5qjsSf1N9) · [muleta](https://solscan.io/tx/4XDgKjJM77W6PAyZZh2Eqvvt7V268tqpkLd9y9oGEfds1rXERYutCf6a1wJXbNQTiNZnEnK288hDAkM46ik1Cws) · [harvest](https://solscan.io/tx/4bf1rWeBPG5rLvfRcHkgboxgNF4AsvWTpUfZBYZzQEVSAJJHNaCEAsRwTkPqae6bdd7AguFMQHpvG6cFqV1vvzws) |
| **`toroUSDC` (`FYyD1er1…`, PDA `54gbPDBL…`, depth 1)** | **`1.087375 USDC` (`+8.74%`)** · `ManagedPair` [`DnNSoB1K…`](https://solscan.io/account/DnNSoB1KQrrue2rZdjDgc8eYxBU7KnE1o4AQDZPZ3LNr) TWAP warmed (2x `disc 24`), recentered `[16728,17248] -> [17696,17960]`, and `crank_60_40` confirmed (`0` `Custom: 6032` quarantine) | [TWAP #1](https://solscan.io/tx/2cH4obS7QtcqkXoh9oXPyuMJ2LvVHJ7E1MYTh3Vz3iaPs6bzYnFbUWmnmp6oFDeXBTJ7ZhKGySJRUuthKFor7wmw) · [TWAP #2](https://solscan.io/tx/4FjS3gz6tujwywogiSpQmXmoZg3bBBt1d8srRxMqGfCTzzha7Jd1QD9WcDjRjoHZ3u7BTScvsBvXhwHHkEw6QHZb) · [recenter](https://solscan.io/tx/38JnvhHdUZh5mvtYzALqFCY577XjcfJqFgXSq8TMJTnxWn7HdMGFXc7YfJMjBViQksNN7yaPtkA82MStDzGGChmb) · [`crank_60_40`](https://solscan.io/tx/5vk1mTDfdgzpcG9EF8ABNH7xdM3QgECDCM436iWrFtqHRUUtWrbSubQGVPTpd9KYgiRa1xzoLRcihtQLxjqNkL6t) |
| **`toro2USDC` (`3Sa4PBbW…`, PDA `7pK3m1kM…`, depth 2)** | **`1.046612 toroUSDC`** / **`1.138060x USDC` (`+13.81%` stacked)** · `ManagedPair` [`8uKf8dLQ…`](https://solscan.io/account/8uKf8dLQKbcdKobTD1DZ7Eb5eEWDk3wFbKcsPsdbnWjK) TWAP warmed cleanly (`0` chart spikes) | [Mint](https://solscan.io/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde) · [TWAP warm](https://solscan.io/tx/2FqmNRj5Qa9ZiMN3mqGg28gYDzxSocgZTuT27WmesdcKm695pUyHCKnLAkWNESzL39PNUVe9XS8hpFst4AzQ1x38) |
| **Live App (`https://torosol.fun` Fix Wave 1)** | Cloudflare Worker `etag: 602e38816bed` (`503,925 B`, SHA-256 `03074c59…3d6d7`), D1 cleanup (`125` event fixes + `139` outlier candles removed), `0` spikes across all `5/5` mints, `CANDIDATE 13` `stacc`/`ARpP -> USDC` `simOk: true` (`[prod-fix-wave-pass]`) | [torosol.fun](https://torosol.fun) · [toro-protocol](https://github.com/staccDOTsol/toro-protocol) |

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
| **On-Chain NAV Floor** | **`2.248656 SOL / toroSOL`** (**`+124.87%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `21.829758 SOL` (`18.2654 SOL` gross reserve, `3.5660 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `18.263140134 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `9.707914 toroSOL` |
| **Total Permanently Burned** | **`3.4337 toroSOL`** (`3.3467` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1102` (`15.2%`) · Epoch `1103` in `~40.7h` |
| **Matador Arb Engine** | `6418 waves · 6367 sniped / 31 unsniped (99.5% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `1.5627 SOL` (act epoch 1099) | [`FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1`](https://solscan.io/account/FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1) | `2.0033 SOL` (act epoch 1102) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `2.300287 SOL` (`+2.3%` vs NAV) | `0.1332 SOL / 0.2864 toroSOL` | `163.4B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-12-01 10:19:35 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00166 / burned 0.00099 toroSOL | [`5iH5iP38jS3p8K...`](https://solscan.io/tx/5iH5iP38jS3p8KHDnzSozojv8jqebM8Y18fwcfuN9imWzz9FhPC1aWoM7i1uhT6iCb6RcLsTzwGbyKrbVt3PcKMR) |
| `2026-12-01 10:19:31 UTC` | `muleta:1tx-walk+anchor[-8384,-8320]` | Wave #6418 · 2.30107 -> 2.30375 · L=163B | [`3zbB2CuPnQkoA9...`](https://solscan.io/tx/3zbB2CuPnQkoA9ncfLKzrjJ7ZUWrkfHTxuV85APewpwyYG7PbWgNbAGaE4gJM8MnDxCjXbHKW3R54mtYNJESmZQ2) |
| `2026-12-01 10:19:27 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00019 / burned 0.00011 toroSOL | [`3hqQTk1nVtYLd3...`](https://solscan.io/tx/3hqQTk1nVtYLd3hXy7naaacfLppuvS9YFk9wwThrUZsCPzjyAqGzAkyzToDHoU64vdbq3Dz8AhRg33wzMoWaSvJa) |
| `2026-12-01 10:19:21 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 108B→184B · recycled 0.198 toroSOL -> +0.45 SOL | [`5CVWDqNFCQTLj6...`](https://solscan.io/tx/5CVWDqNFCQTLj6FGffF5jG1TQCXtj8HFBR863YAeWD4ChcnHVoF8SkPTXbp7n4bV1hgNM9zrsg6txrEH9PpHAzpT) |
| `2026-12-01 10:19:17 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00080 / burned 0.00048 toroSOL | [`zCfc9342GewQuU...`](https://solscan.io/tx/zCfc9342GewQuU2N9W7d8Gc2ZGuLrA3VJLKcyMwBdXSdcZqjNq3wtNoG7FAhCiq3k5eDH6yc5jKAf9RnDt6DraL) |
| `2026-12-01 10:19:13 UTC` | `muleta:1tx-walk+anchor[-8448,-8320]` | Wave #6417 · 2.30096 -> 2.30361 · L=108B | [`iu2F8dBRa45dhV...`](https://solscan.io/tx/iu2F8dBRa45dhVXEBRAkS7UXvEoKq5vCie4bmY6zk3HxCAuWKWCTkp4jcknvVwmf2beTuCP1tmfSmCMu6vCUUXi) |
| `2026-12-01 10:19:10 UTC` | `collect:lp+proto(est=0.00305)` | collect:lp+proto(est=0.00305) | [`3zSwC4jJSp4gKd...`](https://solscan.io/tx/3zSwC4jJSp4gKdScgukUqog6uLJtcAS8CFjJvGCc6zJ1PeS4P73AAPRe5WDXTGzZdEB49Jm9de8N3dSZxh3m1qWz) |
| `2026-12-01 10:19:03 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00084 / burned 0.00050 toroSOL | [`44bR3zQFoGeZzL...`](https://solscan.io/tx/44bR3zQFoGeZzLbbeFogv9GRM2DYJEhK8tL6UprUU7undnjPm8UFzGjTiVjBSXWgcSNaXtEW9aL1FyFMPgdzn5H1) |
| `2026-12-01 10:18:59 UTC` | `muleta:1tx-walk+anchor[-8432,-8320]` | Wave #6416 · 2.30078 -> 2.30349 · L=113B | [`4DgA6copazk4zk...`](https://solscan.io/tx/4DgA6copazk4zkMqiw92SgnjJpABE6D7TaYrfWCoD2o5Vx4sGkn3USCkbcim45npszkDogJzDqMBhGJ5U8Jg2S9z) |
| `2026-12-01 10:18:49 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00124 / burned 0.00074 toroSOL | [`gc7FeEK4hsE2em...`](https://solscan.io/tx/gc7FeEK4hsE2empsQyApU8D6At7qRLJZ4CwrNZeVDp9wN5QNLVRcx8d44Di9ABRe7yVUMDC4EUZXW8Y65r8pYN1) |
| `2026-12-01 10:18:45 UTC` | `muleta:1tx-walk+anchor[-8392,-8320]` | Wave #6415 · 2.30065 -> 2.30331 · L=167B | [`5gisHERxHKFQcG...`](https://solscan.io/tx/5gisHERxHKFQcGc2sHSoVqfbakbbdKFnb7jewrp2UeKoRpLBrZx4G6E84iCAn6D1E3Zop5arQPzddR6cNZ3SqpaT) |
| `2026-12-01 10:18:40 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00018 / burned 0.00011 toroSOL | [`dbTbdCZpnyEHiP...`](https://solscan.io/tx/dbTbdCZpnyEHiPApqMCkgT4TjFXg2TeDkdde5JMgtGXg8AK6kAqeXVTEr5kvnuKx9jtLmBjWXg82NgzeKFeA1xU) |
| `2026-12-01 10:18:37 UTC` | `rebalance:sol-inventory-replenish` | - | [`sUzVWAMbCiQ5KG...`](https://solscan.io/tx/sUzVWAMbCiQ5KGis6M81xRn5ioSd42ohLPYKJ55ZKMKpkEC9wGrCX3ohCE2NUMBJDNReu7KvBmSgedRGurYbzS2) |
| `2026-12-01 10:18:34 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00073 / burned 0.00044 toroSOL | [`CnhEQaWBkP9y2A...`](https://solscan.io/tx/CnhEQaWBkP9y2ALSARSqdStDN5dAYVoNJ4TqqbZw3xe6CCwpCmquaLKYb9zkPpcbbKoLmLP8pprGMrZPwv4XPeM) |
| `2026-12-01 10:18:30 UTC` | `muleta:1tx-walk+anchor[-8416,-8320]` | Wave #6414 · 2.30048 -> 2.30249 · L=135B | [`2RJFGr3AWSSvFb...`](https://solscan.io/tx/2RJFGr3AWSSvFbxua9XeYPUJNN34Jysz78jKAuKAFRSfv8xiNNkJWoXJPJTAgokxCsqVhmEasdKz9fTvQ1gNHsry) |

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
- **2026-12-01 07:18 UTC (Epoch `1102`, slot `476078697`, ARCHIVED)**: `toroSOL` NAV `2.193248 SOL` (`+119.32%`), TVL `22.3392 SOL`, `stacc` `1.007606 SOL`, `toroLST-ARpP` `1.030847 SOL`.
- **2026-12-01 09:47 UTC (Epoch `1102`, slot `476120501`, ARCHIVED)**: `toroSOL` NAV `2.231566 SOL` (`+123.16%`), TVL `21.6037 SOL`, `stacc` `1.0351 SOL`, `toroLST-ARpP` `1.043915 SOL` (`toro_protocol` `v2.2` rollout, `torosol.fun` `etag: c6ed1f9893b7`). Superseded by the live Fix Wave 1 Epoch `1102` snapshot above (`2.248656 SOL` NAV / `etag: 602e38816bed`).
