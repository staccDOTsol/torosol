<a href="https://fullstacc.fun"><img src="https://fullstacc.fun/hero.svg" alt="FullStacc Radio, Night Shift 24/7. Listen live." width="100%"></a>

▶ **[Listen live: FullStacc Radio 24/7](https://fullstacc.fun)** · [Embed the player](https://fullstacc.fun/embed) · [Stream URL](https://fullstacc.fun/stream)

---

# toroSOL

**Given SOL, hold yielding-SOL.** A bot pays a toll to close an edge. The toll is burned. Your claim on SOL steps up. That step opens the next edge. You are not the liquidity provider. You are not staking.

That is the design. Below is the coin as it stands, every number with the time it was read and a way to read it again. The site is [torosol.fun](https://torosol.fun).

## The ratio

**20.213298508 SOL in the pool / 6.087208422 toroSOL = 3.321 SOL per toroSOL** (slot 485,870,121, 2026-12-25 16:51 UTC)

One line, no key, nobody to trust:

```bash
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp",{"encoding":"base64","dataSlice":{"offset":258,"length":16}}]}' | python3 -c "import sys,json,base64,struct; r=json.load(sys.stdin)['result']; a,b=struct.unpack('<QQ',base64.b64decode(r['value']['data'][0])); print('slot',r['context']['slot'],a/1e9,'SOL /',b/1e9,'toroSOL =',round(a/b,6))"
```

There is no quoted rate to believe. The pool program pays every exit by this division, minus the exit toll.

Every other state of the chain on this page comes from one read-only script (Python only, no key, nothing is sent; it also simulates both ways out and an entry):

```bash
python3 src/check_pool.py
```

## The line, from 1.0

Each row is one transaction that the pool program settled at that ratio.

| UTC | SOL per toroSOL | Transaction |
|---|---|---|
| 2026-11-24 19:40 | 1.000000 | [first entry, 4.5 SOL for 4.5 toroSOL](https://solscan.io/tx/34yPGhGPsToHLUBbDwPw1iECze7cz8xzCYdevEVYubRCCEKvnpLGpvXPQ5HA6EBWpGji5sZxMVHwJS6X3ww4VvbM) |
| 2026-11-30 00:00 | 1.322500 | [transaction](https://solscan.io/tx/3AonLnUJv3MDQFdDrCuADwZijZ3TdM6tszo9UbdVPFkt7svdKkz8Amn32C77vthe222wJckh27GpiYB3VtHWLko5) |
| 2026-12-01 00:00 | 2.071526 | [transaction](https://solscan.io/tx/494Vb76m6ChPDg9StrvD2HCyc1MzywP7crE48uC55mLKBZygPoervt66qKrBwXCZY83Tv91z7U3cG6nsKnAMQGhi) |
| 2026-12-03 00:00 | 2.857581 | [transaction](https://solscan.io/tx/5oscXX168mRGepxLGYFUAUpVrNeKSQg4wniNBHPjfRyLyZWFEV6aHaNKnvNA9j8ZzDqMM6RD6VrdSAgvQ5BVSder) |
| 2026-12-04 01:22 | 3.009386 | [transaction](https://solscan.io/tx/5PcKE7DW3LmaPegWt5F7w8s65GSsBCR6cg4xbTY2tebuuZMv49sfDgriQJUQxxNWiJ5gjJGdTz615udmB49Eo8BD) |
| 2026-12-12 21:33 | 3.282155 | [transaction](https://solscan.io/tx/EuZGnyGVgpkUHxTvWTAHj2AKmym9195wrpb2vwcVgGSWwXh1viW4qnekdXUSrJuykRVvffuvVaAtRDXMwfcNGAo) |
| 2026-12-19 07:49 | 3.289499 | [transaction](https://solscan.io/tx/3bBsuTDUX5pmmSaKtZ6Z7DjaqHtvTo8wJFz5KTg8gW7df8R2XRr46WXDrrTZemeELxYiSagNuxU3VPpuV6J4GoAS) |
| 2026-12-25 16:51 | 3.320619 | the command above |

The whole line was rebuilt from the chain on 2026-12-25: 60,068 transactions replayed from slot 473,464,968 to slot 485,888,803, 33,330 points, no step down anywhere. A second, separate replay agrees on every point.

- **From 1.0 to 3.321 in 31 days, +232.1%.** The slope of that line: 2,745% simple and about 146 million percent compound, both annualized over 31 days, on 20.213 SOL in the pool and a supply of 6.087 toroSOL. A figure of that size says how short 31 days are. It says nothing about the next 31.
- **The last 7 days:** from 3.289 to 3.321, +0.95%.
- For comparison, JitoSOL, an ordinary liquid staking token, went from 1.318434 to 1.318626 SOL in its last full epoch: 4.93% simple and 5.05% compound, annualized from that one epoch of 25.8 hours (pool `Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb`, this epoch's pair against the last epoch's pair in the same account).

How the slopes are made: `years = seconds since launch / 31,557,600`, `simple = (ratio - 1) / years`, `compound = ratio ^ (1 / years) - 1`, launch 2026-11-24 19:40:27 UTC ([pool creation](https://solscan.io/tx/yzpdV1Z3MKUqq5uXuL76oowQmPmmnMQKpVjQDb5F6SVMkaWSCkyxHDkMqpJBx5YNp23aYi7AVrgdyk7umkXt1nd)). They describe the past. They are not a forecast.

## Where the climb came from

- **The largest single step was the operator's own SOL.** On 2026-11-30 at 18:10:16 UTC the operator paid 2.147 SOL into the pool and burned the 1.516 toroSOL it got for it, in one [transaction](https://solscan.io/tx/2hh5Lt7SoaiRwQDNg6BxNxChicMQ44v3oAwVQvy97DqKbVHPQGGu5C1nRcEgE9qAWMnfi6jkdi3fsxJ6RCsYsuJY). The ratio went from 1.416 to 1.811, +27.9%. From 1 December on, no single step reached 1.2%.
- **Most of the rest is burned tolls, in many small steps.** Judged by 1,100 transactions drawn at random from all successful ones since the launch, the operator's own keys moved 46% of the toroSOL that changed accounts and so left a toll (95% range: 37% to 55%). Other keys moved 54%, four of them nine tenths of that; who owns those is not known. Every burn of tolls in the sample was sent by the operator, whose script collects them.
- **In the last seven days the operator paid nearly all of it itself.** 184 transactions touched the coin between 18 December 16:50 UTC and 25 December 16:51 UTC. 22.92 toroSOL were moved in them, 22.76 of it (99.3%) in transactions signed by the operator, mostly its own liquidity going in and out of the Orca pools. 0.086 toroSOL were burned: 0.081 of collected tolls and 0.005 that the operator had bought from the pool for it.
- **Staking is the small part:** at the ordinary rate of about 5% a year, 20 SOL make less than 0.1 SOL in 31 days.
- **The share that gets burned is the operator's choice.** No rule on the chain forces it. On 1 December the script burned 60% of what it collected and turned 40% into SOL ([example: 0.00166 collected, 0.00099 burned](https://solscan.io/tx/5iH5iP38jS3p8KHDnzSozojv8jqebM8Y18fwcfuN9imWzz9FhPC1aWoM7i1uhT6iCb6RcLsTzwGbyKrbVt3PcKMR)).

## What moves the line

- **Burning toroSOL without taking SOL out:** same SOL, fewer tokens. Whoever moves toroSOL from one account to another, every DEX trade included, leaves the transfer toll behind, 3% today. Collected and burned, it lifts the ratio for everybody who holds.
  - One crossing to look at: on 2026-12-03 at 19:37:35 UTC a bot paid 0.109894 SOL into the pool, got 0.037479 toroSOL for it and sold that on Orca for 0.109953 SOL. It kept 0.00005 SOL and left 0.001874 toroSOL as the toll, which was 5% then ([transaction](https://solscan.io/tx/W7FMfTfiY65DVCxZ48iGzh7GjF7u8cT471bjMMWqRj7TrKD74a9jaJ2AsT735XhUnaCJ6Qu6THf2rcQkSPuMXud)).
- A toll that is withheld or collected, but not burned, moves nothing. No crossing and no burn means no step. A quiet week adds zero.
- Entries and exits do not move it. They are settled at the ratio of that moment, so whoever leaves later is never paid at a worse ratio because others left first. The exit toll goes to the operator's token account; it lifts the ratio only if it is burned there. Only a loss of delegated SOL could lower the ratio: the program counts the SOL again at every update.
- The climb before your entry is not yours. You come in at today's ratio, and only later burns count for you.
- A holder has one asset's claim. Nobody sells your SOL when the price moves, as happens to a liquidity provider. Nobody promises you crossings either.

## The cap

What a one-shot holder is charged today for the way in and the way out, and so what the line has to climb after the entry before the claim is ahead of plain SOL:

| Way | Toll in | Toll out | Climb needed after the entry |
|---|---|---|---|
| Through the pool | 0.02% | 0.22% | 0.24% |
| On a DEX | 3% | 3% | 6.3%, plus the DEX's own toll and the price it gives |

**Can it get worse? Yes, and there is no ceiling in the coin.** The transfer toll is set by one plain wallet, `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth`. It was 5% on 3 December, 1% from epoch 1117 and 3% since epoch 1120. A change is visible in the mint account at once and takes effect two epoch boundaries later. The same wallet can set the pool's entry toll at any time. The pool's exit toll can rise by at most half of itself and at most 0.5 percentage points per change, also after two epoch boundaries ([source of the pool program](https://github.com/solana-program/stake-pool/blob/main/program/src/state.rs)).

The tolls that a program moves by itself, inside fixed bounds, exist on other coins, not on toroSOL: see [levers](https://github.com/staccDOTsol/toro-protocol#the-levers-tolls-that-move-by-themselves) in toro-protocol.

## The ways out

1. **Instant, from the reserve: small amounts only.** The reserve holds 0.050 SOL, of which 0.0495 can be paid out, about 0.0149 toroSOL. Simulated on 2026-12-25 at slot 485,874,773, nothing sent: 0.01 toroSOL pays 0.033139 SOL, 3.313879 per toroSOL.
2. **Through a stake account: from about 0.302 toroSOL upward.** That is the way for 20.16 of the 20.21 SOL. The pool hands you a piece of its stake in your own name. It is free from the next epoch boundary on. An epoch is about 26 hours long now, so that is the longest wait. It is a wait, not a lock. Simulated at slot 485,874,957: 0.331264 toroSOL gives 1.097767 SOL, also 3.313879 per toroSOL. Below 1 SOL the network makes no stake account, hence the lower limit.
3. **Between those two sizes** there is no direct way in one piece. What remains is several small exits as the reserve fills again, or a DEX.
4. **On a DEX: next to nothing.** The two Orca pools held $1.12 and $60.07 on 2026-12-25 at about 17:26 UTC, without a trade in the 24 hours before ([SOL pool](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up), [USDC pool](https://www.geckoterminal.com/solana/pools/559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3)). A sale leaves 3% behind.

Both pool ways with the public tool, version 3.0.0 or later (`cargo install spl-stake-pool-cli`; older versions do not know `--program-id`):

```bash
P="spl-stake-pool --program-id SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY"

# what the pool holds
$P -v list 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# instant, for small amounts
$P withdraw-sol 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp <YOUR_SOL_ADDRESS> <TOROSOL_AMOUNT>

# as a stake account, from about 0.302 toroSOL
$P withdraw-stake 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp <TOROSOL_AMOUNT>
```

## Where the SOL is

| Place | SOL |
|---|---|
| Delegated to validator [`5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK`](https://solscan.io/account/5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK), voting on 2026-12-25 | 19.160052399 |
| Delegated to validator [`B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9`](https://solscan.io/account/B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9), voting on 2026-12-25 | 1.003785836 |
| Reserve [`FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS`](https://solscan.io/account/FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS) | 0.050304873 |

The three rows add up to 20.214143108 SOL. The pool's own count, 20.213298508, is from its last update in epoch 1123; the next update counts again. Simulated, it gives 3.321186 SOL per toroSOL.

None of it is with Holosol (`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`), the validator earlier versions of this page named. Holosol last voted on 2026-11-30 at 14:21:49 UTC.

## Who holds it, and who holds which key

178 owners hold toroSOL (2026-12-25 17:07 UTC). The largest has 35.4%, the five largest 84.6%. 24 plain wallets hold 96.1%; the operator keys named here hold 0.01%.

| Key | Holder | What it can do |
|---|---|---|
| Making new toroSOL | `yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k`, an address of the pool program itself | only against SOL or stake that comes in |
| Freezing accounts | none | |
| Pool manager and staker | `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth`, a plain wallet | set the pool tolls, choose validators, or demand a second signature for the instant way out (`SetFundingAuthority`, not set today). It cannot take the pool's SOL: the program has no instruction for that |
| Changing the transfer toll, collecting it | the same wallet | see "The cap" and "Where the climb came from" |
| Upgrading the pool program | `47SND7bGKvNXrqfP1bjsLCbwTgZhFBzAgmZ42QSkRScz`, not ours | the program is Sanctum's |

This page describes a mechanism. It is not advice.

---

## Around toroSOL: what is alive and what is closed

Read from the chain on 2026-12-25 at slot 485,880,531.

| Program | State |
|---|---|
| Sanctum's stake pool program [`SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY`](https://solscan.io/account/SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY) | alive. toroSOL depends on this one and on Token-2022, on nothing else in this table |
| toro-protocol [`62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP`](https://solscan.io/account/62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP) | alive, last deployed 2026-12-13. Runs nine small coins |
| toro-protocol, earlier address [`toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG`](https://solscan.io/account/toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG) | [closed on 2026-12-07](https://solscan.io/tx/4TdAYpLMa9nQE8xo3kFugVkbJwM7Lw5QywNDLKmifjC8XJogQmescpPBLZ6FoJ9AogXkFK53YUpMJXuZ2z2DryV1), for good |
| BlenderVaults `8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ`, BlenderVenue `9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7`, BlenderBinary `55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen` ([code](https://github.com/staccDOTsol/blender-vaults)) | closed. The vault `DjZvjPiaZKgmfmgZoypAME6xJKPware2RTb1d62bxFon` and its market accounts are leftovers that no program can use |

**toroUSDC and toro2USDC cannot be paid out.** Their vaults answer only to the closed address `toroWtvp…`. 37.691622 USDC sit in the first (supply 16.718758 toroUSDC), 16.302822 toroUSDC in the second (supply 0.229674 toro2USDC), and no living program can release them: a closed program address [cannot be deployed to again](https://solana.com/docs/programs/deploying). Do not buy either coin as a dollar coin. tUSDC (`4RnKJDZ3EKsWnFqQ5zVgFeZfuf9WPFLfX8ZG7uRzSkHf`, supply 0.019408) is empty as well: its vault was drained on 18 December through a hole in its own test program, and it is no longer a claim on anything. The full list of coins, with escrow, supply, tolls and state, is in [toro-protocol](https://github.com/staccDOTsol/toro-protocol).

## Addresses

| What | Address |
|---|---|
| toroSOL mint (Token-2022, 9 decimals) | [`Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt`](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) |
| Stake pool | [`3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp`](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| Orca pool SOL / toroSOL (tick spacing 8, toll 0.05% on 2026-12-25) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) |
| Orca pool USDC / toroSOL (tick spacing 64, toll 0.30% on 2026-12-25) | [`559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3`](https://www.geckoterminal.com/solana/pools/559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3) |
| Orca configuration of both pools (25% of the pool toll goes to it) | [`2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z`](https://solscan.io/account/2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z) |

[`RECEIPTS.md`](./RECEIPTS.md) and [`receipts.json`](./receipts.json) hold the dated snapshot of 1 December with its transactions, and today's reading on top.

## Disclosures

- **Nobody has audited toroSOL, its scripts or toro-protocol.** Do not treat any of it as audited financial infrastructure. The pool runs on Sanctum's deployment of the open source SPL stake pool program; that program family has [published audits](https://github.com/solana-labs/solana-program-library#audits).
- **The operator trades in its own coin, on purpose.** A large part of the DEX volume in toroSOL and the paired pools is declared flow of the operator's scripts (`src/03_keeper_service.ts`, `src/08_fleet_inducer.ts`): they move prices apart so that bots cross. How much of the volume that was is written above.
- **The ratio is not the DEX price.** In pools this thin the two can be far apart.
- **Research forks:** links to `staccDOTsol/agave` or `staccDOTsol/lean-svm-jit` mean personal research forks and local test tools, not changes to Solana's validator or consensus.

## What the code does

1. **Collect, burn, update** (`src/03_keeper_service.ts`): one transaction collects withheld tolls, burns a share of them and sends the pool update, so that the new ratio counts at once.
2. **Open edges** (`src/03_keeper_service.ts`, `src/08_fleet_inducer.ts`): the script shifts its own Orca liquidity so that the pool price and the ratio differ, and arbitrage bots close the gap. Each crossing leaves the transfer toll.
3. **Simulation first** (`src/tx.ts`): every transaction is simulated with signature check before it is sent, with a second RPC endpoint and a stop when the operator's own balance falls too far below its high.

How much of this runs shows in the counts. Successful transactions that touched toroSOL: 15,103 on 2 December, 10 on 24 December.

---

## Repository Layout

| File | Purpose |
|---|---|
| `src/check_pool.py` | Everything on this page that is a state of the chain: ratio, tolls, reserve, validators, keys, holders, simulated exits and entry. Python only, no key |
| `src/config.ts` | Program IDs, env-backed RPC/API config, deployment state persistence |
| `src/sanctum.ts` | Zero-dependency `SP12tWFx` StakePool + Token-2022 TransferFee & Burn builders/parsers |
| `src/whirlpool.ts` | Zero-dependency Orca Whirlpool v2 (`DynamicTickArray`, `reposition_liquidity_v2`, `swap_v2`, CLMM math) |
| `src/tx.ts` | Mandatory `sigVerify: true` simulation gate, fast polling + rebroadcast confirmation |
| `src/01_deploy_lst.ts` | Deploy the Token-2022 mint, the Sanctum stake pool and the first SOL in it |
| `src/02_deploy_orca_pool.ts` | Deploy primary `SOL/toroSOL` Orca Whirlpool (`ts=8`, 25% protocol rake) |
| `src/05_deploy_usdc_pool.ts` | Deploy secondary `USDC/toroSOL` Orca Whirlpool (`ts=64`, 25% protocol rake) |
| `src/03_keeper_service.ts` | Keeper for both Orca pools: collects, burns, updates, moves the liquidity |
| `src/04_knobs.ts` | Live cockpit CLI (`status`, `harvest-burn`, `collect-fees`, `set-orca-fee`, `set-uri`, `jup-check`) |
| `src/06_receipts.ts` | Writes `RECEIPTS.md` and `receipts.json` anew from the chain (`bun run receipts`). It still carries the wording of 1 December |
| `RECEIPTS.md` / `receipts.json` | Dated readings with links to the transactions |
| `toro.json` | Token-2022 off-chain metadata JSON |

---

## Quick Start

```bash
cp .env.example .env
# Populate RPC_URL, BACKUP_RPC_URL, JUPITER_API_KEY, and keypair paths in .env
bun install

# State of the pools and the keeper
bun run knobs status

# Dry-run keeper tick (simulates without broadcasting)
DRY_RUN=1 bun run keeper --once

# Run the keeper (sends transactions with the configured keys)
bun run keeper
```

## License

MIT
