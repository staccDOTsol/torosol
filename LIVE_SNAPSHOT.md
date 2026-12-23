# toroSOL live mainnet snapshot

Independent finalized reads at **2026-12-23T16:15:29Z**, slot `485061703` / snapshot context `485061711`, epoch `1122`. RPC: local Holosol `127.0.0.1:18899`. Machine-readable copy: [`live_snapshot.json`](./live_snapshot.json). Remeasure at **2026-12-23T16:20:40Z**, slot `485063152`, confirmed the same flagship totals, mint supply, `lastUpdateEpoch 1122`, Token-2022 fee `300` bps, and programData live/archive split.

This snapshot replaces stale README claims that still cite epoch `1102`, Holosol as the live pool validator, `0.50%` withdrawal, and legacy `toroWtvp` / Blender as live programs. Historical receipts in [`RECEIPTS.md`](./RECEIPTS.md) remain the 2026-12-01 record.

NAV floor is stake-pool `totalLamports / poolTokenSupply`. DEX spot is a separate Orca price. Neither number is a future-return guarantee.

## Flagship stake pool

| Field | Live value |
|---|---|
| Stake pool | `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` owner `SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY` |
| Mint | `Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt` owner Token-2022 `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` |
| `totalLamports` | `20370775422` (`20.370775422 SOL`) |
| `poolTokenSupply` | `6135612343` |
| Mint supply | `6135612343` (matches pool supply) |
| NAV R/S | `3.320088408981806` |
| `lastUpdateEpoch` | `1122` |
| `lastEpochTotalLamports` | `20364201180` |
| `lastEpochPoolTokenSupply` | `6135612343` |
| Last-epoch R/S | `3.319016919840628` |
| Manager / staker | `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` |
| Mint authority | `yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k` |
| Freeze authority | `None` |
| Token-2022 transfer fee | newer `300` bps epoch `1120`; older `100` bps epoch `1117` |
| Epoch fee | `0/100` |
| Stake / SOL deposit fee | `0/10000` |
| Stake / SOL withdrawal fee | `22/10000` (`0.22%`) |
| Stake / SOL referral | `100` |
| Validator list | `9mzC5oFsYvDehZzJHVc39kZeGTekLXRrhP54R2UUUq5k` |
| Reserve stake | `FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS` lamports `210680854` |
| Live rent exemption for 200 bytes | `844600` |
| Reserve liquid after live rent | `209836254` lamports |

`src/config.ts` still has deploy-time `INITIAL_WITHDRAWAL_FEE = 50/10000`. That is not the live pool fee.

## Live pool validators

| Vote | Pool active stake | Vote status | Node | Commission | Last vote |
|---|---|---|---|---|---|
| `5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK` | `19157311703` | current, lastUpdateEpoch `1122` | `8h831APNLqSunofNt2rfyHpuo4hnnJiLoPo8Yt5JQwaz` | `0` | `485061875` |
| `B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9` | `1003627465` | current, lastUpdateEpoch `1122` | `AsMpvJ3DZ2Ydu1WTRMAyMH4QjSLiUG39rKzfzvtE1bWr` | `0` | `485061875` |

Holosol vote `MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9` exists, node `EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv`, commission `0`, last vote `475793801`, and is **delinquent**. It is **not** in the live validator list.

## UpdateStakePoolBalance provenance

Successful finalized updates used for the current epoch window:

| Slot | UTC | Signature | Instruction |
|---|---|---|---|
| `484805824` | `2026-12-23T00:52:43Z` | `36QJhupp4XGoF5JK3DJ78RSUSSEpJsomGZ9VpXqr4ubKFPSXB4RQZVo2MedkGMAHDgFGoPGKebbpgJ3qCqPJWtTX` | data base58 `8` (discriminator `7`), pool account 0 |
| `484252922` | `2026-12-21T15:36:26Z` | `2FXFF4aTdCAuV1WHbH9RPiSGcmsegdmmpAUknJD1cWUJoGjLBy3Nd9Dt8ACpaxASzh6RV3gDkxVUSPqRoJP7pFiF` | data base58 `8` (discriminator `7`), pool account 0 |

Tx fee payer / accounts[0] is manager `331n...`, not the pool. Pool identity is instruction account 0. Data `9` is `UpdateValidatorListBalance` (discriminator `8`) and is not an APY point.

Local adaptor test after requiring account 0, discriminator 7, and snapshot-slot bound: `cd src/adaptors && SOLANA_RPC=http://127.0.0.1:18899 npm run test --adapter=torosol` passed 16/16. Output sha256 `266676ce9a3416d681645550c0753bb6015993bef7cdf392c5c40476ca3d3fbe`. Reported `apyBase` `8.870054681622674` over `2026-12-21T15:36:26Z` to `2026-12-23T00:52:43Z`, `lastUpdateEpoch 1122`, `previousUpdateEpoch 1120`, `skippedEpochs 1`. That local test is not a merged DefiLlama yields listing.

## Orca pools

| Pool | Live state |
|---|---|
| SOL/toroSOL `3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up` | tick spacing `8`, fee rate `500`, protocol fee `2500`, liquidity `262500000`, tick `-12312`. 1 toroSOL = `3.4250559232427995` SOL spot. |
| USDC/toroSOL `559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3` | tick spacing `64`, fee rate `3000`, liquidity `0` (inactive) |

Spot premium vs NAV: `(3.4250559232427995 / 3.320088408981806 - 1) * 10000 = 316` bps, matching live `https://torosol.fun/api/assets` `premiumBps 316` at `2026-12-23T16:14:55Z`. Spot is not the redemption floor.

## Program status

Executable program accounts are not proof of a live program. ProgramData must still exist.

| Program | Address | ProgramData | Live? |
|---|---|---|---|
| SPL stake pool | `SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY` | `Cn5fegqLh8Fmvffisr4Wk3LmuaUgMMzTFfEuidpZFsvV` present, deploy slot `469964062`, upgrade authority `47SND7bGKvNXrqfP1bjsLCbwTgZhFBzAgmZ42QSkRScz` | live |
| Wave 4 `toro_protocol` | `62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP` | `5BB2Q8MtChtNcJVX89NNoy7nTZtUwi4DtvXUgDKhK3Sb` present, space `765965`, deploy slot `481081632`, upgrade authority `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` | live |
| Wave 4 config | `BGVjJcqdaGMJVZ1x8Ry4JqoF6bW2TQhtaJobZqKVVR1g` | owned by Wave 4, lamports `4037600` | present |
| Wave 4 router | `8v2QTCfHZUPs44UsyvLuMfKdnWTw1V85FyjFcePJppE8` | owned by Wave 4, lamports `3769800` | present |
| Stars War | `Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7` | `27fv9VozmthWDyeGEfEsQwsicA6ZNmh9bwTcWGyA6anx` present, deploy slot `413754493` | live |
| wrap_nav | `Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K` | `2Y19hpL23o5wj9Bq8v5iKzeuZEdSp5FvnXQMtoVWgnmn` present, deploy slot `481079845`, upgrade authority `331n...` | live |
| Legacy `toro-protocol` | `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` | `4jGmdfREbvB4s4sfF8HD2JMnbbJBQ6TeE73j8YvZoYcw` **missing** | archive |
| Legacy `62c8` | `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm` | `5unAQ14P36XYearPrS4SMvmcYgGoy34q275RjRKuXkqv` **missing** | archive |
| BlenderVaults | `8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ` | `BjBYHqV5ZPif7TvHHvmv6muwNR3Kx8RAWeHp83QvMHhH` **missing** | archive |
| BlenderVenue | `9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7` | `FojdqmywCxCFtv57pFUmE45R5modN1YgaP2LJ2UH8mTp` **missing** | archive |
| BlenderBinary | `55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen` | `GR9762qCcujzRHrHLLYUnDP3N2hD7vxoorLUwRfuHayE` **missing** | archive |
| llms BlenderVaults | `HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM` | `9HF1NrPrfcUW8qVXbqz6bE2Cm6rEPQcjJhBb1PjdG5Fr` **missing** | archive |
| llms BlenderBinary | `9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC` | `DLz7bGrg1nCxfRkbbeRKqMrj3adESEnthPYQk6WSBSHX` **missing** | archive |
| llms BlenderVenue | `34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT` | `7fLqcBiZsi1czbqQED8P3t4oYogsLxRVWLu892EsvcCD` **missing** | archive |
| llms BlenderKernel | `GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v` | `AvxfGokWTud6RcAELGV99mFYv8DkTA2qb6PWNhMQrX27` **missing** | archive |
| ray-gauges Reactor | `6cTQx6vvnJomCoKVa5buNyjzUGu2B8odyG4eD9D6mfwL` | `6dVEFs4vWBBViBDgy6sSt7jygsrFnn6SG8J2rDNVpyeV` **missing** | archive |
| ray-gauges Gauge | `5KTyVWiK4uT5HXqZdg9Cr2vxERi6AFTjXvHjiYrc8YXH` | `AnEVxuhDyBSE6oVvoCeAd8GmVBd5qCLbWJ728eZre41v` **missing** | archive |

Live `https://torosol.fun/llms.txt` labels Blender v1 / Wave 3 and legacy `toro-protocol` as archive, and labels Wave 4, wrap_nav, Stars War, and the flagship stake pool as live. Those live labels match programData presence for Wave 4 `62sN...`, wrap_nav `Fwd8...`, and Stars War `Hbu4...`. The same file also labels ray-gauges Reactor `6cTQx6vvnJomCoKVa5buNyjzUGu2B8odyG4eD9D6mfwL` and Gauge `5KTyVWiK4uT5HXqZdg9Cr2vxERi6AFTjXvHjiYrc8YXH` as live T22; both program accounts are executable while programData `6dVEFs4vWBBViBDgy6sSt7jygsrFnn6SG8J2rDNVpyeV` and `AnEVxuhDyBSE6oVvoCeAd8GmVBd5qCLbWJ728eZre41v` are missing, so that live label is not chain proof.

llms.txt archive Blender IDs are a different generation from the README table: Vaults `HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM`, Binary `9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC`, Venue `34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT`, Kernel `GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v`. All four program accounts remain executable and all four programData accounts are missing. README-era BlenderVaults `8gyrz...`, Venue `9ENg...`, and Binary `55U6...` are likewise executable with missing programData.

Live `https://torosol.fun/api/assets` at `2026-12-23T16:14:55Z` still labels some assets with missing programData `5unAQ14...`; that API field is not chain proof.

## App and RPC

- `https://torosol.fun` HTTP 200.
- `https://torosol.fun/api/assets` toroSOL row: `currentFeeBps 300`, `tvlSol 20.3708`, `navFloorSol 3.320088`, `spotPriceSol 3.425056`, `solWithdrawalFeeBps 22`.
- `https://torosol.fun/api/rpc/health` at `2026-12-23T16:14:43Z`: Holosol promoted-auth, 4/5 healthy, publicnode 429, last-resort public mainnet-beta.
- GitHub `src/config.ts` default `RPC_URL` remains `https://api.mainnet-beta.solana.com`. `.env.example` still points at Helius. Live app RPC is Holosol, not those defaults.
- DefiLlama protocol `torosol` id `9733` TVL last point `1195` USD / `20.37078` SOL. Yields listing still has no `project=torosol` pool. Upstream adaptor path remains unpublished until PR merge.

## What this snapshot does not claim

- No funds were moved.
- No keeper, deploy, or Cloudflare change.
- Local adaptor PASS and an open yield PR are not a merged yields listing.
- DEX volume and marketing APR are not the canonical R/S APY.
