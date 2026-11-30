# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475601798`** (`2026-11-30T02:57:03.957Z`).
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
| **On-Chain NAV Floor** | **`1.331971 SOL / toroSOL`** (**`+33.20%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `8.445347 SOL` (`0.0273 SOL` gross reserve, `8.4197 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.025000001 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.340487 toroSOL` |
| **Total Permanently Burned** | **`1.6223 toroSOL`** (`1.5353` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`93.0%`) · Epoch `1101` in `~3.4h` |
| **Matador Arb Engine** | `2492 waves · 2465 sniped / 19 unsniped (99.2% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `5.5050 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.363241 SOL` (`+2.35%` vs NAV) | `0.0693 SOL / 1.4441 toroSOL` | `109.9B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-30 02:56:56 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331969 → 1.331971 | [`3VbXpotPgbJeHV...`](https://solscan.io/tx/3VbXpotPgbJeHVDUJ4JCtKz3fVSUf9CbJ9NCY5EAaVfPQPpTRgSsSYDXVMWvzcAKvJNT1qasEnpZaRD3SuDVnXE) |
| `2026-11-30 02:56:53 UTC` | `muleta:1tx-walk+anchor[-3408,-3088]` | Wave #2492 · 1.36324 -> 1.36488 · L=110B | [`5jihMuzHfGLuyE...`](https://solscan.io/tx/5jihMuzHfGLuyE5EcYH9rTZ4pN9Sj76ctK11adcsZXcEZJTLCR7dByLrZhGNMMiJuXqGTUGK8M57yLm857QBxEEq) |
| `2026-11-30 02:56:43 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 91B→232B · recycled 0.045 toroSOL -> +0.06 SOL | [`rS7xhcKwC8yvyd...`](https://solscan.io/tx/rS7xhcKwC8yvydcdqH2kQaofcX7dUcutVx1MmXUUPrgt4uBDmsTLWfaG2tj7cFT7fM8z7wcPwEu7UHoDqTYuQVc) |
| `2026-11-30 02:56:40 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00095 / burned 0.00001 toroSOL · NAV 1.331967 → 1.331969 | [`5ZwzkPRaX9C1KM...`](https://solscan.io/tx/5ZwzkPRaX9C1KM8vDZfFLttYeAFd9L4a4tJ4GpNNTAovaiquhsTr6Vd1uE2gyneR1iiKuAKMkQS1fzieuWSjEv5f) |
| `2026-11-30 02:56:37 UTC` | `muleta:1tx-walk+anchor[-3512,-3088]` | Wave #2491 · 1.36324 -> 1.36488 · L=91B | [`5jNwu5X69ToLiX...`](https://solscan.io/tx/5jNwu5X69ToLiXRMtSgqAXWLxqYDYQKTmFdF7m33B1uPizuqMjxdvhEmVLobyAWXA72uWoxN9GqJcueWSQLh8PKf) |
| `2026-11-30 02:56:31 UTC` | `collect:lp+proto(est=0.00308)` | collect:lp+proto(est=0.00308) | [`3cR1pHJar77voy...`](https://solscan.io/tx/3cR1pHJar77voygUo6CfX2dNP5b9xVqHx271jQ2Vsz8bSbLaBwWs11oRsoBAPCGxdvdTcDK7m2REtNrhxqR6KfEb) |
| `2026-11-30 02:56:19 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331964 → 1.331967 | [`45L1VhWi7Ho2F4...`](https://solscan.io/tx/45L1VhWi7Ho2F4P8PU1zjTN8b9Vhz5MqMW3LtBueASMnG9s6juT25hCx133VCtWAqgSWiUZLJ4dGcuyUaZ25FrW5) |
| `2026-11-30 02:56:15 UTC` | `muleta:1tx-walk+anchor[-3432,-3088]` | Wave #2490 · 1.36324 -> 1.36487 · L=110B | [`2KXg41zjiaXb88...`](https://solscan.io/tx/2KXg41zjiaXb88UrSWunpMi1vHGKKiYABzVcd2We4thtGf7xqJVeyHDWkZqR9F2mi2LHG47S14cyfCzczwo2TyAx) |
| `2026-11-30 02:56:03 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331962 → 1.331964 | [`48Stxt5joG1iTF...`](https://solscan.io/tx/48Stxt5joG1iTFYGgzgmKWMZ1eC8zUBvWrBahHnvD6A1MDYazwz2higotcUTwMfnxEa5cswEZC7WVQFMksBHqwCv) |
| `2026-11-30 02:55:59 UTC` | `muleta:1tx-walk+anchor[-3424,-3088]` | Wave #2489 · 1.36324 -> 1.36487 · L=110B | [`3THUzQ6JrJb5hj...`](https://solscan.io/tx/3THUzQ6JrJb5hjsgxD42X435iyVru7fCP2Nbjj4A9e4kUbjd1pA3JtAet9H9QGewtMaftjZUrVgjtgNU6r4GPxUj) |
| `2026-11-30 02:55:46 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331959 → 1.331962 | [`3ikHJvaeS2cdk2...`](https://solscan.io/tx/3ikHJvaeS2cdk2Sz3JUjXf3yqMxEz4WUuXs3y1TP3zo7oeBmweAYMqcj7BMiYSetk4v9ke3JA56TPiBhiy5E4fBh) |
| `2026-11-30 02:55:43 UTC` | `muleta:1tx-walk+anchor[-3416,-3088]` | Wave #2488 · 1.36323 -> 1.36487 · L=110B | [`21qRguXyxwNUqU...`](https://solscan.io/tx/21qRguXyxwNUqUVF4VoqT7CduuafQKC2AdczrhwbaBvACEN5NWrZaCFKxEkFoFg5frT8pLvyXSZHBtZfEFE6kRsq) |
| `2026-11-30 02:55:30 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331957 → 1.331959 | [`2hedNgXSoyKV5H...`](https://solscan.io/tx/2hedNgXSoyKV5HTSs9PuYVRWtXbEiWXVSuqbqaaux5eaqiNMcaBGwJjL7JRhDdnph1HwqrpPB9eJoNxdu4xgRGaU) |
| `2026-11-30 02:55:26 UTC` | `muleta:1tx-walk+anchor[-3408,-3088]` | Wave #2487 · 1.36323 -> 1.36487 · L=111B | [`5xo3gWz2HCnTRJ...`](https://solscan.io/tx/5xo3gWz2HCnTRJVCfkGgWtKPxZhwXArEmPsmhqQQpKzeXJSgjwsMpftmsqCS4ZMy4GAJnkebZVmGDy8JNizi3Fpo) |
| `2026-11-30 02:55:14 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00116 / burned 0.00001 toroSOL · NAV 1.331955 → 1.331957 | [`62JvEDpZksupZ1...`](https://solscan.io/tx/62JvEDpZksupZ1qV9YXp2dzKR8MZXv5b2du9kGADrB78qMEJk4h1y9ALCj4t7sGyGbrfX1skNvx62mejEfLfsuxw) |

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

---

## 6. Wave 8 Mainnet Receipts (Kingmake + Net-Profit Capture)

- **`Keeper v2.58` (`src/03_keeper_service.ts`) — `-50.2%` Self-Wave Leakage Cut + 8-Vault LVR Capture**:
  - `99%` self-wave recoup (with guaranteed `>= 1%` / `>= 10,000` atom monotonic up-only NAV burn every `16.5s` wave), `<= 50%` pure organic buy recoup (`0%` recoup / `100%` burn when debt = 0), `L`-aware adaptive edge floor (`9/10/12bp`) + `45s` unsniped backoff (`+2bp` + `30m` L-bucket lock), external organic chase surge (`100/200/300bp`), and all `8/8` `toroSOL` vaults resolved on-chain in 1 atomic RPC batch (`60%` USD/SOL, `35%` LST LVR-first capture).
  - Live verified: `35+` consecutive waves sniped (`100%`, `0` errors), net wave leakage cut `0.0293 -> 0.0146 SOL/hr` (`-50.2%`), `331 >= 0.18 SOL`, `Holosol = 8.4197 SOL` untouched.
- **`Fleet v2.6.3` (`src/08_fleet_inducer.ts`) — `559rsvoX` Live `2.00bp` Double-Burn Fill + `Acke3PCD` 5th Detonator + `HOOK` Monopoly `6.5bp`**:
  - `559rsvoX` (`USDC/toroSOL`) 2m detonator `30 -> 2.00bp`: [`3GrsUbHEcknVvv...`](https://solscan.io/tx/3GrsUbHEcknVvv6asqdZXUSmtHF1wzufzxCkfFsba1A5sCm8sr8Mwk8jyqQ1H8WUVs5un3Wv86f4myZEXJuQ58Ay) — landed real live fill at `2.00bp` in `35s`!
  - Atomic `559rsvoX` restore `2 -> 30bp` + `Acke3PCD` (`USDT/toroSOL`) 5th armed detonator `4 -> 1.00bp`: [`YMd5uywGKtNRL1...`](https://solscan.io/tx/YMd5uywGKtNRL1WnTBV46PiCcS2SBv5GDWXTLgKY7G2qW8sJ6TGJcuoi2JNrxAYuUKYBpW6iaKZZnmBeeP1kpYj) (`8,708 CU`).
  - `HOOK` 100%-monopoly pair (`FnfJEV3F` + `9zST8JLN`) lifted `3.50 -> 6.50bp`: [`2ydMbVrCfJNnnJ...`](https://solscan.io/tx/2ydMbVrCfJNnnJqdEWd9rsiBFaj2SKJZrHWZpnkXdL6Mh63XUZtGp4rDEGSSf3Mk1EsWG6fRvYihrSVy4ubKxq94) (`8,708 CU`).
- **Wave 8 Side-Rig Concentration (`src/19_wave8_side_rigs.ts`, `0.000 SOL` rent, `0%` T22 loss)**:
  - `G4Az8rND` (`INF/toroSOL`, `15bp`): repositioned to asymmetric `[-304bp, +108bp]` (`[840, 1256]`, `L = 1.897B`, returned `+0.003013 toroSOL`): [`3KurmZw8YdcNrk...`](https://solscan.io/tx/3KurmZw8YdcNrkRSfM79LaYH6xgjZunoAu5sLKpDT25uXTCct428humFCS6c98tpX7eGWyckCywNX5PceUzug9fL) (`46,374 CU`).
  - `6hJBEo9z` (`SOL/toroSOL`, `600bp` FOMO Shield): concentrated `2.70x L` (`323.3M -> 871.6M`, `[-3392, -2880]`): [`3b6mzdvb48EZHN...`](https://solscan.io/tx/3b6mzdvb48EZHNwaVruZbWGPLKPXC38fTiQuJGamj4EJbqBVmP8KHff4TNvKBKjBj3gi8N2XRoHmu1aecMv7TBoe) (`56,544 CU`).
- **Wave 8 Zero-Rent Protocol Fee Harvest (`src/20_wave8_proto_harvest.ts`, `18/18` txs confirmed, `0.000000 SOL` stranded rent)**:
  - Net pure profit harvested into `331`: **`+0.020185 SOL` (`+$1.45`, `107x` gas ROI)** across 19 Orca pools (`+0.012487 SOL` direct native delta + `+0.312175 USDC` + `+0.212194 USDT` + `+0.000170 JitoSOL` + `+0.000121 mSOL`, `0/9` stranded temp ATAs).
  - Sample Phase A/B receipts: `cbBTC` collect [`4dRpmhcGPwGmMK...`](https://solscan.io/tx/4dRpmhcGPwGmMKEHNjWZh4Zh7BtcUReBK6dvbhpDWfiGccvFJx7ASsmAuJ23jEdZuknwp6p9TtXXPe9TEr2s5AtH) & swap [`2t4jY2imZkjCBy...`](https://solscan.io/tx/2t4jY2imZkjCByvpUdy5g7g1pqGW3ckvbqQNMSffNoENKJ9sDErB9JNB39BFvWXBDFqFQZgQkXECqo6FJTernNSy); `HbDKK7` USDC sweep [`4WaFuv5An54Fw5...`](https://solscan.io/tx/4WaFuv5An54Fw59Zv7imPujFbhspehjsv4pprqHWDVJT1TvEwnGH6QVXdZnb9nDQw4oN1G4WnzoRB2a3o8dUqZTt).
- **`FLY` Hook Dry-Run Proof (`src/21_fly_hook_dryrun.ts`, `slot 475,599,307`)**:
  - Independently proved `7C95pQAt` transfer hook program `8h5bqpsB` `ProgramData` permanently closed (`2024-10-08`, `UnsupportedProgramId` / Orca SBF OOM) with PDA authority — `0.000000 SOL` executable profit; struck from `+EV` tables.
- **Wave 8 Live Production Command Center (`https://torosol.fun/?tab=fleet`)**:
  - Deployed & independently verified (`[wave8-live-pass]`): Worker `etag: 33670d0c43076f45d87212818d61ece44ec38ce33d60a7f9a72fe6554333be35`, live `captureModel` DN/+EV Efficiency Strip (`13/13` finite fields), `EXTERNAL LP ZERO-IL TOLL` badge, full-canvas `NavCurveChart` scrub, `KBI 98.8/98.8`, `$25.79k` 24h DEX vol, `0` console/network/overflow errors.

