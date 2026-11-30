// The context mod's pure logic: settings, warning levels and the handoff text, with no `$` in
// sight, so plain node can test it (tests/logic.test.mjs). register.tsx does everything that
// touches the engine.

// The defaults of tools/features.json (the `context` entry). Every feature is off by default.
export const DEFAULT_LEVELS = [70, 85, 95]
export const MAX_RULES = 4000
export const HANDOFF_FILE = 'HANDOFF.md'
export const HANDOFF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const HANDOFF_MAX_CHARS = 6000
export const PROMPTS_KEPT = 8
export const PROMPT_CHARS = 200
export const FILES_KEPT = 200

const asObject = v => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {})

// "70,85,95" -> [70, 85, 95]: whole numbers 1 to 99, at most 5, sorted, no repeats.
// Anything else (a word, 0, 100, 2.5, six levels, nothing at all) gives the defaults.
export function parseLevels(text) {
  if (typeof text !== 'string') return [...DEFAULT_LEVELS]
  const parts = text
    .split(/[\s,;]+/)
    .map(p => p.trim())
    .filter(p => p !== '')

  if (parts.length === 0 || parts.length > 5) return [...DEFAULT_LEVELS]
  const levels = []

  for (const p of parts) {
    if (!/^\d{1,2}$/.test(p)) return [...DEFAULT_LEVELS]
    const n = Number(p)

    if (n < 1 || n > 99) return [...DEFAULT_LEVELS]
    if (!levels.includes(n)) levels.push(n)
  }

  return levels.sort((a, b) => a - b)
}

// The settings file the Blush manager writes, read into what the mod uses. {} (or anything
// broken) is every feature off.
export function readSettings(live) {
  const features = asObject(asObject(live).features)
  const warn = asObject(features.contextWarn)
  const pin = asObject(features.pinRules)
  const rules = typeof pin.rules === 'string' ? pin.rules.trim().slice(0, MAX_RULES) : ''

  return {
    warnOn: warn.on === true,
    levels: parseLevels(warn.levels),
    loadHandoff: warn.loadHandoff !== false,
    pinOn: pin.on === true,
    rules,
  }
}

// The highest level the fill has reached, or 0 below the first (or with no fill known).
export function levelFor(percent, levels) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 0
  let reached = 0

  for (const l of levels) if (percent >= l) reached = l

  return reached
}

// What "Hide" remembers after a new reading: a fill that dropped below the hidden level
// (a compaction) forgets it, so crossing the level again warns again.
export function keepHidden(hidden, level) {
  return level < hidden ? level : hidden
}

// Whether the band shows: a level reached and not hidden.
export function shouldWarn(level, hidden) {
  return level > 0 && level > hidden
}

// A theme color per level, warmer the higher it is among the levels: the top one is `error`.
const WARMTH = ['suggestion', 'claude', 'warning', 'error']

export function colorFor(level, levels) {
  const rank = levels.indexOf(level)
  const fromTop = rank < 0 ? 0 : levels.length - 1 - rank

  return WARMTH[Math.max(0, WARMTH.length - 1 - fromTop)]
}

export function bandText(percent) {
  return `Context ${Math.round(percent)}% full`
}

// One line, whitespace folded, cut to `max` characters with an ellipsis.
export function oneLine(text, max) {
  const t = String(text).replace(/\s+/g, ' ').trim()

  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

// The person's prompts among session messages, oldest first, the newest `count` of them.
// Tool results and engine rows (`<command-name>`, `<local-command-stdout>`, reminders) are not
// prompts.
export function userPrompts(messages, count = PROMPTS_KEPT, max = PROMPT_CHARS) {
  if (!Array.isArray(messages)) return []

  return messages
    .filter(m => m !== null && typeof m === 'object' && m.role === 'user' && typeof m.text === 'string')
    .map(m => m.text.trim())
    .filter(t => t !== '' && !t.startsWith('<'))
    .slice(-count)
    .map(t => oneLine(t, max))
}

// A changed file's path, relative to the session root when it is inside it.
export function relPath(root, path) {
  const norm = p => String(p).replace(/\\/g, '/')
  const r = norm(root).replace(/\/+$/, '')
  const p = norm(path)
  const isWin = /^[A-Za-z]:\//.test(r)
  const same = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b)

  if (r !== '' && p.length > r.length + 1 && same(p.slice(0, r.length), r) && p[r.length] === '/') {
    return p.slice(r.length + 1)
  }

  return p
}

// The file path a file-changing tool call names, or undefined for any other call.
export function changedPath(tool, input) {
  const i = asObject(input)

  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') {
    return typeof i.file_path === 'string' && i.file_path !== '' ? i.file_path : undefined
  }
  if (tool === 'NotebookEdit') {
    const p = i.notebook_path ?? i.file_path

    return typeof p === 'string' && p !== '' ? p : undefined
  }

  return undefined
}

// Adds a path to the list of changed files: once each, the newest last, at most FILES_KEPT.
export function addChanged(list, path) {
  const next = list.filter(p => p !== path)

  next.push(path)

  return next.slice(-FILES_KEPT)
}

const pad = n => String(n).padStart(2, '0')

export function stamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// The text of HANDOFF.md. No model call: what the person asked, which files changed, and a note
// for the next session.
export function buildHandoff({ date, prompts, files }) {
  const lines = [
    '# Handoff',
    '',
    `Written by /handoff on ${stamp(date)}.`,
    '',
    'Next session: read this file first, then carry on where the last session stopped.',
    '',
    `## The last ${prompts.length === 1 ? 'prompt' : `${prompts.length} prompts`} (oldest first)`,
    '',
  ]

  if (prompts.length === 0) lines.push('(none found)')
  prompts.forEach((p, i) => lines.push(`${i + 1}. ${p}`))
  lines.push('', '## Files changed this session', '')
  if (files.length === 0) lines.push('(none recorded)')
  for (const f of files) lines.push(`- ${f}`)
  lines.push('')

  return lines.join('\n')
}

// Whether a HANDOFF.md modified at `mtimeMs` is recent enough to load at `now`.
export function isFresh(mtimeMs, now) {
  return typeof mtimeMs === 'number' && now - mtimeMs <= HANDOFF_MAX_AGE_MS && mtimeMs <= now + 60000
}

export function handoffSection(text) {
  return {
    id: 'blush-handoff',
    text: `# Notes from your previous session (HANDOFF.md)\n${String(text).slice(0, HANDOFF_MAX_CHARS)}`,
    scope: 'session',
  }
}

export function rulesSection(rules) {
  return { id: 'blush-pinned-rules', text: `# Rules the person pinned (always follow these)\n${rules}`, scope: 'session' }
}

// The sections this mod adds to the system prompt, given what is on: none when nothing is.
export function extraSections(settings, handoffText) {
  const out = []

  if (settings.warnOn && settings.loadHandoff && typeof handoffText === 'string' && handoffText.trim() !== '') {
    out.push(handoffSection(handoffText))
  }
  if (settings.pinOn && settings.rules !== '') out.push(rulesSection(settings.rules))

  return out
}

// A root and a file name joined with the root's own separator.
export function joinPath(root, name) {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'

  return `${root.replace(/[\\/]+$/, '')}${sep}${name}`
}
