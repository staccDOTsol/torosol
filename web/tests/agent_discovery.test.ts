import { describe, expect, test } from 'bun:test'
import { buildAgentDiscovery, handleAgentDiscoveryRoute } from '../functions/api/agentDiscovery'
import type { WorkerEnv } from '../functions/api/_shared'

const env = { PUBLIC_ORIGIN: 'https://torosol.fun' } as unknown as WorkerEnv

describe('/api/agent-discovery', () => {
  test('lists every product surface and unified API', () => {
    const doc = buildAgentDiscovery('https://torosol.fun')
    expect(doc.schema).toBe('holosol.agent-discovery.v1')
    const paths = doc.products.map((p) => p.path)
    expect(paths).toContain('/wrap')
    expect(paths).toContain('/blender/')
    expect(doc.apis.reads).toContain('/api/state')
    expect(doc.apis.reads).toContain('/api/agent-discovery')
    expect(doc.apis.prepare).toContain('/api/prepare-route')
    expect(doc.apis.streams).toContain('/api/stream')
    expect(doc.apis.x402).toContain('/api/x402/wrap/trade')
    expect(doc.discovery.llmsTxt).toBe('https://torosol.fun/llms.txt')
    expect(doc.discovery.openapi).toBe('https://torosol.fun/openapi.json')
    expect(doc.discovery.mcp).toBe('https://torosol.fun/mcp')
  })

  test('GET returns 200 JSON with CORS and cache headers', async () => {
    const res = handleAgentDiscoveryRoute(new Request('https://torosol.fun/api/agent-discovery'), env)
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toContain('max-age=60')
    const body = (await res.json()) as { schema: string }
    expect(body.schema).toBe('holosol.agent-discovery.v1')
  })

  test('OPTIONS returns 204, POST returns 405', () => {
    const opt = handleAgentDiscoveryRoute(
      new Request('https://torosol.fun/api/agent-discovery', { method: 'OPTIONS' }),
      env,
    )
    expect(opt.status).toBe(204)
    const post = handleAgentDiscoveryRoute(
      new Request('https://torosol.fun/api/agent-discovery', { method: 'POST' }),
      env,
    )
    expect(post.status).toBe(405)
  })
})
