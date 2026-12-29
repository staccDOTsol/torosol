> **Support independent research (one-time or monthly):** [Sponsor on GitHub Sponsors](https://github.com/sponsors/staccDOTsol)

<a href="https://fullstacc.fun"><img src="https://fullstacc.fun/hero.svg" alt="FullStacc Radio, Night Shift 24/7. Listen live." width="100%"></a>

▶ **[Listen live: FullStacc Radio 24/7](https://fullstacc.fun)** · [Embed the player](https://fullstacc.fun/embed) · [Stream URL](https://fullstacc.fun/stream)

---

# toroSOL

**Given SOL, hold yielding-SOL.** A bot pays a toll to close an edge. Part of the toll is burned. Your claim on SOL steps up. That step opens the next edge. You are not the liquidity provider, and the climb is not a staking yield.

That is the design. Below is the coin as it stands, every number with the time it was read and a way to read it again.

Live: [torosol.fun](https://torosol.fun/), every coin of the family that can be traded right now, SOL in and SOL out · [toroSOL's own page](https://torosol.fun/a/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt), with its line, the way in and the way out · [make a coin of your own](https://torosol.fun/create) · the same numbers as JSON, for [toroSOL](https://torosol.fun/v1/assets/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) and for [every coin on the site](https://torosol.fun/v1/assets)

## Straight questions

| Question | Answer |
|---|---|
| What is one toroSOL worth? | The SOL in the pool divided by all toroSOL: 3.3248 SOL on 26 December 2026. [Check it in one line](#the-ratio) |
| Can I get out? | Yes, at once and in SOL, up to about 18 SOL in one transaction. It costs 0.22% up to about 0.065 SOL and 0.32% from about 1 SOL up. In between it is a flat 0.0033 SOL, 4.8% at its worst, for 0.07 SOL. Nothing is locked. [Every size, tried](#the-ways-out) |
| What makes the number rise? | Burned toroSOL: the same SOL for fewer tokens. 74% of the climb is burned tolls, 22% is toroSOL that the operator bought with SOL and burned. [The whole climb](#where-the-climb-came-from) |
| Who has paid for the climb so far? | Nearly all of it the operator. Other traders left half of all tolls, but they had earned the money in the operator's own Orca pool: it gave them 35.6 SOL more than the ratio says, and the tolls they left there were worth 36.6 SOL. [The count](#where-the-tolls-went) |
| Who gets the toll? | The operator's key takes out all of it. Since 30 November its script burns 60% of what others leave and keeps 40%. The toll on its own moves it mostly takes back. Since the launch 14.5% of all tolls were burned |
| Are holders paid with the deposits of newcomers? | No. Whoever enters gets toroSOL at the ratio of that moment and leaves the ratio where it was |
| Does it go on? | Only while somebody trades and the tolls get burned. Right now hardly anybody does: from 19 to 25 December 99.5% of the toll was the operator's own, and neither Orca pool had a trade in the 24 hours before 26 December, 02:00 UTC |
| Is it staking income? | Hardly. The pool's SOL is staked, at the ordinary rate of about 5% a year, and that is the small part of the climb: about 0.1% a week |
| Can the operator take the SOL? | No. The pool runs on Sanctum's stake pool program, which has no instruction for that. Only Sanctum could change the program |
| What is the worst the operator can do? | Raise the toll on transfers, which has no ceiling (it shows on the chain two epochs ahead). Raise the pool's tolls, the exit toll only in small steps. Demand a second signature for entries and for the way out of the reserve: then whoever holds less than about 1 SOL could only sell on a DEX, and that is 174 of the 178 owners, among them 20 of the 24 ordinary wallets. From about 1 SOL up, the way out through the stake has no such switch. Or stop burning: then the number stands still |
| How big is it? | Small: 20.24 SOL and 178 owners. The largest holds 35.4%, the five largest 84.6% |
| Is it audited? | toroSOL, its scripts and toro-protocol are not. The stake pool program family was, [last in December 2023](https://github.com/solana-labs/solana-program-library#audits). Sanctum last changed the program that this pool runs on in November 2026, and it is [not listed as a verified build](https://verify.osec.io/status/SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY) |

## The ratio

**20.237389490 SOL in the pool / 6.086818608 toroSOL = 3.3248 SOL per toroSOL** (slot 486,022,227, 2026-12-26 01:59 UTC)

One line, no key, nobody to trust:

```bash
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp",{"encoding":"base64","dataSlice":{"offset":258,"length":16}}]}' | python3 -c "import sys,json,base64,struct; r=json.load(sys.stdin)['result']; a,b=struct.unpack('<QQ',base64.b64decode(r['value']['data'][0])); print('slot',r['context']['slot'],a/1e9,'SOL /',b/1e9,'toroSOL =',round(a/b,6))"
```

There is no quoted rate to believe. The pool program pays every exit by this division, minus the exit toll.

The other numbers come from two read-only scripts, Python only, no key, nothing is sent. The first reads the state of the chain and simulates an entry and two exits. The second counts the tolls of the last seven days, or of any day you name:

```bash
python3 src/check_pool.py
```

```bash
python3 src/toll_books.py
```

## The line, from 1.0

Each row is one transaction of the pool program at that ratio.

| UTC | SOL per toroSOL | Transaction |
|---|---|---|
| 2026-11-24 19:40 | 1.000000 | [first entry, 4.5 SOL for 4.5 toroSOL](https://solscan.io/tx/34yPGhGPsToHLUBbDwPw1iECze7cz8xzCYdevEVYubRCCEKvnpLGpvXPQ5HA6EBWpGji5sZxMVHwJS6X3ww4VvbM) |
| 2026-11-30 00:00 | 1.322500 | [transaction](https://solscan.io/tx/3AonLnUJv3MDQFdDrCuADwZijZ3TdM6tszo9UbdVPFkt7svdKkz8Amn32C77vthe222wJckh27GpiYB3VtHWLko5) |
| 2026-12-01 00:00 | 2.071526 | [transaction](https://solscan.io/tx/494Vb76m6ChPDg9StrvD2HCyc1MzywP7crE48uC55mLKBZygPoervt66qKrBwXCZY83Tv91z7U3cG6nsKnAMQGhi) |
| 2026-12-03 00:00 | 2.857581 | [transaction](https://solscan.io/tx/5oscXX168mRGepxLGYFUAUpVrNeKSQg4wniNBHPjfRyLyZWFEV6aHaNKnvNA9j8ZzDqMM6RD6VrdSAgvQ5BVSder) |
| 2026-12-04 01:22 | 3.009386 | [transaction](https://solscan.io/tx/5PcKE7DW3LmaPegWt5F7w8s65GSsBCR6cg4xbTY2tebuuZMv49sfDgriQJUQxxNWiJ5gjJGdTz615udmB49Eo8BD) |
| 2026-12-12 21:33 | 3.282155 | [transaction](https://solscan.io/tx/EuZGnyGVgpkUHxTvWTAHj2AKmym9195wrpb2vwcVgGSWwXh1viW4qnekdXUSrJuykRVvffuvVaAtRDXMwfcNGAo) |
| 2026-12-19 07:49 | 3.289499 | [transaction](https://solscan.io/tx/3bBsuTDUX5pmmSaKtZ6Z7DjaqHtvTo8wJFz5KTg8gW7df8R2XRr46WXDrrTZemeELxYiSagNuxU3VPpuV6J4GoAS) |
| 2026-12-26 00:41 | 3.324789 | [the update of the new epoch](https://solscan.io/tx/2kT5tiRjpRhtT4n8YK7JPxnQBvvP64xBojVJgGj9h8vNFBZufD3dFg9yCeskBs4qxLE8abARHp13eh6abGvEJAiT), a step from staking rewards alone |

The whole line was rebuilt from the chain on 2026-12-25: 60,068 transactions replayed from slot 473,464,968 to slot 485,888,803, 33,330 points, no step down anywhere. A second, separate replay agrees on every point.

- **From 1.0 to 3.325 in 31 days, +232.5%.** The slope of that line: 2,716% simple and about 125 million percent compound, both annualized over 31 days, on 20.237 SOL in the pool and a supply of 6.087 toroSOL. A figure of that size says how short 31 days are. It says nothing about the next 31.
- **The last 7 days:** from 3.289 to 3.325, +1.07%.
- For comparison, JitoSOL, an ordinary liquid staking token, went from 1.318434 to 1.318626 SOL in its last full epoch: 4.93% simple and 5.05% compound, annualized from that one epoch of 25.8 hours (pool `Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb`, this epoch's pair against the last epoch's pair in the same account).

How the slopes are made: `years = seconds since launch / 31,557,600`, `simple = (ratio - 1) / years`, `compound = ratio ^ (1 / years) - 1`, launch 2026-11-24 19:40:27 UTC ([pool creation](https://solscan.io/tx/yzpdV1Z3MKUqq5uXuL76oowQmPmmnMQKpVjQDb5F6SVMkaWSCkyxHDkMqpJBx5YNp23aYi7AVrgdyk7umkXt1nd)). They describe the past. They are not a forecast.

## Where the climb came from

Counted from the chain, not sampled: every successful transaction that names the coin or its pool, 60,091 of them, from the launch to 2026-12-26 00:55 UTC (slot 486,004,507). The books end at exactly the supply that the chain shows.

| What lifted the ratio | Share of the climb | toroSOL burned |
|---|---|---|
| Tolls that other traders had left | 67.5% | 5.857 |
| Tolls that the operator had left itself | 6.2% | 0.506 |
| toroSOL that the operator bought from the pool with SOL and burned at once | 22.4% | 1.680 |
| toroSOL that the operator burned from its own account | 1.9% | 0.128 |
| toroSOL that others burned from their own accounts | 1.8% | 0.118 |
| toroSOL bought with the tolls of other coins, staking, rounding | 0.2% | 0.005 |

The shares are taken from the logarithm of the ratio, so that a step counts the same early and late.

- **The largest single step was the operator's own SOL.** On 2026-11-30 at 18:10:16 UTC the operator paid 2.147 SOL into the pool and burned the 1.516 toroSOL it got for it, in one [transaction](https://solscan.io/tx/2hh5Lt7SoaiRwQDNg6BxNxChicMQ44v3oAwVQvy97DqKbVHPQGGu5C1nRcEgE9qAWMnfi6jkdi3fsxJ6RCsYsuJY). The ratio went from 1.416 to 1.811, +27.9%. From 1 December on, no single step reached 1.2%.
- **The other coins add to it.** Part of the tolls collected on coins launched on [toro-protocol](https://github.com/staccDOTsol/toro-protocol) buys toroSOL from this pool and burns it. On 25 December at 19:02 UTC that was 0.017621 SOL in and 0.005305 toroSOL burned ([transaction](https://solscan.io/tx/zLziN8xyMBLV9SFTJmCgBryM1MMyjGSaF3D7odzhukxZsZ41zTJMFMsmqeQBccPukQR5J3KcJGRDhseWfqfBPED)), a step of 0.09%.
- **Staking is the small part.** The rewards of one epoch, booked on 26 December, were 0.00337 SOL on 20.23 SOL, a step of 0.017%.

## Where the tolls went

The same count, for the toll on transfers, in toroSOL:

| Since the launch | Left by others | Left by the operator | Together |
|---|---|---|---|
| Tolls | 22.202 | 21.537 | 43.738 |
| Burned | 5.857 (26.4%) | 0.506 (2.4%) | 6.364 (14.5%) |
| Kept by the operator | 16.344 | 21.030 | 37.375 |
| Share burned until 30 November, 18:17 UTC | 9.5% | 2.4% | 6.1% |
| Share burned since then | 59.6% | 2.2% | 30.3% |

- **The operator's key collects, and its script decides.** Only `331n…` can take the tolls out. No rule on the chain says how much it must burn. In the first hour and a half that was nearly everything, by the end of the first evening 5%, on 30 November 1%, and [from 18:17:07 UTC that day on](https://solscan.io/tx/2bfZ5xw4gaRRMRv7tLrKV22vespHH1pTR7pgnXNZxV3vye2EbeapB8Pq3wRMzsTsfwTjjbQYhb8BJz8cDg34kJb8) 60% in every burn step. The rest it turned into SOL, put back into its Orca pools or left in its account. The toll on its own liquidity moves it mostly takes back in the same transaction.
- **What others left as toll, they had earned from the operator.** 99% of their tolls come from trades with the SOL pool on Orca. In those trades the pool gave them 35.6 SOL more than the ratio says, and their tolls were worth 36.6 SOL at the time. The liquidity in that pool was the operator's; the only other provider had about 0.07 SOL in it, for two days. That is the design at work: the operator opens the edges at its own cost, bots close them and leave the toll.
- **Four keys left 92% of the others' part:** [`911HDraM…`](https://solscan.io/account/911HDraM8fKBjYrjy2SmT9hDPZJYw9XgAvp648ys2u2b), [`LionX7R6…`](https://solscan.io/account/LionX7R69tL1EEcpRkJ9jRuwV7bi4jFoKmZZnxiVK6y), [`AE581wVz…`](https://solscan.io/account/AE581wVzqu6VeyRzHgAowhzbSZsiFdqgGFshWD8JgkmQ) and [`3nMNd89A…`](https://solscan.io/account/3nMNd89AxwHUa1AFvQGqohRkxFEQsTsgiEyEyqXFHyyH). None of them is one of the operator's keys named on this page. All four trade other coins: on 26 December none of their last 1,000 transactions touched toroSOL.
- **It has become quiet.** From 19 to 25 December 0.258 toroSOL of tolls were left, 99.5% by the operator itself, and 0.081 were burned as they were collected.

Every day is in [`tolls_by_day.csv`](./tolls_by_day.csv). Count any of them again:

```bash
python3 src/toll_books.py --list 2026-12-20
```

That takes about two seconds per transaction on the public endpoint: a minute for that day, ten minutes for 5 December (317 transactions), hours for the busy days before it.

File and script give two numbers: burned in the transaction that collected, 5.600 since the launch, and burned besides, 2.695. In the table above, 0.764 of the second number count as burned tolls, because the operator burned them within two minutes after collecting them, nearly all on the first evening.

## What moves the line

- **Burning toroSOL without taking SOL out:** same SOL, fewer tokens. Whoever moves toroSOL from one account to another, every DEX trade included, leaves the transfer toll behind, 3% today. The part of it that gets burned lifts the ratio for everybody who holds.
  - One crossing to look at: on 2026-12-03 at 19:37:35 UTC a bot paid 0.109894 SOL into the pool, got 0.037479 toroSOL for it and sold that on Orca for 0.109953 SOL. It kept 0.00005 SOL and left 0.001874 toroSOL as the toll, which was 5% then ([transaction](https://solscan.io/tx/W7FMfTfiY65DVCxZ48iGzh7GjF7u8cT471bjMMWqRj7TrKD74a9jaJ2AsT735XhUnaCJ6Qu6THf2rcQkSPuMXud)).
- A toll that is withheld or collected, but not burned, moves nothing. No crossing and no burn means no step. A quiet week adds only the staking rewards, about 0.1%.
- Entries and exits do not move it. They are settled at the ratio of that moment, so whoever leaves later is never paid at a worse ratio because others left first. The exit toll goes to the operator's token account; it lifts the ratio only if it is burned there. Only a loss of delegated SOL could lower the ratio: the program counts the SOL again at every update.
- The climb before your entry is not yours. You come in at today's ratio, and only later burns count for you.
- A holder has one asset's claim. Nobody sells your SOL when the price moves, as happens to a liquidity provider. Nobody promises you crossings either.

## The cap

What a one-shot holder is charged today for the way in and the way out, and so what the line has to climb after the entry before the claim is ahead of plain SOL:

| Way | Toll in | Toll out | Climb needed after the entry |
|---|---|---|---|
| Through the pool, out of the reserve or as a stake account | 0.02% | 0.22% | 0.24% |
| Through the pool, stake sold at once, from about 0.305 toroSOL | 0.02% | 0.32% | 0.34% |
| On a DEX | 3% | 3% | 6.3%, plus the DEX's own toll and the price it gives |

**Can it get worse? Yes, and there is no ceiling in the coin.** The transfer toll is set by one plain wallet, `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth`. It was 5% on 3 December, 1% from epoch 1117 and 3% since epoch 1120. A change is visible in the mint account at once and takes effect two epoch boundaries later. The same wallet can set the pool's entry toll at any time. The pool's exit toll can rise by at most half of itself and at most 0.5 percentage points per change, also after two epoch boundaries ([source of the pool program](https://github.com/solana-program/stake-pool/blob/main/program/src/state.rs)).

The tolls that a program moves by itself, inside fixed bounds, exist on other coins, not on toroSOL: see [levers](https://github.com/staccDOTsol/toro-protocol#the-levers-tolls-that-move-by-themselves) in toro-protocol.

## The ways out

On the site an exit is one transaction and pays SOL at once, at every size up to 18.14 SOL at a time. The wallet needs no SOL for it beyond the network fee, less than 0.00001 SOL:

| You hand in | You get | Charged in all | Paid from |
|---|---|---|---|
| 0.01 toroSOL | 0.033174744 SOL | 0.22% | the reserve |
| 0.019 toroSOL | 0.063032017 SOL | 0.22% | the reserve |
| 0.021 toroSOL, the dearest size | 0.066476847 SOL | 4.79% | stake, sold in the same transaction, the missing SOL borrowed inside it (point 3) |
| 0.03 toroSOL | 0.096403311 SOL | 3.35% | stake, the same way |
| 0.05 toroSOL | 0.162906562 SOL | 2.01% | stake, the same way |
| 0.1 toroSOL | 0.329164697 SOL | 1.00% | stake, the same way |
| 0.168607414 toroSOL, all that a holder with 0.009 SOL at hand has | 0.557295516 SOL | 0.59% | stake, the same way |
| 0.302 toroSOL | 1.000847655 SOL | 0.32% | stake, without a loan |
| 1 toroSOL | 3.314155062 SOL | 0.32% | stake, without a loan |
| 2.152754392 toroSOL, all that the largest holder has | 7.134559388 SOL | 0.32% | stake, without a loan |

Quoted by the site on 2026-12-26 at 01:34 UTC, at 3.324789 SOL per toroSOL. A mainnet node then ran every row without a signature (slots 486,015,542 to 486,015,603): that of the holder with 0.009 SOL with its own address, the others with the address of the largest holder, who has 0.0855 SOL at hand. It paid 3 to 10 lamports more than quoted. Nothing was sent. Ask for any size yourself:

```bash
curl -s https://torosol.fun/v1/quote -H 'content-type: application/json' -d '{"mint":"Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt","direction":"out","amount":"1","amount_unit":"toroSOL"}'
```

1. **Up to about 0.0197 toroSOL: from the reserve.** The pool keeps 0.068 SOL there; every entry adds to it. You pay the exit toll, 0.22%. For slightly more, up to about 0.0207, the site pays out what the reserve has and says how much stays with you, because the next way would bring less.
2. **More than that: through stake.** The pool splits off a piece of its stake, and Sanctum's [unstake pool](https://solscan.io/account/FypPtwbY3FUfzJUtXHSyVRokVKG2jKtH29FmK4ebxRSd), with about 624,000 SOL in it, buys that piece for 0.10%. This comes on top of the 0.22%. One transaction can take what the larger of the two stake accounts gives while 1 SOL stays in it: 5.4746 toroSOL for 18.14 SOL. Nobody holds that much.
3. **Why 0.05 costs a larger share than 0.302.** The network keeps no stake below 1 SOL. So for less than about 0.305 toroSOL the transaction first puts the missing SOL into the pool and takes it out again together with yours. The tolls then fall on the whole 1.01 SOL: 0.0032 to 0.0033 SOL, whatever you hand in. The missing SOL comes from your wallet. If the wallet has too little, it is borrowed from Kamino's [main market](https://solscan.io/account/d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q) and paid back inside the same transaction, for 0.001% of it.
4. **For 0.22% only, with a wait: take the stake account itself,** from about 0.302 toroSOL upward. It is in your own name and free from the next epoch boundary on. An epoch is about 26 hours long now, so that is the longest wait. It is a wait, not a lock.
5. **On a DEX: next to nothing.** The two Orca pools held $1.12 and $60.07 on 2026-12-26 at 01:59 UTC, without a trade in the 24 hours before ([SOL pool](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up), [USDC pool](https://www.geckoterminal.com/solana/pools/559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3)). A sale leaves 3% behind.
6. **Two minutes after an epoch change nobody gets out, on any site.** About every 26 hours the network pays out the staking rewards, for some 110 seconds. Until that is over, no stake pool on Solana takes an entry or pays an exit. Then somebody has to send the pool's update once; the [keeper](#the-keeper) does.

Without the site, ways 1 and 4 work with the public tool, version 3.0.0 or later (`cargo install spl-stake-pool-cli`; older versions do not know `--program-id`):

```bash
P="spl-stake-pool --program-id SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY"

# what the pool holds
$P -v list 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp

# at once, for small amounts
$P withdraw-sol 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp <YOUR_SOL_ADDRESS> <TOROSOL_AMOUNT>

# as a stake account, from about 0.302 toroSOL
$P withdraw-stake 3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp <TOROSOL_AMOUNT>
```

## Where the SOL is

| Place | SOL |
|---|---|
| Delegated to validator [`5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK`](https://solscan.io/account/5s3vajJvaAbabQvxFdiMfg14y23b2jvK6K2Mw4PYcYK), voting on 2026-12-26 | 19.166282460 |
| Delegated to validator [`B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9`](https://solscan.io/account/B1w6SZcyvjyp6zEyStcc8u9AxXAh2AbYvNzMmP9rRKE9), voting on 2026-12-26 | 1.004093472 |
| Reserve [`FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS`](https://solscan.io/account/FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS) | 0.067858158 |

The three rows add up to 20.238234090 SOL (slot 486,022,227). The pool counts 20.237389490 of it; the other 0.000844600 SOL are the deposit that keeps the reserve account open.

None of it is with Holosol (`MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9`), the validator earlier versions of this page named. Holosol last voted on 2026-11-30 at 14:21:49 UTC.

## Who holds it, and who holds which key

178 owners hold toroSOL (2026-12-26 01:59 UTC). The largest has 35.4%, the five largest 84.6%. 24 plain wallets hold 96.1%; the operator keys named here hold 0.01%.

| Key | Holder | What it can do |
|---|---|---|
| Making new toroSOL | `yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k`, an address of the pool program itself | only against SOL or stake that comes in |
| Freezing accounts | none | |
| Pool manager and staker | `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth`, a plain wallet | set the pool tolls, choose validators, or demand a second signature for entries and for the way out of the reserve (`SetFundingAuthority`, not set today). It cannot take the pool's SOL: the program has no instruction for that |
| Changing the transfer toll, collecting it | the same wallet | see "The cap" and "Where the tolls went" |
| Upgrading the pool program | `47SND7bGKvNXrqfP1bjsLCbwTgZhFBzAgmZ42QSkRScz`, not ours | the program is Sanctum's, last changed on 2026-11-16 |

## The keeper

Since 25 December 2026 a keeper runs on a server around the clock. Its key pays the network fees and has no right of its own: everything it calls is open to anybody. All it sends is public: [`9ayqb6XmQtLnSTENjtfgtx3w37ewvuzf3rima6ioLGpK`](https://solscan.io/account/9ayqb6XmQtLnSTENjtfgtx3w37ewvuzf3rima6ioLGpK).

| It does | It does not |
|---|---|
| send the pool's update in every epoch. Until somebody has sent it, the pool takes no entry and pays no exit | burn the tolls collected on toroSOL. Only the operator's key `331n…` can take them out, and that key is not on the server |
| gather toroSOL's withheld tolls in the mint, where the operator's key can take them out | set toroSOL's tolls, choose its validators or move the operator's liquidity |
| collect the tolls of the coins on [toro-protocol](https://github.com/staccDOTsol/toro-protocol#the-keeper) and burn them; part of them buys toroSOL and burns it | bring crossings. No crossing, no toll, no step |

So toroSOL's own tolls lift the ratio only when the operator burns them with its own key, as on [25 December at 19:03 UTC](https://solscan.io/tx/3KyRFJFYTeYJEZbLvbAgA2wSkUjw3P5i76uyMQv3kN6FunsRt3szbj6faJRuV88Vy2dKrSy7DYReS4VshmPmqqQN): 0.000259967 toroSOL taken out, 0.000155980 of it burned, the other 0.000103987 turned into SOL.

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

**toroUSDC and toro2USDC cannot be paid out.** The site does not list them. Their vaults answer only to the closed address `toroWtvp…`. 37.691622 USDC sit in the first (supply 16.718758 toroUSDC), 16.302822 toroUSDC in the second (supply 0.229674 toro2USDC), and no living program can release them: a closed program address [cannot be deployed to again](https://solana.com/docs/programs/deploying). Do not buy either coin as a dollar coin. tUSDC (`4RnKJDZ3EKsWnFqQ5zVgFeZfuf9WPFLfX8ZG7uRzSkHf`, supply 0.019408) is empty: its escrow was emptied on 18 December. It is no longer a claim on anything and takes no new money. The full list of coins, with escrow, supply, tolls and state, is in [toro-protocol](https://github.com/staccDOTsol/toro-protocol).

## Addresses

| What | Address |
|---|---|
| toroSOL mint (Token-2022, 9 decimals) | [`Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt`](https://solscan.io/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt) |
| Stake pool | [`3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp`](https://solscan.io/account/3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp) |
| Orca pool SOL / toroSOL (tick spacing 8, toll 0.05% on 2026-12-25) | [`3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up`](https://www.geckoterminal.com/solana/pools/3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up) |
| Orca pool USDC / toroSOL (tick spacing 64, toll 0.30% on 2026-12-25) | [`559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3`](https://www.geckoterminal.com/solana/pools/559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3) |
| Orca configuration of both pools (25% of the pool toll goes to it) | [`2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z`](https://solscan.io/account/2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z) |

[`RECEIPTS.md`](./RECEIPTS.md) and [`receipts.json`](./receipts.json) hold the dated snapshot of 1 December with its transactions, and a reading of 25 December on top.

## Disclosures

- **Nobody has audited toroSOL, its scripts or toro-protocol.** Do not treat any of it as audited financial infrastructure. The pool runs on Sanctum's deployment of the open source SPL stake pool program; that program family has [published audits](https://github.com/solana-labs/solana-program-library#audits).
- **The operator trades in its own coin, on purpose.** A large part of the DEX volume in toroSOL and the paired pools is declared flow of the operator's scripts (`src/03_keeper_service.ts`, `src/08_fleet_inducer.ts`): they move prices apart so that bots cross. How much of the volume that was is written above.
- **The ratio is not the DEX price.** In pools this thin the two can be far apart.
- **Research forks:** links to `staccDOTsol/agave` or `staccDOTsol/lean-svm-jit` mean personal research forks and local test tools, not changes to Solana's validator or consensus.

## What the code does

These are the operator's own scripts. They run with the operator's keys when it starts them. The keeper on the server is a separate program.

1. **Collect, burn, update** (`src/03_keeper_service.ts`): one transaction collects withheld tolls, burns a share of them (60% since 30 November), turns the rest into SOL and sends the pool update, so that the new ratio counts at once.
2. **Open edges** (`src/03_keeper_service.ts`, `src/08_fleet_inducer.ts`): the script shifts its own Orca liquidity so that the pool price and the ratio differ, and arbitrage bots close the gap. Each crossing leaves the transfer toll.
3. **Simulation first** (`src/tx.ts`): every transaction is simulated with signature check before it is sent, with a second RPC endpoint and a stop when the operator's own balance falls too far below its high.

How much of this runs shows in the counts. Successful transactions that touched toroSOL: 15,103 on 2 December, 10 on 24 December.

---

## Repository Layout

| File | Purpose |
|---|---|
| `src/check_pool.py` | Everything on this page that is a state of the chain: ratio, tolls, reserve, validators, keys, holders, simulated exits and entry. Python only, no key |
| `src/toll_books.py` | Counts the tolls of any day from the chain: who left them, what was collected, what was burned. Python only, no key |
| `src/config.ts` | Program IDs, env-backed RPC/API config, deployment state persistence |
| `src/sanctum.ts` | Zero-dependency `SP12tWFx` StakePool + Token-2022 TransferFee & Burn builders/parsers |
| `src/whirlpool.ts` | Zero-dependency Orca Whirlpool v2 (`DynamicTickArray`, `reposition_liquidity_v2`, `swap_v2`, CLMM math) |
| `src/tx.ts` | Mandatory `sigVerify: true` simulation gate, fast polling + rebroadcast confirmation |
| `src/01_deploy_lst.ts` | Deploy the Token-2022 mint, the Sanctum stake pool and the first SOL in it |
| `src/02_deploy_orca_pool.ts` | Deploy primary `SOL/toroSOL` Orca Whirlpool (`ts=8`, 25% protocol rake) |
| `src/05_deploy_usdc_pool.ts` | Deploy secondary `USDC/toroSOL` Orca Whirlpool (`ts=64`, 25% protocol rake) |
| `src/03_keeper_service.ts` | The operator's script for both Orca pools: collects, burns, updates, moves the liquidity |
| `src/04_knobs.ts` | Live cockpit CLI (`status`, `harvest-burn`, `collect-fees`, `set-orca-fee`, `set-uri`, `jup-check`) |
| `src/06_receipts.ts` | Writes `RECEIPTS.md` and `receipts.json` anew from the chain (`bun run receipts`). It still carries the wording of 1 December |
| `tolls_by_day.csv` | Tolls and burns for every day since the launch, counted from all transactions |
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

# Run the operator's script (sends transactions with the configured keys)
bun run keeper
```

## License

MIT
