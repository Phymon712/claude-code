import { describe, expect, test } from 'bun:test'
import {
  buildMessages,
  findAgent,
  normalizePrompt,
  parseAgentsFile,
  publicAgents,
  resolveParams,
  sseFrame,
} from '../lib'

const validFile = {
  defaults: { model: 'claude-opus-5', effort: 'low', maxTokens: 2048, historyTurns: 2 },
  agents: [
    { id: 'a', name: '助手', glyph: '◈', accent: '#22d3ee', system: 'be brief' },
    {
      id: 'b',
      name: '编程',
      glyph: '⌘',
      accent: '#4ade80',
      system: 'code',
      maxTokens: 3072,
      effort: 'medium' as const,
    },
  ],
}

describe('parseAgentsFile', () => {
  test('accepts a valid file and returns both agents', () => {
    const file = parseAgentsFile(structuredClone(validFile))
    expect(file.agents).toHaveLength(2)
    expect(file.defaults.model).toBe('claude-opus-5')
  })

  test('fills in missing defaults', () => {
    const file = parseAgentsFile({ agents: validFile.agents })
    expect(file.defaults.model).toBe('claude-opus-5')
    expect(file.defaults.historyTurns).toBe(6)
  })

  test('rejects a missing agents array', () => {
    expect(() => parseAgentsFile({ defaults: validFile.defaults })).toThrow(/non-empty/)
  })

  test('rejects an agent without a system prompt', () => {
    const broken = structuredClone(validFile)
    // @ts-expect-error deliberately removing a required field
    delete broken.agents[0].system
    expect(() => parseAgentsFile(broken)).toThrow(/system/)
  })

  test('rejects a duplicate agent id', () => {
    const broken = structuredClone(validFile)
    broken.agents[1].id = 'a'
    expect(() => parseAgentsFile(broken)).toThrow(/duplicate/)
  })

  test('rejects a non-hex accent', () => {
    const broken = structuredClone(validFile)
    broken.agents[0].accent = 'cyan'
    expect(() => parseAgentsFile(broken)).toThrow(/accent/)
  })

  test('rejects an unknown effort level', () => {
    const broken = structuredClone(validFile)
    // @ts-expect-error deliberately invalid
    broken.agents[0].effort = 'turbo'
    expect(() => parseAgentsFile(broken)).toThrow(/effort/)
  })
})

describe('shipped agents.json', () => {
  test('parses and exposes every dial slot', async () => {
    const raw = await Bun.file(new URL('../agents.json', import.meta.url)).json()
    const file = parseAgentsFile(raw)
    expect(file.agents.length).toBeGreaterThanOrEqual(2)
    for (const a of publicAgents(file)) {
      expect(a.glyph.length).toBeGreaterThan(0)
      expect(a.name.length).toBeLessThanOrEqual(4) // has to fit the tiny hub label
    }
  })
})

describe('publicAgents', () => {
  test('never leaks system prompts to the client', () => {
    const list = publicAgents(parseAgentsFile(structuredClone(validFile)))
    expect(list[0]).toEqual({ id: 'a', name: '助手', glyph: '◈', accent: '#22d3ee' })
    expect(JSON.stringify(list)).not.toContain('be brief')
  })
})

describe('findAgent', () => {
  const file = parseAgentsFile(structuredClone(validFile))

  test('finds an agent by id', () => {
    expect(findAgent(file, 'b').name).toBe('编程')
  })

  test('throws on an unknown id', () => {
    expect(() => findAgent(file, 'nope')).toThrow(/unknown agent/)
  })
})

describe('resolveParams', () => {
  const file = parseAgentsFile(structuredClone(validFile))

  test('falls back to file defaults', () => {
    expect(resolveParams(file, file.agents[0]!)).toEqual({
      model: 'claude-opus-5',
      effort: 'low',
      maxTokens: 2048,
      historyTurns: 2,
    })
  })

  test('lets an agent override defaults', () => {
    const params = resolveParams(file, file.agents[1]!)
    expect(params.maxTokens).toBe(3072)
    expect(params.effort).toBe('medium')
  })
})

describe('buildMessages', () => {
  const history = [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
  ]

  test('appends the prompt as the final user turn', () => {
    const messages = buildMessages(history, 'new', 2)
    expect(messages).toHaveLength(5)
    expect(messages[4]).toEqual({ role: 'user', content: 'new' })
  })

  test('keeps only the trailing N exchanges', () => {
    const messages = buildMessages(history, 'new', 1)
    expect(messages.map(m => m.content)).toEqual(['u2', 'a2', 'new'])
  })

  test('drops history entirely when historyTurns is 0', () => {
    expect(buildMessages(history, 'new', 0)).toEqual([{ role: 'user', content: 'new' }])
  })

  test('starts with a user turn even when the window cuts mid-exchange', () => {
    const messages = buildMessages([{ role: 'assistant', content: 'orphan' }], 'new', 4)
    expect(messages).toEqual([{ role: 'user', content: 'new' }])
  })

  test('drops a dangling user turn so it cannot collide with the prompt', () => {
    const dangling = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'unanswered' },
    ]
    const messages = buildMessages(dangling, 'new', 4)
    expect(messages.map(m => m.content)).toEqual(['u1', 'a1', 'new'])
  })

  test('ignores malformed, empty, and non-array history', () => {
    const messy = [
      null,
      { role: 'system', content: 'nope' },
      { role: 'user', content: '   ' },
      { role: 'user', content: 42 },
      { role: 'user', content: 'ok' },
      { role: 'assistant', content: 'fine' },
    ]
    expect(buildMessages(messy, 'new', 4).map(m => m.content)).toEqual(['ok', 'fine', 'new'])
    expect(buildMessages('not an array', 'new', 4)).toEqual([{ role: 'user', content: 'new' }])
  })

  test('collapses consecutive same-role turns', () => {
    const doubled = [
      { role: 'user', content: 'first' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'reply' },
    ]
    expect(buildMessages(doubled, 'new', 4).map(m => m.content)).toEqual([
      'second',
      'reply',
      'new',
    ])
  })

  test('truncates absurdly long content', () => {
    const messages = buildMessages([], 'x'.repeat(9000), 4)
    expect(messages[0]!.content).toHaveLength(4000)
  })
})

describe('normalizePrompt', () => {
  test('trims surrounding whitespace', () => {
    expect(normalizePrompt('  hello  ')).toBe('hello')
  })

  test('rejects empty and non-string input', () => {
    expect(() => normalizePrompt('   ')).toThrow(/empty/)
    expect(() => normalizePrompt(undefined)).toThrow(/string/)
  })
})

describe('sseFrame', () => {
  test('encodes an event with a JSON payload', () => {
    expect(sseFrame('delta', { text: 'hi' })).toBe('event: delta\ndata: {"text":"hi"}\n\n')
  })

  test('keeps newlines inside the payload from breaking the frame', () => {
    const frame = sseFrame('delta', { text: 'a\nb' })
    expect(frame.split('\n\n')).toHaveLength(2)
    expect(JSON.parse(frame.split('data: ')[1]!.trim()).text).toBe('a\nb')
  })
})
