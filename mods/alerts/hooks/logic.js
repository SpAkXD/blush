// The alerts mod's pure logic: settings, texts and timers, with no `$` in sight, so plain node
// can test it (tests/logic.test.mjs). register.ts does everything that touches the engine.

// The defaults of tools/features.json (the `alerts` entry). Every feature is off by default.
export const DEFAULTS = {
  needsYou: { on: false, after: 20, permission: true, notify: true, sound: true },
  modelSwitch: { on: false },
  cacheTimer: { on: false, ttl: '5m', warn: 60 },
  sounds: { on: false, pack: 'chime' },
  speak: { on: false, maxChars: 300, after: 30 },
  focus: { on: false, minutes: 25 },
}

const LIMITS = {
  'needsYou.after': [0, 600],
  'cacheTimer.warn': [10, 600],
  'speak.maxChars': [50, 2000],
  'speak.after': [0, 600],
  'focus.minutes': [5, 180],
}

const CHOICES = {
  'cacheTimer.ttl': ['5m', '1h'],
  'sounds.pack': ['chime', 'retro', 'calm'],
}

export const PACKS = CHOICES['sounds.pack']

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

// The settings file's `{ features: { needsYou: { on: true, ... } } }`, every value checked and
// anything missing or wrong taken from DEFAULTS.
export function readSettings(live) {
  const features = isObject(live) && isObject(live.features) ? live.features : {}
  const out = {}

  for (const [id, defaults] of Object.entries(DEFAULTS)) {
    const given = isObject(features[id]) ? features[id] : {}
    const feature = {}

    for (const [key, fallback] of Object.entries(defaults)) {
      const value = given[key]
      const path = `${id}.${key}`

      if (typeof fallback === 'boolean') {
        feature[key] = typeof value === 'boolean' ? value : fallback
      } else if (typeof fallback === 'number') {
        const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
        const [min, max] = LIMITS[path] ?? [-Infinity, Infinity]

        feature[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
      } else {
        feature[key] = CHOICES[path] !== undefined && CHOICES[path].includes(value) ? value : fallback
      }
    }

    out[id] = feature
  }

  return out
}

// "45s", "3m 05s", "1h 02m"
export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000))

  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)

  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`

  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

// 252 -> "4:12", 3600 -> "60:00"
export function fmtClock(seconds) {
  const s = Math.max(0, Math.ceil(seconds))

  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export const ttlSeconds = ttl => (ttl === '1h' ? 3600 : 300)

// How long "cache cold" stays on the status line after the cache went cold.
export const COLD_SHOW_MS = 60000

// At most one needs-you alert per this many milliseconds.
export const ALERT_GAP_MS = 5000

export const canAlert = (now, lastAt) => lastAt <= 0 || now - lastAt >= ALERT_GAP_MS

// The status line: a running focus timer first, else the cache countdown, else nothing.
// focusUntil / cacheUntil are epoch ms, 0 when not running. The cache countdown moves in steps
// of five seconds, the focus countdown in minutes, so the line only changes that often.
export function statusText(now, { focusUntil = 0, cacheUntil = 0 } = {}) {
  if (focusUntil > now) return `focus ${Math.ceil((focusUntil - now) / 60000)}m left`

  if (cacheUntil > 0) {
    const left = cacheUntil - now

    if (left > 0) return `cache warm ${fmtClock(Math.ceil(left / 5000) * 5)}`
    if (left > -COLD_SHOW_MS) return 'cache cold'
  }

  return undefined
}

// Whether the "goes cold soon" warning is due: once, while the cache is still warm, and only
// when the warning comes after the turn (a warning longer than the cache lifetime never fires).
export function cacheWarnDue(now, cacheUntil, warnSeconds, ttl, isWarned) {
  if (isWarned || cacheUntil <= 0 || warnSeconds >= ttlSeconds(ttl)) return false
  const left = cacheUntil - now

  return left > 0 && left <= warnSeconds * 1000
}

export const cacheWarnText = leftMs => `Prompt cache goes cold in ${fmtClock(leftMs / 1000)} – reply now to keep it`

export const soundAsset = (pack, event) => `sounds/${PACKS.includes(pack) ? pack : 'chime'}/${event}.wav`

// The pack the alerts use: the chosen one when the sound pack feature is on, else chime.
export const packOf = settings => (settings.sounds.on ? settings.sounds.pack : 'chime')

// "/focus", "/focus 40", "/focus off"
export function parseFocusArgs(args) {
  const a = String(args ?? '').trim().toLowerCase()

  if (a === '') return { kind: 'show' }
  if (['off', 'stop', 'end', 'cancel', 'done'].includes(a)) return { kind: 'off' }
  const m = a.match(/^(\d{1,3})\s*(m|min|mins|minutes?)?$/)

  if (m !== null) {
    const minutes = Number(m[1])

    if (minutes >= 1 && minutes <= 600) return { kind: 'start', minutes }
  }

  return { kind: 'bad' }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// What happened while a focus timer held the alerts.
export function meanwhile({ turns = 0, needs = 0, models = 0, cache = 0 } = {}) {
  const parts = []

  if (turns > 0) parts.push(`${plural(turns, 'turn', 'turns')} finished`)
  if (needs > 0) parts.push(`${needs} needed you`)
  if (models > 0) parts.push(`the model changed ${models === 1 ? 'once' : `${models} times`}`)
  if (cache > 0) parts.push('the prompt cache went cold')

  return parts.length === 0 ? 'Nothing happened meanwhile.' : `Meanwhile: ${parts.join(', ')}.`
}

export const focusSummary = held => `Focus done. ${meanwhile(held)}`

// One line about the tool call waiting for permission.
export function describeAsk(tool, input) {
  const name = typeof tool === 'string' && tool !== '' ? tool.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, '$1: ') : 'a tool'
  const i = isObject(input) ? input : {}
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  let detail = ''

  if (typeof i.command === 'string') detail = i.command.replace(/\s+/g, ' ').trim()
  else if (typeof i.file_path === 'string') detail = i.file_path.split(/[\\/]/).pop() ?? ''
  else if (typeof i.url === 'string') detail = i.url
  else if (typeof i.pattern === 'string') detail = i.pattern

  return detail === '' ? name : `${name} (${cut(detail, 60)})`
}

// Claude's answer as something worth reading aloud: no code, no markdown, no links, cut to
// maxChars at the end of a sentence where one is near, else at a word.
export function cleanForSpeech(answer, maxChars) {
  if (typeof answer !== 'string') return ''
  let t = answer.replace(/\r\n?/g, '\n')

  t = t.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '\n') // fenced code, closed or not
  t = t.replace(/`[^`\n]*`/g, '') // inline code
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links: their text
  t = t.replace(/<(?:https?|ftp):[^>\s]*>/gi, '')
  t = t.replace(/\b(?:https?|ftp):\/\/[^\s)>\]]+/gi, '') // URLs
  t = t.replace(/\bwww\.[^\s)>\]]+/gi, '')
  t = t.replace(/<\/?[a-z][^>]*>/gi, '') // html tags
  t = t.replace(/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, '') // table rules
  t = t.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '') // headings, quotes, lists
  t = t.replace(/^\s*(?:[-*_]\s*){3,}$/gm, '') // horizontal rules
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2') // bold
  t = t.replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1$2') // italic *x*
  t = t.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2') // italic _x_
  t = t.replace(/~~(.+?)~~/g, '$1')
  t = t.replace(/^.*\|.*$/gm, row =>
    row
      .split('|')
      .map(cell => cell.trim())
      .filter(cell => cell !== '')
      .join(', '),
  ) // table rows: their cells

  const lines = t
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(l => l !== '' && /[\p{L}\p{N}]/u.test(l))
  const text = lines
    .map((l, i) => (i < lines.length - 1 && !/[.!?:;,…]$/.test(l) ? `${l}.` : l))
    .join(' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/([.,;:!?]){2,}/g, '$1')
    .trim()

  const max = Math.max(1, Math.floor(maxChars))

  if (text.length <= max) return text
  const head = text.slice(0, max + 1)
  let end = -1

  for (const m of head.matchAll(/[.!?…](?=\s|$)/g)) if (m.index < max) end = m.index + 1

  if (end >= max * 0.4) return head.slice(0, end).trim()
  const space = head.lastIndexOf(' ', max)
  const cut = space > max * 0.4 ? head.slice(0, space) : text.slice(0, max)

  return cut.replace(/[\s,;:–—-]+$/, '').trim()
}

// A path for a PowerShell single-quoted string: backslashes, quotes doubled.
export const psQuote = path => `'${String(path).replace(/\//g, '\\').replace(/'/g, "''")}'`

export const psPlayCommand = path => `(New-Object Media.SoundPlayer ${psQuote(path)}).PlaySync()`

// Reads the text to speak from standard input, as UTF-8, so no quoting can break it.
export const PS_SPEAK_COMMAND =
  '[Console]::InputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; ' +
  '(New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak([Console]::In.ReadToEnd())'

// What session.info's platform, or else machine().sysname, says about the host.
export function platformOf(platform, sysname) {
  if (platform === 'windows' || platform === 'macos' || platform === 'linux' || platform === 'wsl') return platform
  if (typeof sysname === 'string') {
    if (/^windows/i.test(sysname)) return 'windows'
    if (/^darwin/i.test(sysname)) return 'macos'
    if (/^linux/i.test(sysname)) return 'linux'
  }

  return 'unknown'
}
