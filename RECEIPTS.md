# toroSOL On-Chain Receipts

Independently verifiable Solana mainnet proof snapshot generated directly from live RPC state at **slot `475526296`** (`2026-11-29T22:27:59.939Z`).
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
| **On-Chain NAV Floor** | **`1.310186 SOL / toroSOL`** (**`+31.02%`** in SOL since `1.000000` launch) |
| **Total SOL Backing (TVL)** | `7.898210 SOL` (`0.4818 SOL` gross reserve, `7.4181 SOL` in validator and transient stake accounts) |
| **SOL available for immediate withdrawal** | `0.479529330 SOL` from the reserve after stake-account rent |
| **Circulating Supply** | `6.028314 toroSOL` |
| **Total Permanently Burned** | **`1.5115 toroSOL`** (`1.4245` keeper + `0.0870` init) |
| **Epoch and next boundary** | Epoch `1100` (`75.5%`) · Epoch `1101` in `~11.7h` |
| **Matador Arb Engine** | `1754 waves · 1727 sniped / 19 unsniped (98.9% all-time)` |

### Validator and transient stake accounts

| Validator | Validator Stake Account (VSA) | VSA Balance | Transient Stake Account (TSA) | TSA Balance |
|---|---|---|---|---|
| [`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`](https://solscan.io/account/MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9) | [`359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC`](https://solscan.io/account/359PASXFFmtQ3Sax4FJRjPhFoUgTJpkGZkXA4A9H9sCC) | `2.9147 SOL` (act epoch 1099) | [`5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE`](https://solscan.io/account/5NQF7UCSTUrDpH2MWsnjvt5Tm56zKz2Rc1mymSBFHXuE) | `4.5033 SOL` (act epoch 1100) |

---

## 3. Concentrated Orca Whirlpool

| Pool | Address | Live Spot | Depth (Bid / Ask) | Liquidity (`L`) | Fees |
|---|---|---|---|---|---|
| **SOL / toroSOL** (`ts=8`) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) | `1.340754 SOL` (`+2.33%` vs NAV) | `0.4696 SOL / 0.904 toroSOL` | `1816.0B` | `0.30%` (`25%` proto rake) |

---

## 4. Recent Confirmed Mainnet Transactions (Live Proof)

| UTC Timestamp | Action | On-Chain Result | Solscan Receipt |
|---|---|---|---|
| `2026-11-29 22:27:52 UTC` | `rebalance:atomic-zero-loss-lp-to-sol` | - | [`3GfSDw1W2ZXtn9...`](https://solscan.io/tx/3GfSDw1W2ZXtn9HsKKsUzmaQ1qkDDbKNsR76kXmyv5jSEbEDxwNwNqN4E551wXCJu4fbm3vqppFxCfZC5PDXHuQT) |
| `2026-11-29 22:27:32 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01924 / burned 0.00096 toroSOL · NAV 1.309996 → 1.310186 | [`4KHgE6NjzBQWKD...`](https://solscan.io/tx/4KHgE6NjzBQWKDf7P9ccGJ8L8bvZvegB7VxLNyXPADhUm7Atsm9K6G4ujMKhqoCww76QcjkbhYWN36opwhPbgCaF) |
| `2026-11-29 22:27:29 UTC` | `muleta:1tx-walk+anchor[-2952,-2928]` | Wave #1754 · 1.34068 -> 1.34236 · L=1817B | [`2DDvpVoBW68Zne...`](https://solscan.io/tx/2DDvpVoBW68Zne4u4Lj8XohF9zSuh5ZVEkuESjDuYkZqJ9GDpfm3qAzJkMw1cvys2wNjDYQwLMqkXjxfEYPWyVM3) |
| `2026-11-29 22:27:01 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 692B→1148B · recycled 0.954 toroSOL -> +1.25 SOL | [`52SKXZaT48B7o5...`](https://solscan.io/tx/52SKXZaT48B7o5j5oH8CmUyE3mzgeAfubYXqopFVP45aoNUpSsWWTjYz4BF7LVthPBcNPpNXi7i6Y4CKnRzorYzZ) |
| `2026-11-29 22:26:58 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00734 / burned 0.00037 toroSOL · NAV 1.309924 → 1.309996 | [`W6etvPHhFSEVdM...`](https://solscan.io/tx/W6etvPHhFSEVdMPG9EPizJsvrGMJE8Z8AvVPGqKqCkfHU7Rsg2QQT4Pf9UE5kEmwmjtmYxKPwHVqojcAm42Nba8) |
| `2026-11-29 22:26:53 UTC` | `muleta:1tx-walk+anchor[-2984,-2920]` | Wave #1753 · 1.34057 -> 1.34229 · L=692B | [`59p5Ucn25kSgZg...`](https://solscan.io/tx/59p5Ucn25kSgZgw25t8t4UbC5XKnhqSTgBz6y9RiQxpBiYqqXzhszfuySZSoE2PZW1tBD1VzKHZ1t1Ht2PJvmTRX) |
| `2026-11-29 22:26:28 UTC` | `collect:lp+proto(est=0.01509)` | collect:lp+proto(est=0.01509) | [`3ZefLV7KQkpA26...`](https://solscan.io/tx/3ZefLV7KQkpA26v3bhF11LDGR4KLoLQS9Qvi5tsJsDUSeiyVpUYVyvh5exrUk17kavYqjqXZJaUZs3pLMHKuPWqg) |
| `2026-11-29 22:26:25 UTC` | `rebalance:withdraw-idle-toro` | redeemed 0.2239 idle toroSOL -> SOL | [`5qkSd7Frzjbz3z...`](https://solscan.io/tx/5qkSd7Frzjbz3zjK9mpX2bsQAuJuovS4BwGRXLQp3zBRZz2dDJVL5NnL6RKyoWpqq2G9HjDjDB8zSKe8D16rN3nQ) |
| `2026-11-29 22:26:21 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01075 / burned 0.00054 toroSOL · NAV 1.309816 → 1.309924 | [`5MiPn4EmtaZuP8...`](https://solscan.io/tx/5MiPn4EmtaZuP8TSVqbHSfAYpG6gDY6UT25NQZRrjwA2iueybB6kRB3amAupaVNJpzEKETnJ41TZotc5hTbQY1gq) |
| `2026-11-29 22:26:17 UTC` | `muleta:1tx-walk+anchor[-2960,-2920]` | Wave #1752 · 1.34034 -> 1.34218 · L=1013B | [`4uygacYfxDNhCP...`](https://solscan.io/tx/4uygacYfxDNhCPrH8gb7bx1oz58o26GYhreWLsPytK7pM7qPcp2dTHWJWgoCL2PTXqhkJR2MVSfo8ok6F8g4fJ73) |
| `2026-11-29 22:26:14 UTC` | `rebalance:atomic-zero-loss-lp-to-sol` | - | [`51VqNJhS2GUHYj...`](https://solscan.io/tx/51VqNJhS2GUHYjBu7kBB4CTXyJ45dFtsBYaW2sQYt3Rfc4pt57uqB4wGeAkyFXamukeCuFBLAa197WDFcq6hpDbi) |
| `2026-11-29 22:25:44 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.01484 / burned 0.00074 toroSOL | [`3huJksRivrtFfJ...`](https://solscan.io/tx/3huJksRivrtFfJFALqFuoVW2AZ864QKKQYSjW3NyPmUDCojc14HrwtV86pFDNFwd5MgpvqAxRLKZt1rRuNHXR163) |
| `2026-11-29 22:25:41 UTC` | `muleta:1tx-walk+anchor[-2952,-2920]` | Wave #1751 · 1.34034 -> 1.34202 · L=1339B | [`4A7MisAcJhLg92...`](https://solscan.io/tx/4A7MisAcJhLg92dGeL8XKeiaq3QvYkRYsfNr1Uo43z4nSt1j7xpJovwouB72Ktk5FuyEjhkb9FvAUZ1LDqyjrodW) |
| `2026-11-29 22:25:21 UTC` | `rebalance:atomic-lp-to-sol-boost` | L 716B→1107B · recycled 0.987 toroSOL -> +1.29 SOL | [`ajYuouzacuyuZq...`](https://solscan.io/tx/ajYuouzacuyuZq7yB6Qz1UaLFSALHp5zzNGjBCbQjTfzJnZwZuChC7DXfvuor4hjw38SY6nHwkvyyif2BBJUmQS) |
| `2026-11-29 22:25:09 UTC` | `burn:atomic-sweep-recoup-burn-crank` | swept 0.00758 / burned 0.00038 toroSOL · NAV 1.309592 → 1.309666 | [`3iMm3maWtKLk2J...`](https://solscan.io/tx/3iMm3maWtKLk2JWe48uAdYomiFMCEXpaMj49ZG83q3DBLmKsghLGtkr3JpBNbSNoC4dP2cXYki5fi2yhUokrSLsx) |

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
