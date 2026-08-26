/**
 * Pure helpers for the Flip6 cover-screen HUD server.
 * Kept free of network/SDK imports so they stay unit-testable.
 */

export type AgentDefaults = {
  model: string
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  maxTokens: number
  historyTurns: number
}

export type AgentConfig = {
  id: string
  name: string
  glyph: string
  accent: string
  system: string
  model?: string
  effort?: AgentDefaults['effort']
  maxTokens?: number
  historyTurns?: number
}

export type AgentsFile = {
  defaults: AgentDefaults
  agents: AgentConfig[]
}

export type Turn = { role: 'user' | 'assistant'; content: string }

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const HEX = /^#[0-9a-fA-F]{6}$/

const FALLBACK_DEFAULTS: AgentDefaults = {
  model: 'claude-opus-5',
  effort: 'low',
  maxTokens: 2048,
  historyTurns: 6,
}

/** Validates the shape of agents.json and fills in missing defaults. */
export function parseAgentsFile(raw: unknown): AgentsFile {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('agents.json must be an object')
  }
  const input = raw as Record<string, unknown>
  const defaults: AgentDefaults = {
    ...FALLBACK_DEFAULTS,
    ...(typeof input.defaults === 'object' && input.defaults !== null
      ? (input.defaults as Partial<AgentDefaults>)
      : {}),
  }
  if (!EFFORTS.has(defaults.effort)) {
    throw new Error(`invalid default effort: ${defaults.effort}`)
  }

  const list = input.agents
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('agents.json must define a non-empty "agents" array')
  }

  const seen = new Set<string>()
  const agents = list.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`agent #${index} must be an object`)
    }
    const a = entry as Record<string, unknown>
    for (const key of ['id', 'name', 'glyph', 'accent', 'system']) {
      if (typeof a[key] !== 'string' || (a[key] as string).length === 0) {
        throw new Error(`agent #${index} is missing string field "${key}"`)
      }
    }
    const id = a.id as string
    if (seen.has(id)) throw new Error(`duplicate agent id: ${id}`)
    seen.add(id)
    if (!HEX.test(a.accent as string)) {
      throw new Error(`agent "${id}" has a non-hex accent: ${a.accent}`)
    }
    if (a.effort !== undefined && !EFFORTS.has(a.effort as string)) {
      throw new Error(`agent "${id}" has an invalid effort: ${a.effort}`)
    }
    return entry as AgentConfig
  })

  return { defaults, agents }
}

/** Everything the UI needs to draw the dial — never includes system prompts. */
export function publicAgents(file: AgentsFile) {
  return file.agents.map(({ id, name, glyph, accent }) => ({
    id,
    name,
    glyph,
    accent,
  }))
}

export function findAgent(file: AgentsFile, id: unknown): AgentConfig {
  const agent = file.agents.find(a => a.id === id)
  if (!agent) throw new Error(`unknown agent: ${String(id)}`)
  return agent
}

/** Per-agent request params, agent overrides winning over file defaults. */
export function resolveParams(file: AgentsFile, agent: AgentConfig) {
  return {
    model: agent.model ?? file.defaults.model,
    effort: agent.effort ?? file.defaults.effort,
    maxTokens: agent.maxTokens ?? file.defaults.maxTokens,
    historyTurns: agent.historyTurns ?? file.defaults.historyTurns,
  }
}

const MAX_MESSAGE_CHARS = 4000

/**
 * Builds the Messages API `messages` array: the trailing `historyTurns`
 * exchanges plus the new prompt. Drops malformed/empty turns and guarantees
 * the array starts with a user turn and alternates cleanly.
 */
export function buildMessages(
  history: unknown,
  prompt: string,
  historyTurns: number,
): Turn[] {
  const clean: Turn[] = []
  if (Array.isArray(history)) {
    for (const entry of history) {
      if (typeof entry !== 'object' || entry === null) continue
      const { role, content } = entry as Record<string, unknown>
      if (role !== 'user' && role !== 'assistant') continue
      if (typeof content !== 'string') continue
      const text = content.trim().slice(0, MAX_MESSAGE_CHARS)
      if (!text) continue
      // Collapse a repeated role into the previous turn's slot.
      if (clean.length > 0 && clean[clean.length - 1]!.role === role) {
        clean[clean.length - 1] = { role, content: text }
        continue
      }
      clean.push({ role, content: text })
    }
  }

  // Keep whole exchanges: 1 turn = user + assistant.
  const keep = Math.max(0, historyTurns) * 2
  let trimmed = keep === 0 ? [] : clean.slice(-keep)
  while (trimmed.length > 0 && trimmed[0]!.role !== 'user') trimmed = trimmed.slice(1)
  // A trailing user turn would collide with the new prompt.
  if (trimmed.length > 0 && trimmed[trimmed.length - 1]!.role === 'user') {
    trimmed = trimmed.slice(0, -1)
  }

  return [...trimmed, { role: 'user', content: prompt.slice(0, MAX_MESSAGE_CHARS) }]
}

/** Encodes one SSE frame. Multi-line payloads get one `data:` line each. */
export function sseFrame(event: string, data: unknown): string {
  const body = JSON.stringify(data ?? null)
  return `event: ${event}\ndata: ${body}\n\n`
}

/** Trims and length-checks a spoken/typed prompt. Throws on empty input. */
export function normalizePrompt(value: unknown): string {
  if (typeof value !== 'string') throw new Error('message must be a string')
  const text = value.trim()
  if (!text) throw new Error('message must not be empty')
  return text.slice(0, MAX_MESSAGE_CHARS)
}
