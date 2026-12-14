import { Buffer } from 'buffer'

// Polyfill Buffer for @solana/web3.js in browser builds
if (typeof globalThis !== 'undefined' && !(globalThis as any).Buffer) {
  ;(globalThis as any).Buffer = Buffer
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/arena.css'
import { App } from './App'

// WebMCP browser-agent tool registration (progressive enhancement, zero UI impact)
if (typeof window !== 'undefined') {
  const mc = (document as unknown as { modelContext?: { registerTool?: (t: unknown) => void } }).modelContext ||
    (navigator as unknown as { modelContext?: { registerTool?: (t: unknown) => void } }).modelContext
  if (mc && typeof mc.registerTool === 'function') {
    const tools = [
      {
        name: 'torosol_get_games',
        title: 'Get Live toroSOL Games Scoreboard',
        description: 'Fetch live holosol.game.v1 scoreboard and all 8 playable /wrap coins on torosol.fun.',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => (await fetch('/api/x402/games')).json(),
      },
      {
        name: 'torosol_list_wrap_coins',
        title: 'List Live Playable /wrap Coins',
        description: 'List live playable SP12tWFx, 62sN5ruW, and Fwd8W2RJ coins with floors and burn taxes.',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => (await fetch('/api/assets')).json(),
      },
      {
        name: 'torosol_quote_wrap_trade',
        title: 'Quote /wrap Cook or Unwrap Trade',
        description: 'Quote a non-custodial /wrap cook, unwrap, or crank trade on torosol.fun.',
        inputSchema: {
          type: 'object',
          properties: {
            mint: { type: 'string' },
            action: { type: 'string', enum: ['cook', 'uncook', 'crank'] },
            amount: { type: 'number' },
          },
        },
        execute: async (input: Record<string, unknown>) =>
          (
            await fetch('/api/prepare-wrap-trade', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...input, quoteOnly: true }),
            })
          ).json(),
      },
    ]
    for (const tool of tools) {
      try {
        mc.registerTool(tool)
      } catch {}
    }
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
