import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function loadParentEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  const candidates = [
    path.resolve(__dirname, '.env'),
    path.resolve(__dirname, '../.env'),
  ]
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
      for (const raw of lines) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        if (eq <= 0) continue
        const k = line.slice(0, eq).trim()
        let v = line.slice(eq + 1).trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1)
        }
        if (!(k in out)) out[k] = v
      }
    } catch {}
  }
  return out
}

function readJsonSafe(filePath: string): any | null {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {}
  return null
}

async function readBodyJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8').trim()
  return text ? JSON.parse(text) : {}
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.end(JSON.stringify(data))
}

function torosolLocalApiPlugin(): Plugin {
  const parentEnv = loadParentEnv()
  const workerEnv = {
    RPC_URL: process.env.RPC_URL || parentEnv.RPC_URL || 'https://api.mainnet-beta.solana.com',
    RPC_URL_FALLBACK: process.env.RPC_URL_FALLBACK || parentEnv.RPC_URL_FALLBACK || 'https://api.mainnet-beta.solana.com',
    WS_RPC_URL: process.env.WS_RPC_URL || parentEnv.WS_RPC_URL || '',
  }

  const stateDir = path.resolve(__dirname, '../state')
  const receiptsPath = path.resolve(__dirname, '../receipts.json')

  const attachMiddleware = (middlewares: any, loader?: (id: string) => Promise<any>) => {
    const loadMod = async (rel: string) => {
      if (loader) return loader(rel)
      return import(path.resolve(__dirname, rel.replace(/^\//, '')))
    }
    middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      const urlStr = req.url || '/'
      if (!urlStr.startsWith('/api/')) return next()

      const parsedUrl = new URL(urlStr, 'http://127.0.0.1')
      const pathname = parsedUrl.pathname

      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
        return res.end()
      }

      try {
        if (pathname === '/api/state' && req.method === 'GET') {
          const { buildArenaState } = await loadMod('/functions/api/state.ts')
          const data = await buildArenaState(workerEnv)
          return sendJson(res, 200, data)
        }

        if (pathname === '/api/prepare-mint' && req.method === 'POST') {
          const { handlePrepareMint } = await loadMod('/functions/api/prepare-mint.ts')
          const body = await readBodyJson(req)
          const data = await handlePrepareMint(workerEnv, body)
          return sendJson(res, 200, data)
        }

        if (pathname === '/api/prepare-burn' && req.method === 'POST') {
          const { handlePrepareBurn } = await loadMod('/functions/api/prepare-burn.ts')
          const body = await readBodyJson(req)
          const data = await handlePrepareBurn(workerEnv, body)
          return sendJson(res, 200, data)
        }

        if (pathname === '/api/send-tx' && req.method === 'POST') {
          const { handleSendTx } = await loadMod('/functions/api/send-tx.ts')
          const body = await readBodyJson(req)
          const data = await handleSendTx(workerEnv, body)
          return sendJson(res, 200, data)
        }

        if (pathname === '/api/tx' && req.method === 'GET') {
          const { handleGetTx } = await loadMod('/functions/api/tx.ts')
          const sig = parsedUrl.searchParams.get('sig') || ''
          const data = await handleGetTx(workerEnv, sig)
          return sendJson(res, data ? 200 : 404, data ?? { error: 'Not found' })
        }

        if (pathname === '/api/wallet-balance' && req.method === 'GET') {
          const { handleWalletBalance } = await loadMod('/functions/api/wallet-balance.ts')
          const owner = parsedUrl.searchParams.get('owner') || ''
          const data = await handleWalletBalance(workerEnv, owner)
          return sendJson(res, 200, data)
        }

        if (pathname === '/api/fleet' && req.method === 'GET') {
          const rawFleet =
            readJsonSafe(path.join(stateDir, 'fleet_telemetry.json')) ||
            readJsonSafe(path.resolve(__dirname, '../fleet-telemetry.json'))
          const rawKm = readJsonSafe(path.join(stateDir, 'kingmaker_blueprint.json'))
          const rawLocked = readJsonSafe(path.join(stateDir, 'locked_lp_inventory.json'))
          const rawRigs = readJsonSafe(path.join(stateDir, 'kingmaker_rigs.json'))
          const rawReceipts = readJsonSafe(receiptsPath)
          if (rawFleet || rawKm || rawRigs) {
            const { adaptFleetTelemetry } = await loadMod('/functions/api/fleetAdapter.ts')
            const adapted = adaptFleetTelemetry(rawFleet, rawKm, rawLocked, rawReceipts, rawRigs)
            if (adapted) return sendJson(res, 200, adapted)
          }
          const { buildLiveFleetFallback } = await loadMod('/functions/api/fleet.ts')
          const data = await buildLiveFleetFallback(workerEnv)
          return sendJson(res, 200, data)
        }

        // Auto-mount LP + Indexer v2 Cloudflare Pages Functions when present
        const dynamicRoutes: Record<string, string> = {
          '/api/lp-pools': '/functions/api/lp-pools.ts',
          '/api/prepare-lp': '/functions/api/prepare-lp.ts',
          '/api/lp-positions': '/functions/api/lp-positions.ts',
          '/api/candles': '/functions/api/candles.ts',
          '/api/events': '/functions/api/events.ts',
          '/api/assets': '/functions/api/assets.ts',
          '/api/stream': '/functions/api/stream.ts',
          '/api/webhook/helius': '/functions/api/webhook/helius.ts',
          '/api/metadata/upload': '/functions/api/metadata/upload.ts',
          '/api/prepare-create': '/functions/api/prepare-create.ts',
          '/api/prepare-route': '/functions/api/prepare-route.ts',
          '/api/portfolio': '/functions/api/portfolio.ts',
        }
        let matchedRel: string | null = pathname in dynamicRoutes ? dynamicRoutes[pathname]! : null
        let routeParams: Record<string, string> = {}
        if (!matchedRel && pathname.startsWith('/api/img/')) {
          matchedRel = '/functions/api/img/[hash].ts'
          routeParams = { hash: pathname.slice('/api/img/'.length) }
        } else if (!matchedRel && pathname.startsWith('/api/meta/')) {
          matchedRel = '/functions/api/meta/[hash].ts'
          routeParams = { hash: pathname.slice('/api/meta/'.length) }
        }
        if (matchedRel) {
          const targetFile = path.resolve(__dirname, matchedRel.replace(/^\//, ''))
          if (fs.existsSync(targetFile)) {
            const mod = await loadMod(matchedRel)
            const handler = req.method === 'POST' ? mod.onRequestPost : mod.onRequestGet
            if (typeof handler === 'function') {
              let rawBody: Buffer | undefined
              if (req.method === 'POST') {
                const chunks: Buffer[] = []
                for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
                rawBody = Buffer.concat(chunks)
              }
              const reqHeaders = new Headers()
              for (const [hk, hv] of Object.entries(req.headers)) {
                if (typeof hv === 'string') reqHeaders.set(hk, hv)
              }
              const cfReq = new Request(parsedUrl.toString(), {
                method: req.method,
                headers: reqHeaders,
                body: rawBody ? new Uint8Array(rawBody) : undefined,
              })
              const cfRes: Response = await handler({ request: cfReq, env: workerEnv, params: routeParams })
              res.statusCode = cfRes.status
              cfRes.headers.forEach((v, k) => res.setHeader(k, v))
              if (cfRes.headers.get('content-type')?.includes('text/event-stream') && cfRes.body) {
                const reader = cfRes.body.getReader()
                const pump = async () => {
                  try {
                    while (true) {
                      const { done, value } = await reader.read()
                      if (done) break
                      res.write(Buffer.from(value))
                    }
                  } catch {}
                  res.end()
                }
                req.on('close', () => {
                  void reader.cancel().catch(() => {})
                })
                await pump()
                return
              }
              const arrBuf = await cfRes.arrayBuffer()
              res.end(Buffer.from(arrBuf))
              return
            }
          }
        }
      } catch (e: any) {
        return sendJson(res, 500, { error: e?.message || 'Local API handler error' })
      }

      return next()
    })
  }

  return {
    name: 'torosol-local-api',
    configureServer(server) {
      attachMiddleware(server.middlewares, (id) => server.ssrLoadModule(id))
    },
    configurePreviewServer(server) {
      let ssrPromise: Promise<any> | null = null
      const loadViaVite = async (id: string) => {
        if (!ssrPromise) {
          ssrPromise = createServer({
            configFile: false,
            root: __dirname,
            server: { middlewareMode: true, hmr: false, ws: false },
            appType: 'custom',
          })
        }
        const ssr = await ssrPromise
        return ssr.ssrLoadModule(id)
      }
      attachMiddleware(server.middlewares, loadViaVite)
    },
  }
}

/** Writes /version.json, so a deploy can be checked against its commit. */
function versionFile(): Plugin {
  return {
    name: 'torosol-version',
    apply: 'build',
    generateBundle() {
      const source = JSON.stringify({
        release: process.env.VITE_RELEASE || null,
        commit: process.env.VITE_COMMIT || null,
      })
      this.emitFile({ type: 'asset', fileName: 'version.json', source })
    },
  }
}

export default defineConfig({
  plugins: [react(), torosolLocalApiPlugin(), versionFile()],
  resolve: {
    alias: {
      buffer: 'buffer/',
    },
  },
  define: {
    global: 'globalThis',
  },
  optimizeDeps: {
    include: ['buffer', '@solana/web3.js', '@wallet-standard/app', 'lucide-react', 'lightweight-charts'],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('lightweight-charts') || id.includes('fancy-canvas')) {
            return 'vendor-charts'
          }
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
            return 'vendor-react'
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons'
          }
          return 'vendor-solana'
        },
      },
    },
  },
})
