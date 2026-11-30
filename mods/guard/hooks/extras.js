// The guard's optional extras: secrets, protected branches, token waste, a scope fence and a
// per-turn diff budget. Each starts off and is switched on in Blush. Pure functions: register.ts
// feeds them what a tool call holds and gets back a reason to block, or undefined.

// ---------- small helpers ----------

const slash = p => String(p ?? '').replace(/\\/g, '/')
const base = p => slash(p).split('/').filter(Boolean).pop() ?? ''

// "release*" → /^release.*$/i ; list items separated by commas, spaces or new lines
export function globList(text) {
  return String(text ?? '')
    .split(/[\n,]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map(g => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'))
}

// words of a shell command, quotes and separators taken off (good enough to spot paths and verbs)
export function words(command) {
  return String(command ?? '')
    .split(/[\s;|&()<>`]+/)
    .map(w => w.replace(/^['"]+|['",]+$/g, ''))
    .filter(Boolean)
}

// ---------- secrets ----------

const SECRET_NAMES = [
  /^\.env$/i,
  /^\.env\.(?!example$|sample$|template$|dist$|defaults?$)[\w.-]+$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|ovpn)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.\w+)?$/i,
  /^(credentials|secrets?)\.(json|ya?ml|toml|ini|txt)$/i,
  /^\.(netrc|pgpass|npmrc|pypirc|git-credentials|htpasswd)$/i,
  /^service-account.*\.json$/i,
]
const SECRET_DIRS = /(^|\/)(\.?secrets?|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker)(\/|$)/i

export function isSecretPath(path, extra = []) {
  const p = slash(path)
  const name = base(p)

  // templates and public keys are meant to be read
  if (name === '' || /\.(example|sample|template|pub)$/i.test(name)) return false
  if (SECRET_NAMES.some(rx => rx.test(name))) return true
  if (SECRET_DIRS.test(p)) return true

  return extra.some(rx => rx.test(p) || rx.test(name))
}

const READERS = new Set(
  'cat tac less more head tail type bat nl grep egrep fgrep rg ag ack findstr awk gawk sed cut sort uniq strings xxd od hexdump base64 openssl cp copy scp rsync curl wget source . python python3 node ruby perl php jq yq get-content gc select-string sls import-csv copy-item cpi cpy'.split(
    ' ',
  ),
)

// Why a shell command would show a secret, or undefined.
export function secretCommand(command, extra = []) {
  const text = String(command ?? '')
  const ws = words(text)

  // dumping every variable at once
  if (/(^|[;&|(]\s*)(env|printenv|export\s+-p|declare\s+-x|compgen\s+-v)\s*($|[;&|>)])/.test(text)) return 'prints every environment variable, secrets included'
  if (/(^|[;&|(]\s*)set\s*($|[;&|>)])/i.test(text)) return 'prints every environment variable, secrets included'
  if (/\b(get-childitem|gci|dir|ls|get-item|gi)\s+env:\\?\*?\s*($|[;&|)])/i.test(text)) return 'prints every environment variable, secrets included'
  if (/\bdocker(-compose|\s+compose)\s+(.*\s)?config\b/i.test(text)) return 'docker compose config prints the resolved secrets'

  const reads = ws.some(w => READERS.has(w.toLowerCase())) || /<\s*\S/.test(text)
  const secret = ws.find(w => isSecretPath(w, extra))

  return reads && secret !== undefined ? `reads ${base(secret) || secret}, which holds secrets` : undefined
}

// ---------- protected branches ----------

// The branch HEAD points at, from .git/HEAD's text ("ref: refs/heads/main").
export function branchOf(headText) {
  const m = String(headText ?? '').match(/^ref:\s*refs\/heads\/(.+)$/m)

  return m ? m[1].trim() : undefined
}

// Why a git command breaks the branch rules, or undefined. branch: the current one (may be undefined).
export function branchCommand(command, branch, protectedList) {
  const text = String(command ?? '')

  if (!/\bgit\b/.test(text)) return undefined
  const isCommit = /\bgit\s+(?:-\S+\s+)*commit\b/.test(text)
  const isPush = /\bgit\s+(?:-\S+\s+)*push\b/.test(text)

  if (!isCommit && !isPush) return undefined
  if (/(^|\s)--no-verify\b/.test(text) || (isCommit && /\bcommit\b[^;&|]*\s-[a-zA-Z]*n[a-zA-Z]*\b/.test(text))) return 'skips the repository hooks (--no-verify)'

  const guarded = name => name !== undefined && protectedList.some(rx => rx.test(name))

  if (isPush) {
    // an explicit target: "git push origin main", "HEAD:main", "+main", "feature:release-2"
    const tail = text.slice(text.search(/\bpush\b/) + 4).split(/[;&|]/)[0]
    const targets = words(tail)
      .filter(w => !w.startsWith('-'))
      .slice(1)
      .map(w => w.replace(/^\+/, '').split(':').pop())

    const hit = targets.find(t => guarded(t.replace(/^refs\/heads\//, '')))

    if (hit !== undefined) return `pushes to ${hit}, a protected branch: make a branch and open a pull request`
    if (targets.length === 0 && guarded(branch)) return `pushes ${branch}, a protected branch: make a branch and open a pull request`

    return undefined
  }

  return guarded(branch) ? `commits straight to ${branch}, a protected branch: make a branch first` : undefined
}

// ---------- token waste ----------

const LOCKFILES = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|poetry\.lock|pipfile\.lock|composer\.lock|gemfile\.lock|go\.sum|packages\.lock\.json|podfile\.lock|flake\.lock|uv\.lock)$/i
const BULK_DIRS = /(^|\/)(node_modules|bower_components|\.next|\.nuxt|\.svelte-kit|\.turbo|\.parcel-cache|dist|build|out|target|coverage|__pycache__|\.venv|venv|\.gradle|obj|bin\/(?:Debug|Release))(\/|$)/i
const GENERATED = /\.(min\.(js|css)|map|bundle\.js|chunk\.js)$/i

// Why reading this file whole wastes tokens, judged by its path, or undefined.
export function wastefulPath(path) {
  const p = slash(path)
  const name = base(p)

  if (LOCKFILES.test(name)) return `${name} is a lockfile`
  if (GENERATED.test(name)) return `${name} is generated or minified`
  if (BULK_DIRS.test(p)) return `${p.match(BULK_DIRS)[2]} holds installed or built files`

  return undefined
}

// ---------- scope fence ----------

// Is path inside the fence folder? Both absolute; compared case-insensitively on Windows-style paths.
export function insideFence(path, fence) {
  const p = slash(path).replace(/\/+$/, '')
  const f = slash(fence).replace(/\/+$/, '')
  const windows = /^[a-z]:\//i.test(f)
  const a = windows ? p.toLowerCase() : p
  const b = windows ? f.toLowerCase() : f

  return a === b || a.startsWith(b + '/')
}

// Resolves a folder typed after /fence against the session root.
export function resolveFence(arg, root) {
  const a = slash(String(arg ?? '').trim().replace(/^["']|["']$/g, ''))
  const r = slash(root).replace(/\/+$/, '')

  if (a === '' || a === '.') return r
  const abs = /^([a-z]:\/|\/)/i.test(a) ? a : r + '/' + a
  const parts = []

  for (const seg of abs.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.' && seg !== '') parts.push(seg)
    else if (parts.length === 0 && seg === '') parts.push('')
  }

  return parts.join('/').replace(/^$/, '/')
}

// ---------- diff budget ----------

const lineCount = s => (s === undefined || s === '' ? 0 : String(s).split('\n').length)

// What one file-tool call changes: { file, lines }, or undefined for other tools.
export function changeOf(tool, input) {
  if (tool === 'Write') return { file: input.file_path, lines: lineCount(input.content) }
  if (tool === 'Edit') return { file: input.file_path, lines: Math.max(lineCount(input.old_string), lineCount(input.new_string)) }
  if (tool === 'MultiEdit')
    return { file: input.file_path, lines: (input.edits ?? []).reduce((n, x) => n + Math.max(lineCount(x.old_string), lineCount(x.new_string)), 0) }
  if (tool === 'NotebookEdit') return { file: input.notebook_path, lines: lineCount(input.new_source) }

  return undefined
}

// Would this change go over the budget? turn: { files: Set, lines }. Returns a reason or undefined.
export function overBudget(turn, change, budget) {
  const files = new Set(turn.files)

  files.add(slash(change.file).toLowerCase())
  const lines = turn.lines + change.lines

  if (files.size > budget.files) return `this turn would change ${files.size} files (the budget is ${budget.files})`
  if (lines > budget.lines) return `this turn would change about ${lines} lines (the budget is ${budget.lines})`

  return undefined
}
