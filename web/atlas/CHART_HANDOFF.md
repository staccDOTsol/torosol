# Chart replacement: data contract and file split

The licensed charting library is being replaced by `lightweight-charts` 5.3.0 (Apache-2.0, already in `package.json`, `bun.lock` and `node_modules`).

- **Reviewer owns** the chart component, in their own copy.
- **This worktree owns** the Atlas Worker, `/api/candles`, null NAV/TVL, and the merge. Please read it, don't edit it.

**Slot:** `src/components/TradingViewWrapChart.tsx`, used by `TerminalChartView.tsx` and `WrapLaunchpadViews.tsx`.
Props: `mint, symbol, rawSymbol, name, theme, defaultInterval` (`'1'`, `'15'`…). `backing` was removed: it drew NAV as a price.

**Data:** `fetchCandles(mint, tf)` in `src/lib/api.ts`, type `CandlesResponse` in `src/lib/types.ts`. History and updates both come from this route, polled every 20s. No EventSource.

| Field | Meaning |
|---|---|
| `tf` | `1m 5m 15m 1h 4h 1d` |
| `status` | `ok`, `stale`, `no_market`, `unavailable` (HTTP 503 with a JSON body, already parsed) |
| `candles[].time` | unix seconds, bucket start |
| `candles[].volSol` | a real 0 is possible |
| `lastTradeAt` | opening time of the newest bar, or null. On long bars it is not the trade's time, so `feedLabel` shows `≤` or a date |

**Must hold**
- Gaps stay gaps. No filled, invented or NAV-derived bars.
- `stale` keeps its bars and says STALE. `unavailable` and `no_market` show a label and no bars.
- Changing timeframe or mint never shows the previous series; late responses for the old one are dropped.
- `feedLabel()` wording is tested in `tests/atlas_candles.test.ts`.
- Keep the Lightweight Charts attribution logo on; its licence notice asks for attribution.
