// Workbench's pure helpers: settings, format rules, argument splitting, risky-command detection
// and the small bits of /undo-last. Nothing here touches `$`, so register.ts stays the only file
// that does (older Claude Code versions refuse `$` passed across an import).

export const DEFAULT_RULES =
  '.js .jsx .ts .tsx .json .css .md = prettier --write {file}\n.py = black -q {file}\n.rs = rustfmt {file}\n.go = gofmt -w {file}'

export const KEEP = 20

const asObject = v => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {})

// The Blush manager's file ({ features: { snapshot: {...}, format: {...} } }) to settings; anything
// missing or of the wrong type falls back to features.json's defaults, every feature off.
export function readSettings(live) {
  const features = asObject(asObject(live).features)
  const snap = asObject(features.snapshot)
  const fmt = asObject(features.format)
  const every = typeof snap.every === 'number' && Number.isFinite(snap.every) ? Math.min(120, Math.max(1, Math.round(snap.every))) : 10

  return {
    snapshot: { on: snap.on === true, every },
    format: { on: fmt.on === true, rules: typeof fmt.rules === 'string' ? fmt.rules.slice(0, 2000) : DEFAULT_RULES },
  }
}

// ---------- format rules ----------

// A command line to its arguments, the way a simple shell would split it: whitespace separates,
// "double" and 'single' quotes keep text together (and are removed). Backslashes are kept as they
// are, so Windows paths survive. Undefined when a quote is left open.
export function splitArgs(text) {
  const out = []
  let cur = ''
  let has = false
  let quote = ''

  for (const ch of String(text)) {
    if (quote !== '') {
      if (ch === quote) quote = ''
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += ch
      has = true
    }
  }

  if (quote !== '') return undefined
  if (has) out.push(cur)

  return out
}

// One rule per line: `exts = command`, exts separated by spaces or commas, each starting with a
// dot. Blank lines, # comments and malformed lines are skipped.
export function parseRules(text) {
  const rules = []

  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()

    if (line === '' || line.startsWith('#')) continue
    const eq = line.indexOf('=')

    if (eq < 0) continue
    const exts = line
      .slice(0, eq)
      .split(/[\s,]+/)
      .filter(x => x !== '')

    if (exts.length === 0 || !exts.every(x => /^\.[^\s.,=/\\][^\s,=/\\]*$/.test(x))) continue
    const argv = splitArgs(line.slice(eq + 1).trim())

    if (argv === undefined || argv.length === 0 || argv[0] === '') continue
    rules.push({ exts: exts.map(x => x.toLowerCase()), argv })
  }

  return rules
}

// The first rule with an extension the file name ends with (case-insensitive), and that extension.
export function matchRule(rules, file) {
  const name = String(file).replace(/\\/g, '/').split('/').pop().toLowerCase()

  for (const rule of rules) {
    const ext = rule.exts.find(x => name.endsWith(x) && name.length > x.length)

    if (ext !== undefined) return { rule, ext }
  }

  return undefined
}

// The rule's arguments with {file} replaced by the path; without a {file}, the path goes last.
export function buildArgv(argv, file) {
  if (!argv.some(a => a.includes('{file}'))) return [...argv, file]

  return argv.map(a => a.split('{file}').join(file))
}

// prettier from C:\x\prettier.cmd or /usr/bin/prettier: the name a person knows the formatter by.
export function formatterName(cmd) {
  return String(cmd)
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.(cmd|bat|exe|ps1)$/i, '')
}

// On Windows a formatter is often a .cmd shim, which a runner without a shell can't start. cmd.exe
// can, but it reads & | < > ^ % (and quotes) as its own syntax, so arguments holding any of them
// are refused (undefined). A first argument with spaces would be quoted, and cmd strips the
// first and last quote of such a line; `call` in front keeps the line from starting with one.
export function cmdFallback(argv) {
  if (argv.length === 0 || argv.some(a => /[&|<>^%"\r\n]/.test(a))) return undefined

  return /\s/.test(argv[0]) ? ['cmd', '/d', '/c', 'call', ...argv] : ['cmd', '/d', '/c', ...argv]
}

export function isAbsolute(p) {
  return /^(?:[A-Za-z]:[\\/]|[\\/])/.test(String(p))
}

// The file's absolute path: as given when absolute, else under the session's folder.
export function resolvePath(cwd, file) {
  if (isAbsolute(file)) return String(file)
  const sep = /^[A-Za-z]:|\\/.test(cwd) ? '\\' : '/'

  return `${String(cwd).replace(/[\\/]+$/, '')}${sep}${String(file).replace(/^\.[\\/]/, '')}`
}

const norm = p => String(p).replace(/\\/g, '/').replace(/\/+$/, '')

// Whether `file` is inside the folder `root` (Windows drive paths compared without case).
export function isInside(root, file) {
  let r = norm(root)
  let f = norm(file)

  if (/^[A-Za-z]:/.test(r) || /^[A-Za-z]:/.test(f)) {
    r = r.toLowerCase()
    f = f.toLowerCase()
  }

  return f === r || f.startsWith(r + '/')
}

// The path relative to the root when inside it, else as given; forward slashes.
export function relativeTo(root, file) {
  const f = norm(file)

  return isInside(root, file) ? f.slice(norm(root).length + 1) : f
}

export function looksWindows(cwd) {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(String(cwd))
}

// ---------- risky shell commands ----------

// Where a command starts: the line's start, after a separator, inside $( ) or after a wrapper.
const AT = String.raw`(?:^|[;&|(\n{]|\$\(|\s-exec(?:dir)?\s+|\b(?:sudo|xargs|nohup|time|exec|command|env)\s+)\s*`
const WORDS =
  'rm|rmdir|mv|cp|del|erase|rd|ri|ren|rename|move|unlink|truncate|shred|remove-item|move-item|rename-item|copy-item|clear-content|set-content|out-file'
const GIT_SUBS = 'checkout|reset|clean|restore|stash|switch|rebase|merge|pull|cherry-pick|revert|apply|am|rm|mv'

// A shell command (Bash or PowerShell) that may delete or overwrite files: rm, mv, cp, del,
// Remove-Item and friends, the git commands that rewrite the working tree, sed/perl -i, find
// -delete, and a `>` redirect that truncates a file (not >>, 2>&1, => or > /dev/null).
export const RISKY = new RegExp(
  [
    `${AT}(?:${WORDS})(?=\\s|$|[;&|)])`,
    `${AT}git(?:\\s+(?:-[Cc]\\s+\\S+|--[\\w-]+(?:=\\S+)?))*\\s+(?:${GIT_SUBS})(?=\\s|$|[;&|)])`,
    `${AT}(?:sed|perl)\\s+(?:[^;&|\\n]*\\s)?(?:-[a-zA-Z]*i|--in-place)`,
    String.raw`\bfind\b[^;&|\n]*\s-delete\b`,
    String.raw`(?<![>=<\-&\d])>(?![>&=])\s*(?!(?:\/dev\/null|\$null|nul)(?:\s|$|[;&|)]))[^\s;&|)]`,
  ].join('|'),
  'i',
)

export function isRisky(command) {
  return typeof command === 'string' && RISKY.test(command)
}

// ---------- snapshots ----------

// Whether a new snapshot is due: none yet, or the newest older than `every` minutes.
export function isDue(list, now, everyMin) {
  return list.length === 0 || now - list[0].time >= everyMin * 60000
}

// Newest first; the ones past `keep` are returned to have their refs deleted.
export function prune(list, keep = KEEP) {
  return { kept: list.slice(0, keep), dropped: list.slice(keep) }
}

// /undo-last's arguments: '' → the newest, 'list', or a number n ≥ 1.
export function parseUndoArgs(args) {
  const a = String(args ?? '').trim().toLowerCase()

  if (a === '') return { kind: 'restore', n: 1 }
  if (a === 'list' || a === 'ls') return { kind: 'list' }
  if (/^\d+$/.test(a) && Number(a) >= 1) return { kind: 'restore', n: Number(a) }

  return { kind: 'bad' }
}

export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000))

  if (s < 60) return 'just now'
  const m = Math.round(s / 60)

  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)

  if (h < 24) return m % 60 === 0 ? `${h} h ago` : `${h} h ${m % 60} min ago`
  const d = Math.floor(h / 24)

  return `${d} day${d === 1 ? '' : 's'} ago`
}

const pad = n => String(n).padStart(2, '0')

// "14:02" today, "Nov 28 14:02" before.
export function clock(time, now) {
  const t = new Date(time)
  const n = new Date(now)
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`

  if (t.toDateString() === n.toDateString()) return hm

  return `${t.toLocaleString('en', { month: 'short' })} ${t.getDate()} ${hm}`
}

export function describe(snap, now) {
  return `${clock(snap.time, now)} (${ago(now - snap.time)}), before ${snap.reason}`
}

export function listText(list, now, repo) {
  if (list.length === 0) return `No snapshots yet for ${repo}.`
  const lines = list.map((s, i) => `${i + 1}. ${describe(s, now)}  ${s.sha.slice(0, 8)}`)

  return `Snapshots of ${repo}, newest first:\n${lines.join('\n')}\n\n/undo-last restores 1, /undo-last <n> another.`
}

// What a snapshot is taken for: the tool and its file, or the shell command's first line, short.
export function reasonFor(tool, input, root) {
  if (tool === 'Bash' || tool === 'PowerShell') {
    const first = String(input.command ?? '').trim().split(/\r?\n/)[0]

    return `${tool}: ${first.length > 60 ? first.slice(0, 59) + '…' : first}`
  }

  const file = input.file_path ?? input.notebook_path

  return typeof file === 'string' ? `${tool} ${relativeTo(root, file)}` : tool
}

// The first line worth showing from a failed formatter's output.
export function firstLine(text) {
  const line = String(text ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l !== '')

  return line === undefined ? undefined : line.length > 160 ? line.slice(0, 159) + '…' : line
}
