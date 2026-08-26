#!/usr/bin/env bun
/**
 * Flip HUD — tiny Bun server behind the Galaxy Z Flip6 cover-screen app.
 *
 * Serves the static HUD from ./public and proxies push-to-talk prompts to the
 * Claude Messages API as SSE, so the API key never reaches the phone.
 *
 *   ANTHROPIC_API_KEY=... bun run apps/flip-hud/server.ts
 *
 * Env:
 *   PORT                 default 8787
 *   HOST                 default 0.0.0.0 (needs to be LAN-reachable from the phone)
 *   FLIP_HUD_TOKEN       if set, every request must carry ?t=<token>
 *   FLIP_HUD_TLS_CERT    path to a TLS cert (mic access needs a secure context)
 *   FLIP_HUD_TLS_KEY     path to the matching key
 */

import { existsSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import Anthropic from '@anthropic-ai/sdk'
import {
  type AgentsFile,
  buildMessages,
  findAgent,
  normalizePrompt,
  parseAgentsFile,
  publicAgents,
  resolveParams,
  sseFrame,
} from './lib'

const here = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(here, 'public')
const AGENTS_PATH = process.env.FLIP_HUD_AGENTS ?? join(here, 'agents.json')

const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.HOST ?? '0.0.0.0'
const TOKEN = process.env.FLIP_HUD_TOKEN ?? ''

let agentsFile: AgentsFile = parseAgentsFile(await Bun.file(AGENTS_PATH).json())

// Hot-reload agents.json on each request in dev so prompt tweaks need no restart.
async function reloadAgents(): Promise<void> {
  try {
    agentsFile = parseAgentsFile(await Bun.file(AGENTS_PATH).json())
  } catch (error) {
    console.error('[flip-hud] agents.json reload failed, keeping previous:', error)
  }
}

const client = new Anthropic()

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function authorized(url: URL, req: Request): boolean {
  if (!TOKEN) return true
  const supplied = url.searchParams.get('t') ?? req.headers.get('x-flip-token') ?? ''
  return supplied === TOKEN
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
}

async function serveStatic(pathname: string): Promise<Response> {
  const rel = pathname === '/' ? '/index.html' : pathname
  // normalize() collapses ".." before we join, so requests can't escape public/.
  const target = join(PUBLIC_DIR, normalize(rel))
  if (!target.startsWith(PUBLIC_DIR)) return new Response('forbidden', { status: 403 })

  const file = Bun.file(target)
  if (!(await file.exists())) return new Response('not found', { status: 404 })

  const ext = target.slice(target.lastIndexOf('.'))
  return new Response(file, {
    headers: {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      // The service worker owns caching; keep the network copy authoritative.
      'cache-control': 'no-cache',
    },
  })
}

async function handleChat(req: Request): Promise<Response> {
  let payload: Record<string, unknown>
  try {
    payload = (await req.json()) as Record<string, unknown>
  } catch {
    return json({ error: 'invalid JSON body' }, 400)
  }

  await reloadAgents()

  let agent: ReturnType<typeof findAgent>
  let prompt: string
  try {
    agent = findAgent(agentsFile, payload.agentId)
    prompt = normalizePrompt(payload.message)
  } catch (error) {
    return json({ error: (error as Error).message }, 400)
  }

  const params = resolveParams(agentsFile, agent)
  const messages = buildMessages(payload.history, prompt, params.historyTurns)

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder()
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(sseFrame(event, data)))
      }

      const started = Date.now()
      send('meta', { agentId: agent.id, model: params.model })

      try {
        // Thinking is on by default on Opus 5; `effort` is what keeps a
        // cover-screen reply snappy. max_tokens is deliberately small — these
        // agents are prompted for one-glance answers.
        const claude = client.messages.stream({
          model: params.model,
          max_tokens: params.maxTokens,
          system: agent.system,
          output_config: { effort: params.effort },
          messages,
        })

        for await (const event of claude) {
          if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            send('delta', { text: event.delta.text })
          }
        }

        const final = await claude.finalMessage()
        send('done', {
          stopReason: final.stop_reason,
          refusal:
            final.stop_reason === 'refusal'
              ? (final.stop_details?.explanation ?? '请求被拒绝')
              : null,
          ms: Date.now() - started,
          outputTokens: final.usage.output_tokens,
        })
      } catch (error) {
        const message =
          error instanceof Anthropic.AuthenticationError
            ? 'API key 无效或未设置'
            : error instanceof Anthropic.RateLimitError
              ? '请求过于频繁，稍后再试'
              : error instanceof Anthropic.APIError
                ? `API 错误 ${error.status}`
                : ((error as Error).message ?? '未知错误')
        console.error('[flip-hud] chat failed:', error)
        send('error', { message })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}

const tlsCert = process.env.FLIP_HUD_TLS_CERT
const tlsKey = process.env.FLIP_HUD_TLS_KEY
const useTls = Boolean(tlsCert && tlsKey && existsSync(tlsCert) && existsSync(tlsKey))

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 120,
  tls: useTls
    ? { cert: Bun.file(tlsCert as string), key: Bun.file(tlsKey as string) }
    : undefined,
  async fetch(req) {
    const url = new URL(req.url)

    if (url.pathname === '/api/health') {
      return json({ ok: true, agents: agentsFile.agents.length, tls: useTls })
    }
    if (!authorized(url, req)) return json({ error: 'unauthorized' }, 401)

    if (url.pathname === '/api/agents') {
      await reloadAgents()
      return json({
        agents: publicAgents(agentsFile),
        defaults: { model: agentsFile.defaults.model },
      })
    }
    if (url.pathname === '/api/chat') {
      if (req.method !== 'POST') return json({ error: 'use POST' }, 405)
      return handleChat(req)
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'not found' }, 404)

    return serveStatic(url.pathname)
  },
})

const scheme = useTls ? 'https' : 'http'
console.log(`\n  ⬢ Flip HUD  ${scheme}://${HOST}:${server.port}`)
console.log(`     agents : ${agentsFile.agents.map(a => a.name).join(' · ')}`)
console.log(`     auth   : ${TOKEN ? 'token required (?t=…)' : 'open (LAN only)'}`)
if (!useTls) {
  console.log('     note   : 没有 TLS —— 手机上麦克风只在 localhost 或 https 下可用')
}
console.log('')
