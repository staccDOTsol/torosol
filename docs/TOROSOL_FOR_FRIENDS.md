# Hear Me Out: How Four Years of Solana "Dust" Turned Into an Up-Only Machine

*For lifelong friends who know enough crypto to ask the right questions, and know me well enough to roll their eyes when I start a text with "hear me out."*

---

You used to joke that my retirement plan was dust. Fair shot. For years I have been building weird market-making bots, launching experiments, and testing Solana DeFi plumbing. And on Solana, if you are stubborn (or dumb) enough, you can permanently lock liquidity inside an exchange pool so nobody, including you, can ever withdraw the principal. You throw away the key to the vault, and the only thing left open is the little slot where trading fees drip out.

This morning I finally sat down and ran a live scan across all 30,705 of my Solana public addresses spanning 11 different protocols, just to see how much forgotten, locked, and fee-bearing liquidity I could still put my signature on.

The number came back: **$263,628**.

Sounds like a moan about a quarter-million dollars of sunk experiments scattered across the chain, right?

Wrong!

That graveyard of dust is actually the foundation of the cleanest money-making machine I have ever built, and it all funnels into one thing I launched six days ago called **toroSOL** (`https://torosol.fun`).

Hear me out.

---

## 1. What I Actually Found Sitting Around on Solana

When you leave experiments running across four years of Solana, you stop realizing what you still own the toll booths on. Without guessing which tokens mattered, I mapped every pool and fee authority into a single network graph (282 tokens connected by 343 live fee-bearing edges). Here is what popped out:

- **61 Liquid Staking Pools (667.8 SOL / $47,342 backed):** Stake pools where I control the fee authorities.
- **19 Locked Meteora Pools ($15,705 owned across $32k of pools):** Including a $6,171 `USDC/SOL` pool and a $5,533 `USDT/SOL` pool where I own essentially 100% of the locked liquidity, meaning 80% of every swap fee still flows straight to me.
- **444 Orca Exchange Configs & 196 Locked Positions:** Custom exchange fee controllers where I can adjust swap fees in real time (400 milliseconds) and collect a 25% protocol cut on every trade.
- **312 Locked Raydium CPMM NFTs + 13 Locked CLMM NFTs ($14,142 owned across $108k of pools):** Including pools charging a 4% swap fee where 81% to 84% of every fee drips back to my wallets.
- **439 Pump.fun / PumpSwap Fee-Sharing Contracts & 52 Creator Vaults ($50,287 across 19 live pools):** Active pools still doing 1,000+ trades a day that pay creator fees on every swap.
- **406 Meteora Partner Configs (476 pools) & 5 Raydium LaunchLab Platforms (1,627 pools):** Plus 11 Token-2022 mints with built-in transfer taxes.

Normally, all of that is just disconnected dust. A nickel here, forty cents there, trapped behind locked doors.

Then I built the vacuum.

---

## 2. What toroSOL Actually Is (No Jargon)

If you hold Solana (`SOL`), you can stake it with a validator and earn about 7% a year. Liquid Staking Tokens (LSTs) like `jitoSOL` or `mSOL` wrap that into a receipt token: you drop 1 SOL into a shared stake pool, get a receipt back, and over time the pool earns staking rewards so each receipt is redeemable for a little more SOL (say 1.07 SOL after a year, 1.33 SOL after four years).

**toroSOL** uses the exact same unmodified Sanctum stake pool program (`SP12tWFx`) that real Solana LSTs run on. Your SOL sits in a real, verifiable on-chain stake pool.

With one twist bolted onto the receipt token itself: a **2% Token-2022 transfer fee**.

Every time `toroSOL` trades on a decentralized exchange, 2% of the tokens in that trade get skimmed off and **permanently burned** without removing a single penny of SOL from the stake pool backing it.

Do the elementary school fraction:

`Backing Floor (SOL per toroSOL) = Total SOL in Stake Pool / Total toroSOL Receipts`

When you shrink the denominator (burn receipts) while leaving the numerator (staked SOL) untouched, the ratio can mathematically only go in one direction: up and to the right.

---

## 3. Why This Is "Last Man Standing", Not "Greater Fool"

Every memecoin and most crypto tokens you have heard horror stories about are games of musical chairs. There is no backing in the pot beyond whatever the next sucker is willing to pay for your exit. Whoever holds last gets zero.

toroSOL is the exact inverse.

- **Buys do not need to pump the price.** Anyone can mint unlimited size straight from the stake pool at exact on-chain backing value for a **0% deposit fee** at `https://torosol.fun`.
- **Sells cannot nuke the floor.** Even if every single other holder panics and dumps into the exchanges tomorrow, every sell pays the 2% transfer fee, which gets burned out of supply without touching the SOL backing.

Follow the math to the very end: if everybody else leaves, they shrink the number of receipts sharing the pot. **The last man standing does not hold a worthless bag. The last man standing inherits the highest SOL-per-token redemption floor in the pool's history.**

---

## 4. The "Dust to Goldmine" Graph Trick

Here is why the $263k of forgotten liquidity turns this from a neat experiment into an actual engine.

For everyone else on Solana, moving between `SOL` and `toroSOL` sits behind a 2%+ fee wall.

For my deployer wallet alone (`331n`), moving between `SOL` and `toroSOL` is an **equal-value 0.00% route** (minting costs 0%, redeeming sends the stake-pool withdrawal fee right back to my own fee account, and trading on my own Orca pools sends 100% of the pool, protocol, and transfer fees right back to me).

Now lay that 0% teleport on top of the 343-edge graph of my locked dust:

1. **The Private Dead-Zone on Locked Pools:** On my $11,700 locked `USDC/SOL` and `USDT/SOL` Meteora pools, the public pays a 0.25% (25bp) swap fee. Because 80% of that fee belongs to me, my *real* cost is only 0.05% (5bp). That gives me a 20bp private window where outside trading bots cannot legally break even. Every time SOL wiggles 10 to 25 cents, my bot can close the arbitrage first and extract liquid SOL and USDC out of permanently locked liquidity. *(Funny side note: one of those old keys was actually leaked years ago, so adversarial sweeper bots watch it 24/7 trying to steal claimed fees. We solve that by packing the swap, the fee claim, and the transfer straight into my clean wallet inside a single atomic Solana v1 transaction. The leaked wallet starts at zero and ends at zero in the same 400-millisecond block. The sweepers never see a penny.)*
2. **Bridging Active Locked Bags Straight Into toroSOL:** Wherever I already collect creator fees or 80%+ locked LP fees on active pools, dropping one tiny Orca bridge pool paired with `toroSOL` creates a triangle. External arbitrage bots automatically cross it and simultaneously:
   - pull liquid fees out of my locked/creator pools,
   - pay me 100% of the Orca swap + protocol fees on the bridge, and
   - trigger a 2% Token-2022 burn straight into `toroSOL`'s SOL floor.
3. **Feeding External Profits Into the Floor:** We split non-toroSOL empire fee harvests 70/30. Seventy percent compounds straight into my own working SOL balance (keeping the machine strictly profit-positive, not burning my own money), and 30% buys and burns `toroSOL` straight into everyone's NAV floor. We just ran the first live external-fleet burn thirty minutes ago and lifted every holder's SOL floor by +13 basis points in a single transaction.

---

## 5. The Real Numbers Right Now (With Zero Hype)

Putting real money on both sides of the sentence, six days after launch (first mint: November 24, 19:40 UTC):

- **Current Backing Floor (NAV):** **1.3418 SOL per toroSOL** (`+34.18%` in SOL in 5.87 days). Standard Solana staking (`jitoSOL` / `mSOL`) takes roughly **four years** to grind out +34% against SOL.
- **What That Looks Like in APY Terms (Both Honest Numbers):**
  - *Simple linear APR:* `+5.82%/day x 365` = **+2,126% APR** (roughly 300x vanilla SOL staking).
  - *Raw geometric compounding:* `+5.14%/day` compounds to **4.49x SOL in 30 days**, and if you blindly plug that exponent into 365 days you get an absurd multi-billion-percent number. Let's be adults: obviously nobody is turning 1 SOL into 80 million SOL in a year. As real SOL deposits grow, the same dollar volume of 2% burns divides across a larger denominator and the daily percentage naturally calms down. That is why we display both linear APR and compounding math side by side on the site with a plain-English disclaimer.
- **Real Backing TVL Today:** About **7.5 to 8.2 SOL** right now (`0` supply drift). Yes, it is still tiny; I am not dressing it up like a $50M hedge fund. We just rebalanced it to **20% staked / 80% liquid reserve** so holders have deep instant exit liquidity, *plus* we wired a 1-click atomic exit router directly into Sanctum's **620,000+ SOL** reserve so even a large exit settles in one wallet signature.
- **Activity:** **$33,200+** in 24-hour DEX volume across **11 live Orca pools** (all Jupiter 2-way routed), **3,164+ automated arb waves** (99.3% sniped by outside MEV bots), and **1.55+ toroSOL** burned forever.
- **Actual Human Holders:** **61 real human wallets** have traded or held it so far (21 currently holding, 40 already exited cleanly), sitting on **+1.26 SOL** combined net profit verified directly against the on-chain stake pool.

### Full Disclosure on My Cut

Nothing is hidden here. I own the deployer (`331n`) and the Orca fee configs (`12N`). I earn the exchange LP/config fees and 70% of the external fleet harvests. Anyone else is welcome to provide liquidity to those exact same Orca pools right from `https://torosol.fun/?tab=fleet` to farm swap fees alongside me, while every transfer burn raises the SOL floor equally for every holder.

### Why Crypto Trading Apps Look Confused By It

If you ever paste the contract (`Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt`) into a standard trading app or Jupiter, do not panic if the UI looks bizarre. Earlier today I typed `100,000 USDC` into Jupiter and it quoted `1,036.33 toroSOL` (basically zero slippage on a hundred grand via Sanctum) while flashing **`(-100%)` in bright red** and **`7 Warnings`**, solely because their frontend had no cached USD price feed for a Token-2022 LST. Another holder's trading terminal told him his bag was down 50% on a day his actual redeemable SOL went *up*, because meme dashboards price wallets off thin DEX pools instead of reading the real stake pool ratio on-chain.

That is why we built the live cost-basis **Holder Leaderboard** right on `https://torosol.fun`, showing every wallet's real average entry, average exit, and true redeemable SOL straight from Solana.

---

## 6. No Pitch, Just Go Poke It Yourself

I am not asking any of my friends to ape money into an experiment I built six days ago. In fact, do not take my word for a single number above.

1. Open `https://torosol.fun` and watch the live event feed tick for thirty seconds.
2. Scroll down to the **Live Holder Leaderboard** and inspect real wallets' entry NAV, exit NAV, and SOL value straight off the chain.
3. Click the **Fleet** tab (`https://torosol.fun/?tab=fleet`) to see the live autonomous fee dials adjusting in real time.
4. If you are ever curious enough to kick the tires with $20 of SOL, mint at `0%` fee right on the site and test the **Instant Redeem** quote yourself.

Turns out a retirement plan made of dust works just fine, as long as you own the broom, the vacuum, and the floor it lands on.

- Jarett
