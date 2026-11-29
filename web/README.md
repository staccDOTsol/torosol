# toroSOL Web Arena & 24/7 Arb-Induction Fleet (`torosol.fun`)

Drop-in Vite + React + TypeScript + Cloudflare Pages Functions frontend for [https://torosol.fun](https://torosol.fun).

## Features & Upgrades
1. **Deterministic 24h DEX Volume Fix**: Dedicated 90s Cloudflare Cache API + 6h stale-while-revalidate retention on GeckoTerminal multi-pool API (`SOL/toroSOL` + `USDC/toroSOL`), plus 4.5s WebSocket refresh debounce — permanently eliminates the `$6k+ ↔ $153` flicker caused by 429 fallbacks to a 10-tx window.
2. **Atomic `BURN TO NAV` Action Tab**: Wallet-connected (`@wallet-standard/app`) Token-2022 `BurnChecked` + atomic Sanctum `UpdateValidatorListBalance` & `UpdateStakePoolBalance` crank (`/api/prepare-burn` + client fallback), real-time NAV jump preview, live simulation, and Firehose detonation celebration.
3. **Top-Level Tab 2 — `FLEET // 24/7 ARB INDUCTION`**:
   - Primary KPI hero strip (`384` `12Nqk2jy` Orca configs, `130` active pools, `100%` 25% protocol rake coverage, live arb fills & waves, snipe rate, NAV velocity, fee-lever flips, 331 locked LPs).
   - **Kingmaker Scorecard // Self-Blessing Engine** (`Kingmaker Blessing Index`, empirical inversion strip, 5-tier side-pool rig ladder).
   - **Interactive All Fee Levers Matrix** (`Orca feeRate 0–600bp`, `protocolFeeRate 0–25%`, `T22 transferFee`, `Sanctum 0% Mint / Burn-to-NAV`, `Muleta LP wave gap`, `Locked LP harvest`).
   - **Live Pool-by-Pool Arb-Gap & Clearing-Fee Table** + **6-Node Arb-Induction Cascade SVG Diagram** + **331 Locked LP & T22 Inventory**.
   - **Browser-Wallet Orca LP Opportunities (`OrcaLpOpps`)**: 1-click virtually IL-free `SOL/toroSOL` Auto-Mint → LP, `USDC/toroSOL` (`L=0`) reactivation, Splash Pool & CLMM fleet deposits, and live position fee collect/close.

## Local Development & Preview
```bash
bun install
bun run dev        # Vite dev server + live /api/* middleware
bun run typecheck  # tsc -b --noEmit (app + Pages Functions)
bun run build      # production dist/ build
bun run preview    # serves production dist/ + live /api/* middleware
```

## 1-Command Cloudflare Pages Deploy
Configure secrets once in Cloudflare Pages (`RPC_URL`, `RPC_URL_FALLBACK`, optional `WS_RPC_URL` and `FLEET_JSON_URL`), then run:
```bash
npx wrangler pages deploy dist --project-name torosol
```
