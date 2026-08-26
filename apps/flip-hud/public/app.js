/**
 * Flip HUD — cover-screen client.
 * Dial picks the agent, push-to-talk captures speech, the reply streams in as text.
 */

const $ = id => document.getElementById(id)

const hud = $('hud')
const dialEl = $('dial')
const ringEl = $('ring')
const hubGlyph = $('hubGlyph')
const hubName = $('hubName')
const statusText = $('statusText')
const hintEl = $('hint')
const talkBtn = $('talk')
const keyBtn = $('keyBtn')
const backBtn = $('backBtn')
const langChip = $('langChip')
const ttsChip = $('ttsChip')
const replyAgent = $('replyAgent')
const replyText = $('replyText')
const replyMeta = $('replyMeta')
const askedText = $('askedText')
const typeSheet = $('typeSheet')
const typeForm = $('typeForm')
const typeInput = $('typeInput')

/* ---------- config ---------- */

const LANGS = [
  { code: 'zh-CN', label: 'ZH' },
  { code: 'en-US', label: 'EN' },
  { code: 'ja-JP', label: 'JA' },
]
const HISTORY_CAP = 16
const STORE = 'fliphud.'

// A token in the launch URL is kept so the installed PWA keeps working.
const urlToken = new URLSearchParams(location.search).get('t')
if (urlToken) localStorage.setItem(`${STORE}token`, urlToken)
const token = urlToken ?? localStorage.getItem(`${STORE}token`) ?? ''

const api = path => (token ? `${path}?t=${encodeURIComponent(token)}` : path)

const load = (key, fallback) => {
  try {
    const raw = localStorage.getItem(STORE + key)
    return raw === null ? fallback : JSON.parse(raw)
  } catch {
    return fallback
  }
}
const save = (key, value) => {
  try {
    localStorage.setItem(STORE + key, JSON.stringify(value))
  } catch {
    /* private mode — settings just won't persist */
  }
}

/* ---------- state ---------- */

const state = {
  agents: [],
  index: 0,
  rotation: 0,
  langIndex: Math.max(0, LANGS.findIndex(l => l.code === load('lang', 'zh-CN'))),
  tts: load('tts', false),
  busy: false,
  abort: null,
}

const agent = () => state.agents[state.index]
const lang = () => LANGS[state.langIndex]

function setStatus(kind, text) {
  hud.dataset.status = kind
  statusText.textContent = text
}

function setHint(text, live = false) {
  hintEl.textContent = text
  hintEl.classList.toggle('live', live)
}

function buzz(pattern) {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    /* vibration is a nicety */
  }
}

/* ---------- dial ---------- */

const SVG_NS = 'http://www.w3.org/2000/svg'
const step = () => 360 / Math.max(1, state.agents.length)

function renderDial() {
  ringEl.replaceChildren()
  const n = state.agents.length
  state.agents.forEach((a, i) => {
    // index 0 sits at 12 o'clock when rotation is 0
    const deg = i * (360 / n) - 90
    const rad = (deg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)

    const tick = document.createElementNS(SVG_NS, 'line')
    tick.setAttribute('class', 'tick')
    tick.setAttribute('x1', (cos * 76).toFixed(2))
    tick.setAttribute('y1', (sin * 76).toFixed(2))
    tick.setAttribute('x2', (cos * 86).toFixed(2))
    tick.setAttribute('y2', (sin * 86).toFixed(2))
    tick.dataset.i = String(i)

    const glyph = document.createElementNS(SVG_NS, 'text')
    glyph.setAttribute('class', 'slot-glyph')
    glyph.setAttribute('x', (cos * 62).toFixed(2))
    glyph.setAttribute('y', (sin * 62).toFixed(2))
    // Counter-rotate so glyphs stay upright as the ring turns.
    glyph.setAttribute('transform', `rotate(${-(i * (360 / n))} ${(cos * 62).toFixed(2)} ${(sin * 62).toFixed(2)})`)
    glyph.textContent = a.glyph
    glyph.dataset.i = String(i)

    ringEl.append(tick, glyph)
  })
  paintSelection()
}

function paintSelection() {
  const a = agent()
  if (!a) return
  document.documentElement.style.setProperty('--accent', a.accent)
  hubGlyph.textContent = a.glyph
  hubName.textContent = a.name
  replyAgent.textContent = a.name
  for (const node of ringEl.children) {
    node.classList.toggle('on', Number(node.dataset.i) === state.index)
  }
  ringEl.setAttribute('transform', `rotate(${state.rotation})`)
}

function selectIndex(next, { silent = false } = {}) {
  const n = state.agents.length
  if (!n) return
  const index = ((next % n) + n) % n
  const changed = index !== state.index
  state.index = index
  // Land on whichever equivalent angle is closest, so a long spin doesn't unwind.
  const target = -index * step()
  state.rotation = target + Math.round((state.rotation - target) / 360) * 360
  save('agent', agent().id)
  paintSelection()
  if (changed && !silent) buzz(8)
}

/* Rotational drag with snap-on-release. */
let drag = null

dialEl.addEventListener('pointerdown', event => {
  const rect = dialEl.getBoundingClientRect()
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  drag = {
    cx,
    cy,
    start: Math.atan2(event.clientY - cy, event.clientX - cx),
    base: state.rotation,
    moved: 0,
    id: event.pointerId,
    // Captured pointers retarget later events to the <svg>, so note the tick now.
    tapIndex: event.target?.dataset?.i,
  }
  dialEl.setPointerCapture(event.pointerId)
  ringEl.classList.add('dragging')
})

dialEl.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return
  const angle = Math.atan2(event.clientY - drag.cy, event.clientX - drag.cx)
  let delta = ((angle - drag.start) * 180) / Math.PI
  if (delta > 180) delta -= 360
  if (delta < -180) delta += 360
  drag.moved = Math.max(drag.moved, Math.abs(delta))
  state.rotation = drag.base + delta

  const nearest = Math.round(-state.rotation / step())
  const n = state.agents.length
  const index = ((nearest % n) + n) % n
  if (index !== state.index) {
    state.index = index
    paintSelection()
    buzz(6)
  }
  ringEl.setAttribute('transform', `rotate(${state.rotation})`)
})

function endDrag(event) {
  if (!drag || (event && event.pointerId !== drag.id)) return
  const tapped = drag.moved < 4 && drag.tapIndex !== undefined ? Number(drag.tapIndex) : null
  ringEl.classList.remove('dragging')
  drag = null
  if (tapped !== null) selectIndex(tapped)
  else selectIndex(Math.round(-state.rotation / step()), { silent: true })
}

dialEl.addEventListener('pointerup', endDrag)
dialEl.addEventListener('pointercancel', endDrag)

dialEl.addEventListener('wheel', event => {
  event.preventDefault()
  selectIndex(state.index + (event.deltaY > 0 ? 1 : -1))
}, { passive: false })

addEventListener('keydown', event => {
  if (typeSheet.hidden === false) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') selectIndex(state.index + 1)
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') selectIndex(state.index - 1)
  else if (event.key === 'Escape') showDial()
})

/* ---------- views ---------- */

function showDial() {
  hud.dataset.view = 'dial'
  setHint('按住说话')
}

function showReply() {
  hud.dataset.view = 'reply'
}

backBtn.addEventListener('click', () => {
  stopSpeaking()
  showDial()
})

/* ---------- history ---------- */

const historyKey = id => `history.${id}`

function history(id) {
  const turns = load(historyKey(id), [])
  return Array.isArray(turns) ? turns : []
}

function remember(id, userText, assistantText) {
  const turns = [...history(id), { role: 'user', content: userText }]
  if (assistantText) turns.push({ role: 'assistant', content: assistantText })
  save(historyKey(id), turns.slice(-HISTORY_CAP))
}

/* ---------- speech out ---------- */

function speak(text) {
  if (!state.tts || !text || !('speechSynthesis' in window)) return
  try {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = lang().code
    utterance.rate = 1.05
    speechSynthesis.cancel()
    speechSynthesis.speak(utterance)
  } catch {
    /* TTS unavailable */
  }
}

function stopSpeaking() {
  try {
    speechSynthesis?.cancel()
  } catch {
    /* no-op */
  }
}

/* ---------- ask ---------- */

async function ask(prompt) {
  const target = agent()
  if (!target || !prompt) return

  state.abort?.abort()
  const controller = new AbortController()
  state.abort = controller
  state.busy = true

  stopSpeaking()
  askedText.textContent = prompt
  replyText.textContent = ''
  replyText.classList.remove('err')
  replyText.classList.add('streaming')
  replyMeta.textContent = ''
  showReply()
  setStatus('thinking', '思考中')
  setHint('生成回复…')

  let answer = ''
  let failed = false

  try {
    const response = await fetch(api('/api/chat'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agentId: target.id,
        message: prompt,
        history: history(target.id),
      }),
      signal: controller.signal,
    })

    if (!response.ok || !response.body) {
      throw new Error(response.status === 401 ? '未授权 (token 不对)' : `HTTP ${response.status}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let cut = buffer.indexOf('\n\n')
      while (cut !== -1) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        cut = buffer.indexOf('\n\n')

        let event = 'message'
        const dataLines = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (!dataLines.length) continue

        let payload
        try {
          payload = JSON.parse(dataLines.join('\n'))
        } catch {
          continue
        }

        if (event === 'delta') {
          if (!answer) setStatus('replying', '回复中')
          answer += payload.text
          replyText.textContent = answer
          replyText.scrollTop = replyText.scrollHeight
        } else if (event === 'error') {
          failed = true
          replyText.classList.add('err')
          replyText.textContent = payload.message ?? '出错了'
        } else if (event === 'done') {
          if (payload.refusal) {
            failed = true
            replyText.classList.add('err')
            replyText.textContent = payload.refusal
          }
          replyMeta.textContent = `${(payload.ms / 1000).toFixed(1)}s · ${payload.outputTokens ?? 0} tok`
        }
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') return
    failed = true
    replyText.classList.add('err')
    replyText.textContent = navigator.onLine === false ? '离线，无法连接主机' : String(error.message ?? error)
  } finally {
    if (state.abort === controller) {
      state.busy = false
      state.abort = null
      replyText.classList.remove('streaming')
    }
  }

  if (failed) {
    setStatus('error', '错误')
    setHint('按住重试')
    buzz([20, 60, 20])
    return
  }

  remember(target.id, prompt, answer)
  setStatus('idle', '待命')
  setHint('按住继续问')
  buzz(12)
  speak(answer)
}

/* ---------- push to talk ---------- */

const SpeechRecognitionImpl = window.SpeechRecognition ?? window.webkitSpeechRecognition
let recognition = null
let capture = null

function ensureRecognition() {
  if (!SpeechRecognitionImpl) return null
  if (recognition) return recognition

  recognition = new SpeechRecognitionImpl()
  recognition.continuous = true
  recognition.interimResults = true
  recognition.maxAlternatives = 1

  recognition.addEventListener('result', event => {
    if (!capture) return
    let interim = ''
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i]
      const text = result[0]?.transcript ?? ''
      if (result.isFinal) capture.final += text
      else interim += text
    }
    capture.interim = interim
    setHint(`${capture.final}${interim}` || '听着…', true)
  })

  recognition.addEventListener('error', event => {
    if (!capture) return
    capture.error = event.error
  })

  recognition.addEventListener('end', () => {
    if (!capture) return
    const { final, interim, error, released } = capture
    const text = `${final}${interim}`.trim()
    capture = null

    if (error === 'not-allowed' || error === 'service-not-allowed') {
      setStatus('error', '无麦克风')
      setHint('麦克风被拒绝，改用打字')
      openTypeSheet()
      return
    }
    if (!released) {
      // Recognizer gave up before the button came back up — keep the mic hot.
      startCapture()
      return
    }
    if (!text) {
      setStatus('idle', '待命')
      setHint(error === 'no-speech' ? '没听清，再按一次' : '按住说话')
      return
    }
    ask(text)
  })

  return recognition
}

function startCapture() {
  const engine = ensureRecognition()
  if (!engine) return false
  engine.lang = lang().code
  capture = { final: '', interim: '', error: null, released: false }
  try {
    engine.start()
    return true
  } catch {
    // Already running (fast double-press) — reuse the live session.
    return true
  }
}

function pressTalk(event) {
  event.preventDefault()
  if (typeSheet.hidden === false) return
  state.abort?.abort()
  stopSpeaking()

  if (!SpeechRecognitionImpl) {
    openTypeSheet()
    return
  }
  if (!startCapture()) {
    openTypeSheet()
    return
  }
  try {
    talkBtn.setPointerCapture(event.pointerId)
  } catch {
    /* keyboard-driven press has no pointer */
  }
  setStatus('listening', '聆听')
  setHint('听着…', true)
  buzz(15)
}

function releaseTalk(event) {
  event?.preventDefault()
  if (!capture) return
  capture.released = true
  setStatus('thinking', '识别中')
  try {
    recognition.stop()
  } catch {
    /* already stopping */
  }
}

talkBtn.addEventListener('pointerdown', pressTalk)
talkBtn.addEventListener('pointerup', releaseTalk)
talkBtn.addEventListener('pointercancel', releaseTalk)
talkBtn.addEventListener('pointerleave', releaseTalk)
talkBtn.addEventListener('contextmenu', event => event.preventDefault())

/* Space bar mirrors push-to-talk for desktop testing. */
addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.repeat || typeSheet.hidden === false) return
  event.preventDefault()
  pressTalk(event)
})
addEventListener('keyup', event => {
  if (event.code !== 'Space' || typeSheet.hidden === false) return
  releaseTalk(event)
})

/* ---------- typing fallback ---------- */

function openTypeSheet() {
  typeSheet.hidden = false
  typeInput.value = ''
  setTimeout(() => typeInput.focus(), 30)
}

function closeTypeSheet() {
  typeSheet.hidden = true
  typeInput.blur()
}

keyBtn.addEventListener('click', openTypeSheet)

typeForm.addEventListener('submit', event => {
  event.preventDefault()
  const text = typeInput.value.trim()
  closeTypeSheet()
  if (text) ask(text)
})

typeSheet.addEventListener('pointerdown', event => {
  if (event.target === typeSheet) closeTypeSheet()
})

typeInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeTypeSheet()
})

/* ---------- chips ---------- */

langChip.addEventListener('click', () => {
  state.langIndex = (state.langIndex + 1) % LANGS.length
  save('lang', lang().code)
  langChip.textContent = lang().label
  buzz(8)
})

ttsChip.addEventListener('click', () => {
  state.tts = !state.tts
  save('tts', state.tts)
  ttsChip.dataset.on = state.tts ? '1' : '0'
  if (!state.tts) stopSpeaking()
  buzz(8)
})

/* ---------- keep the cover screen awake ---------- */

let wakeLock = null
async function keepAwake() {
  try {
    wakeLock = (await navigator.wakeLock?.request('screen')) ?? null
  } catch {
    /* denied or unsupported */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') keepAwake()
})

/* ---------- boot ---------- */

async function boot() {
  langChip.textContent = lang().label
  ttsChip.dataset.on = state.tts ? '1' : '0'
  setStatus('offline', '连线中')

  try {
    const response = await fetch(api('/api/agents'))
    if (!response.ok) throw new Error(response.status === 401 ? '未授权' : `HTTP ${response.status}`)
    const data = await response.json()
    state.agents = data.agents ?? []
  } catch (error) {
    setStatus('error', '离线')
    setHint(`连不上主机 · ${error.message ?? error}`)
    hubGlyph.textContent = '⚠'
    hubName.textContent = '离线'
    return
  }

  if (!state.agents.length) {
    setStatus('error', '无 Agent')
    setHint('agents.json 是空的')
    return
  }

  const savedId = load('agent', null)
  const savedIndex = state.agents.findIndex(a => a.id === savedId)
  renderDial()
  selectIndex(savedIndex >= 0 ? savedIndex : 0, { silent: true })
  setStatus('idle', '待命')
  showDial()

  if (!SpeechRecognitionImpl) setHint('此浏览器无语音识别 · 点 ⌨ 打字')
  keepAwake()

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {})
  }
}

// Block pinch-zoom and double-tap-zoom so the HUD stays pixel-locked.
document.addEventListener('gesturestart', event => event.preventDefault())
document.addEventListener('dblclick', event => event.preventDefault())

boot()
