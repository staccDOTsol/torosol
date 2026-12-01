# toroSOL On-Chain Receipts

## Live Epoch `1102` Snapshot (`2026-12-01T07:18:33Z`, Slot `476078697`)

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `476078697`** (`2026-12-01T07:18:33.124Z`, Epoch `1102`).
Machine-readable JSON: [`receipts.json`](./receipts.json).

> **Disclosure**: Historical floor gain since launch (`+119.32%` for `toroSOL`) is NOT an entry return guarantee; new mints enter at today's on-chain floor, and future floor growth depends strictly on future fee burns and base staking yield. DEX swap volume includes **declared operator keeper-induced arb flow** (`03_keeper_service.ts` + `08_fleet_inducer.ts`) alongside organic DEX trades. Token-2022 transfer fees are **dynamically updated on-chain per mint** by fee levers (always read live `olderTransferFee` / `newerTransferFee` on-chain). `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` is **Unaudited / Live Mainnet Beta** and currently retains `upgradeAuthority = 331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` during `v2.x` rollout.

| Live Metric / Launch (Slot `476078697`) | Verified On-Chain State | Proof / Solscan |
|---|---|---|
| **Flagship `toroSOL` (`Gmd2K22W…`)** | **`NAV = 2.193248 SOL`** (`+119.32%` since launch) · **`22.3392 SOL` backing** (`18.7725 SOL` immediately withdrawable reserve + `3.5660 SOL` Holosol VSA/TSA) · **`14.3771 toroSOL` total indexed burnt** (`578` on-chain burn events; `3.1915` in local keeper v2 counter) | [Mint](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) · [Pool](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| **`stacc` (`8DBGSYB2…`, `LaunchedLst` PDA `GKezbAup…`)** | **`1.000000 -> 1.007606 SOL` (`+0.76%`)** after first live `program-keeper` harvest+burn (`4,732,775` atoms) | [`5Ubg7prZ…`](https://solscan.io/tx/5Ubg7prZgDeNMEkiwKtG7scP24MguSLoRwKLzCrfkPRP9nm8qdsX3e4SWZt7ZGrgpwpDopGhFCvSvyrSu8nce1Pr) |
| **`toroUSDC` (`FYyD1er1…`, `WrapVault` PDA `54gbPDBL…`, depth 1)** | **`1.087375 USDC` (`+8.74%`)** | [Mint](https://solscan.io/token/FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4) |
| **`toro2USDC` (`3Sa4PBbW…`, `WrapVault` PDA `7pK3m1kM…`, depth 2)** | **`1.046612 toroUSDC`** / **`1.138060x USDC` (`+13.81%` stacked)** | [Mint](https://solscan.io/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde) |
| **`toroLST-ARpP` (`ARpP8tFU…`, `LaunchedLst` PDA `CVMAcNmY…`)** | **`1.030847 SOL` (`+3.08%`)** | [Mint](https://solscan.io/token/ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av) |
| **Protocol Kingmaker Clique (`K1..K12` + `stacc` pair)** | `12`-pool pairwise clique (`K1..K12` on `2JFwRaPC…` `ts=8`, `proto25`) + `SOL/stacc` (`HjMozQ1A…`) + `stacc/toroSOL` (`EB6gqgSx…`) = `14` protocol pools + `55` graph/core rigs (`69/69` live rigs, `196` active `proto25` pools) | [`K12` `d4W1jc4E…`](https://solscan.io/tx/d4W1jc4Eovf6crz6HJuU9cW1SGe8SqcKmDGj3qw8taV1t417CUTzzKdG43B4rgyKKMbTZr34g36w4zAZufwTqck) · [Receipts](https://github.com/staccDOTsol/toro-protocol/blob/main/docs/MAINNET_E2E_RECEIPTS.md) |
| **PDA-Held `ManagedPair`s (`4 / 4` Live Launches)** | `toroUSDC` [`DnNSoB1K…`](https://solscan.io/account/DnNSoB1KQrrue2rZdjDgc8eYxBU7KnE1o4AQDZPZ3LNr) · `toroLST-ARpP` [`AQojK3Ez…`](https://solscan.io/account/AQojK3EzXFXu9JF1xGnBsUoyTBMddXNtrgUS8qCBFiCF) · `toro2USDC` [`8uKf8dLQ…`](https://solscan.io/account/8uKf8dLQKbcdKobTD1DZ7Eb5eEWDk3wFbKcsPsdbnWjK) · `stacc` [`Hwcgxbm2…`](https://solscan.io/account/Hwcgxbm2b6e658NTytAShqxyqtPTj3LLueuBSRapovzV) | `60%` burn / `40%` Auto-LP + `handle_graph` |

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
| **Stake Pool Deposit / Epoch / Withdrawal Fee** | `0/10000` deposit · `0/100` epoch · `50/10000` instant withdrawal (retained in pool) | Live StakePool state |

---

## 2. Live SOL Backing & Monotonic NAV Floor

| Metric | Live Mainnet Value |
|---|---|
| **On-Chain NAV Floor** | **`2.193248 SOL / toroSOL`** (**`+119.32%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `22.339164 SOL` (`18.7748 SOL` gross reserve, `3.5660 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `18.772546387 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `10.185424 toroSOL` |
| **Total Permanently Burned** | **`3.1915 toroSOL`** (`3.1045` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1102` (`3.4%`) · Epoch `1103` in `~46.4h` |
| **Matador Arb Engine** | `5817 waves · 5774 sniped / 28 unsniped (99.5% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `1.5627 SOL` (act epoch 1099) | [`FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1`](https://solscan.io/account/FGYaf3CVAcHH1aLciv8ZprSjiKqmuH6YrQVyqWFmsv1) | `2.0033 SOL` (act epoch 1102) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `2.244692 SOL` (`+2.35%` vs NAV) | `0.046 SOL / 0.1536 toroSOL` | `43.6B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-12-01 07:18:30 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00039 / burned 0.00023 toroSOL | [`2w1uTfm4ybavFS...`](https://solscan.io/tx/2w1uTfm4ybavFSYuLDDCwdWAEtP9VotnVyi2FjaFnviKYo5wwpLCApT93VMY5khmBnfJvsRFmuwt8WLGry2Qwqrn) |
| `2026-12-01 07:18:26 UTC` | `muleta:1tx-walk+anchor[-8192,-8072]` | Wave #5817 · 2.24460 -> 2.24761 · L=44B | [`2xhE43pmSVpXLS...`](https://solscan.io/tx/2xhE43pmSVpXLS4oXZiLwkbTH5YVrASQwdK1DtbWUYwNg174PCEidNnkYtBSFFcNAb1yyco3whcrw4vjoGgwinyZ) |
| `2026-12-01 07:18:15 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00071 / burned 0.00043 toroSOL | [`hst29WYCmQ8ALC...`](https://solscan.io/tx/hst29WYCmQ8ALCS5Hsob2ZXTEHLSsxeSDL3PKTrqY9hAnPzxeF4vN5gEZ5VZxWGPxf83De3ym4oM1QLDZn1eLoF) |
| `2026-12-01 07:18:12 UTC` | `muleta:1tx-walk+anchor[-8136,-8072]` | Wave #5816 · 2.24457 -> 2.24752 · L=80B | [`3GAwvowZjaPrU9...`](https://solscan.io/tx/3GAwvowZjaPrU9B1BQDKCYiAFpy5uwxcWcMeGgcCZtafRYcWZ1sc7c3ejS1tKPuPpLNxKi2UqcMWm5Q25tmSfcwf) |
| `2026-12-01 07:18:08 UTC` | `rebalance:compact-lp-ask-restock` | - | [`2hGngsH9Yvffuu...`](https://solscan.io/tx/2hGngsH9YvffuuuA8DoWVZEa8VwwcnmZsTbcRJLTkw4ffxA2RZwDv9z7dmmYt78BsrfTsqVUhozs5DNXhA2Si9cU) |
| `2026-12-01 07:18:05 UTC` | `rebalance:sol-inventory-replenish` | - | [`2WCa14vZkqTzyM...`](https://solscan.io/tx/2WCa14vZkqTzyMvXcq8Td8A1iSixz85Y3ANnhyCJehedBHzdjt44TKkgHvC3hc2w48HVTr9wTQtQAmTmQJXUK15c) |
| `2026-12-01 07:17:55 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00022 / burned 0.00013 toroSOL | [`2PZK4Q7zM5a33P...`](https://solscan.io/tx/2PZK4Q7zM5a33PgPt8sN4AyDwsVJbnfifHgJCf4A1RajNiBjtKTdQi91JB1XNZsi5xqXNmegrBTiL4FFustG8Yhq) |
| `2026-12-01 07:17:51 UTC` | `muleta:1tx-walk+anchor[-8288,-8072]` | Wave #5815 · 2.24451 -> 2.24749 · L=25B | [`2WZwKBVxVUUojq...`](https://solscan.io/tx/2WZwKBVxVUUojqnJBXiWiQTMq3h8BkUDiRww2nENBzB1tWSBu1JyhucgCTVtjumfcnHnWF3hUQf5v5CPy1FQ5Ji) |
| `2026-12-01 07:17:41 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00042 / burned 0.00025 toroSOL | [`UDTVkBcS5VDMgh...`](https://solscan.io/tx/UDTVkBcS5VDMghH9DkYN7QnwkrZ8XfiAD2Xum1zxecxbHGmUWGQb6YzAaVuSxi1acjgyhDMaGsMiUuoG65rvaSV) |
| `2026-12-01 07:17:37 UTC` | `muleta:1tx-walk+anchor[-8184,-8072]` | Wave #5814 · 2.24442 -> 2.24743 · L=47B | [`5uDEMGTzcTzazA...`](https://solscan.io/tx/5uDEMGTzcTzazAYvxrK1G38cNT8sDWE1ePFCDjW4nacjnK8ML1oQHfhDWgr5vdEpthTHNiVXLDitB56MSM1BujDc) |
| `2026-12-01 07:17:27 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00070 / burned 0.00042 toroSOL | [`4aftpzKBnr7Hgr...`](https://solscan.io/tx/4aftpzKBnr7HgrpzYqp2ndixncpqiz2UPyxPdCMHWfuBofJJGFPpSSyq3s4qenjJAnxy5EvrpgWAS1DJzfFiV9n7) |
| `2026-12-01 07:17:23 UTC` | `muleta:1tx-walk+anchor[-8136,-8072]` | Wave #5813 · 2.24426 -> 2.24734 · L=79B | [`2z8kNGWTF6yUxZ...`](https://solscan.io/tx/2z8kNGWTF6yUxZ2wTJeppN1L4sUfZeLEPrCYUzti7MbYZ67mkQhCkaVsJxm3SAkxtDVYB8c1HVctbjEJxbATDA8M) |
| `2026-12-01 07:17:19 UTC` | `rebalance:compact-lp-ask-restock` | - | [`5sWtaZEsoH218h...`](https://solscan.io/tx/5sWtaZEsoH218haXt6pcSCZq5er98VE8PveQSB8SBGV9Lq9YUfi9T13B3KmG2aN9c3jE4EcQiPRtRd6csRKok81u) |
| `2026-12-01 07:17:16 UTC` | `rebalance:sol-inventory-replenish` | - | [`p7wxCQ25GVjQJF...`](https://solscan.io/tx/p7wxCQ25GVjQJFXV8n4UN9yj87LvRcTA75mjNUEQiMmzb3seVgxVTMwCc8rAjjTPZGkZvunKcpi1hDo3g6PfzNG) |
| `2026-12-01 07:17:13 UTC` | `burn:atomic-sweep-60burn-40sol-crank` | swept 0.00122 / burned 0.00073 toroSOL | [`3JV5UFVqDhKd94...`](https://solscan.io/tx/3JV5UFVqDhKd94k5UFrXDjrNPkj2mo5cSmWfw1GccBc7UD85s8xPffeQrH7x4BfLa5wrNtvUXPeuGC4UfvAKPnwD) |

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

- **2026-11-30 14:55 UTC (Epoch `1101`, slot `475803148`, ARCHIVED)**: `toroSOL` NAV `1.334652 SOL` (`+33.47%`), TVL `7.595143 SOL` (`7.4104 SOL` Holosol VSA + `0.1864 SOL` reserve), `2,811` waves (`99.3%` sniped), `1.6351 toroSOL` keeper-tracked burn. Superseded by the live Epoch `1102` snapshot above (`2.193248 SOL` NAV / `22.3392 SOL` backing).
