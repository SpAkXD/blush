// The guard's built-in checks.
//
// A command is tokenized the way a shell reads it: quotes keep text together, separators
// (; && || | & newline, parentheses, braces) split it into segments, and command substitutions
// ($( ), < ( ), backticks) are checked as commands of their own. Wrappers that run another command
// (sudo, env, bash -c, sh -c, eval, cmd /c, pwsh -c, ...) are followed recursively. Each segment is
// then judged by the command it really runs, with names reduced to their basename (/bin/rm -> rm)
// and paths normalised (// /./ ~/.. -> what they point at).
//
// A blocklist can never be complete; this stops the destructive forms people and models actually type.

const MAX_DEPTH = 4

// ---------- tokenizing ----------

// Returns the text of every $( ), <( ), >( ) and backtick substitution, at any depth, outside single quotes.
function substitutions(command, mode) {
  const out = []
  let quote = ''

  for (let i = 0; i < command.length; i++) {
    const c = command[i]

    if (quote === "'") {
      if (c === "'") quote = ''
      continue
    }

    if (c === '\\' && mode === 'sh') {
      i++
      continue
    }

    if (quote === '' && c === "'") {
      quote = "'"
      continue
    }

    if (c === '"') {
      quote = quote === '"' ? '' : '"'
      continue
    }

    if (c === '`' && mode === 'sh') {
      const end = command.indexOf('`', i + 1)

      out.push(command.slice(i + 1, end < 0 ? undefined : end))
      i = end < 0 ? command.length : end
      continue
    }

    if ((c === '$' || c === '<' || c === '>') && command[i + 1] === '(') {
      let depth = 0
      let j = i + 1

      for (; j < command.length; j++) {
        if (command[j] === '(') depth++
        else if (command[j] === ')' && --depth === 0) break
      }

      out.push(command.slice(i + 2, j))
      i = j
    }
  }

  return out
}

// Splits into segments of words, honouring quotes. Each segment: { words, before, raw }.
function segments(command, mode) {
  // bash escapes with \, PowerShell with a backtick, cmd with ^; in PowerShell and cmd a \ is just a path separator
  const esc = mode === 'sh' ? '\\' : mode === 'ps' ? '`' : '^'
  const seps = mode === 'sh' ? ';|&\n()`{}' : ';|&\n(){}'
  const segs = []
  let words = []
  let word = ''
  let hasWord = false
  let raw = ''
  let before = ''
  let quote = ''

  const endWord = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }

  const endSeg = sep => {
    endWord()
    if (words.length > 0) segs.push({ words, before, raw: raw.trim() })
    words = []
    raw = ''
    before = sep
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]

    if (quote !== '') {
      if (c === quote) quote = ''
      else if (quote === '"' && c === esc && i + 1 < command.length) {
        const next = command[i + 1]

        if (mode !== 'sh' || '$`"\\\n'.includes(next)) word += command[++i]
        else word += c
      } else word += c
      raw += c
      continue
    }

    if (c === "'" || c === '"') {
      quote = c
      hasWord = true
      raw += c
      continue
    }

    // ${VAR} stays one word (its braces are not separators)
    if (c === '$' && command[i + 1] === '{') {
      const end = command.indexOf('}', i)
      const part = end < 0 ? command.slice(i) : command.slice(i, end + 1)

      word += part
      hasWord = true
      raw += part
      i = end < 0 ? command.length : end
      continue
    }

    if (c === esc && i + 1 < command.length) {
      word += command[++i]
      hasWord = true
      raw += c + command[i]
      continue
    }

    const two = command.slice(i, i + 2)

    // {} is an ordinary word (find -exec, xargs -I {}), not a command group
    if (two === '{}') {
      word += two
      hasWord = true
      raw += two
      i++
      continue
    }

    // |& pipes stdout and stderr: the same pipeline as |
    if (two === '|&') {
      endSeg('|')
      i++
      continue
    }

    // a redirect glued to a word (rm -rf ~>/dev/null, rm -rf /&>log) starts a new word: the word before
    // it is its own argument. A file-descriptor number (2>), * (PowerShell *>) or a redirect stays glued.
    if ((c === '>' || c === '<' || (c === '&' && command[i + 1] === '>')) && hasWord && !/^(?:\d+|\*)?$/.test(word) && !/[<>&]$/.test(word)) {
      endWord()
    }

    // 2>&1, >&2, *>&1 and &>file: the & belongs to the redirect
    if (c === '&' && two !== '&&' && (/[<>]$/.test(word) || command[i + 1] === '>')) {
      word += c
      hasWord = true
      raw += c
      continue
    }

    if (two === '&&' || two === '||') {
      endSeg(two)
      i++
      continue
    }

    // { and } group commands only where a command starts ({ rm x; }); in a word they are text (~/{a,b})
    // ({rm,-rf,/} at the start is brace expansion too: a group's { is followed by a space)
    if ((c === '{' || c === '}') && mode === 'sh' && (hasWord || words.length > 0 || (c === '{' && !/\s/.test(command[i + 1] ?? ' ')))) {
      word += c
      hasWord = true
      raw += c
      continue
    }

    if (seps.includes(c)) {
      endSeg(c)
      continue
    }

    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      raw += c
      continue
    }

    word += c
    hasWord = true
    raw += c
  }

  endSeg('')

  return segs
}

// ---------- names and paths ----------

const base = name => {
  const b = String(name).split(/[\\/]/).pop() ?? ''

  return b.replace(/\.exe$/i, '')
}

// Tools that delete their arguments recursively, like rm -rf
const DELETE_TOOLS = ['rimraf', 'del-cli', 'trash']

const PREFIXES = ['sudo', 'doas', 'command', 'nohup', 'time', 'exec', 'builtin', 'xargs', 'nice', 'ionice', 'stdbuf', 'then', 'do', 'else', 'elif', '!', 'if', 'while', 'until', 'run', 'call', 'start', 'timeout', 'chrt', 'taskset', 'busybox', 'unbuffer', 'flock', 'watch']

// A value some wrappers take before the command: 10, 5s, 0x3, 0-3 (flock's lock file is handled in strip).
const WRAPPER_VALUE = /^(?:0x[0-9a-f]+|\d[\d.,-]*[smhd]?)$/i

// Options that take a value, per wrapper (anything else is a flag: sudo -n, -i, -k, -s take none).
const ARG_OPTS = {
  sudo: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U', '--user', '--group', '--chdir', '--host', '--prompt', '--role', '--type', '--other-user', '--close-from', '--command-timeout'],
  doas: ['-u', '-C'],
  timeout: ['-s', '-k', '--signal', '--kill-after'],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '-n', '-p', '--class', '--classdata', '--pid'],
  stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'],
  flock: ['-w', '-E', '--timeout', '--wait', '--conflict-exit-code'],
  watch: ['-n', '-d', '--interval', '--differences'],
  xargs: ['-I', '-d', '-a', '-n', '-L', '-P', '-s', '-E', '-e', '--delimiter', '--arg-file', '--max-args', '--max-lines', '--max-procs', '--max-chars', '--eof', '--replace'],
  exec: ['-a'],
  time: ['-f', '-o', '--format', '--output'],
  chrt: ['-T', '-P', '-D', '--sched-runtime', '--sched-period', '--sched-deadline'],
  taskset: [],
}
const ENV_ARG_OPTS = new Set(['-u', '-C', '--unset', '--chdir'])

// Drops wrappers and shell keywords in front of the real command.
function strip(words) {
  const w = words.slice()

  while (w.length > 0) {
    const first = base(w[0]).toLowerCase()

    if (PREFIXES.includes(first)) {
      w.shift()
      while (w.length > 0 && w[0].startsWith('-') && w[0] !== '--') {
        const opt = w.shift()

        const takes = ARG_OPTS[first] ?? []

        // options that take a value: sudo -u user, timeout -s KILL, nice -n 10, xargs -I {}
        if (takes.includes(opt) && !opt.includes('=')) w.shift()
        // a cluster like -iu takes a value when its last letter does
        else if (/^-[a-zA-Z]{2,}$/.test(opt) && takes.includes('-' + opt.slice(-1))) w.shift()
        // a number straight after a flag: nice -10, ionice -c3 style leftovers
        else if (first !== 'sudo' && first !== 'doas' && w.length > 0 && WRAPPER_VALUE.test(w[0])) w.shift()
      }
      if (w.length > 0 && WRAPPER_VALUE.test(w[0])) w.shift()
      if (w[0] === '--') w.shift()

      // flock LOCKFILE cmd, flock LOCKFILE -c "cmd"
      if (first === 'flock' && w.length > 1) {
        w.shift()
        if (w[0] === '-c' || w[0] === '--command') w.splice(0, 1, 'sh', '-c')
      }
    } else if (
      first === 'npx' ||
      first === 'bunx' ||
      first === 'pnpx' ||
      // yarn run rimraf ~ runs the local tool (a package.json script of that name is the same risk)
      (['yarn', 'pnpm', 'npm'].includes(first) && w[1] === 'run' && DELETE_TOOLS.includes(base(w[2] ?? '').toLowerCase())) ||
      ((first === 'pnpm' || first === 'yarn' || first === 'bun') && ['dlx', 'x', 'exec'].includes(w[1] ?? '')) ||
      (first === 'npm' && ['exec', 'x'].includes(w[1] ?? '')) ||
      // yarn rimraf ~ / pnpm rimraf ~: the package manager runs a local tool of that name
      ((first === 'yarn' || first === 'pnpm') && DELETE_TOOLS.includes(base(w[1] ?? '').toLowerCase()))
    ) {
      w.splice(0, first === 'npx' || first === 'bunx' || first === 'pnpx' || DELETE_TOOLS.includes(base(w[1] ?? '').toLowerCase()) ? 1 : 2)

      while (w.length > 0 && w[0].startsWith('-')) {
        const opt = w.shift()

        if (opt === '--') break
        if (opt === '-p' || opt === '--package') w.shift()
      }

      // npx rimraf@5 dist: the version is not part of the name
      if (w.length > 0) w[0] = w[0].replace(/(?!^)@[^/]*$/, '')
    } else if (first === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) {
      w.shift()

      while (w.length > 0 && w[0].startsWith('-')) {
        const opt = w.shift()

        if (opt === '--') break
        if (ENV_ARG_OPTS.has(opt)) w.shift()
        // env -S "cmd args" splits the string into words
        else if ((opt === '-S' || opt === '--split-string') && w.length > 0) w.splice(0, 1, ...w[0].split(/\s+/).filter(Boolean))
      }
    } else {
      break
    }
  }

  return w
}

// Where git's subcommand is, after git's own options and their values (-C dir, -c key=value…).
function gitAt(args) {
  let i = 0

  while (i < args.length && args[i].startsWith('-')) i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'].includes(args[i]) ? 2 : 1

  return i
}

const SYSTEM_DIRS = new Set(['bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib32', 'lib64', 'opt', 'proc', 'root', 'sbin', 'srv', 'sys', 'usr', 'var', 'users', 'applications', 'system', 'library', 'mnt', 'media'])

// Resolves // /./ /../ and a home anchor; returns the absolute-ish path the target points at.
function normaliseUnix(t) {
  // ${HOME:?}, ${HOME:-/x}, ${HOME%/}: the variable is what the path starts from
  t = t.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?[-=?+][^}]*|%{1,2}[^}]*|#{1,2}[^}]*)\}/g, '${$1}')
  let anchor = ''
  let rest = t

  // Windows paths as Git Bash and WSL see them: C:/x and C:\x -> /c/x, /mnt/c/x -> /c/x
  const drive = t.match(/^([a-zA-Z]):(?:[\\/](.*))?$/)

  if (drive !== null) t = '/' + drive[1].toLowerCase() + '/' + (drive[2] ?? '').replace(/\\/g, '/')
  else if (/^\/mnt\/[a-zA-Z](?:\/|$)/.test(t)) t = t.slice(4)
  else if (/^(?:~|\$|%)/.test(t)) t = t.replace(/\\/g, '/')
  // the app-data variables point into the home: judge them as the folders they are
  t = t
    .replace(/^(?:\$\{?(?:env:)?LOCALAPPDATA\}?|%LOCALAPPDATA%)(?=\/|$)/i, '~/AppData/Local')
    .replace(/^(?:\$\{?(?:env:)?APPDATA\}?|%APPDATA%)(?=\/|$)/i, '~/AppData/Roaming')
  rest = t

  for (const h of ['~', '$HOME', '${HOME}', '$USERPROFILE', '${USERPROFILE}', '$env:USERPROFILE', '${env:USERPROFILE}', '%USERPROFILE%', '%HOMEDRIVE%%HOMEPATH%']) {
    if (t === h || t.startsWith(h + '/')) {
      anchor = 'HOME'
      rest = t.slice(h.length)
    }
  }

  if (anchor === '' && !t.startsWith('/')) return undefined

  const parts = []
  let wild = false

  for (const p of rest.split('/')) {
    if (p === '' || p === '.') continue
    if (p === '..') {
      if (parts.length > 0) parts.pop()
      else if (anchor === 'HOME') anchor = 'HOMEPARENT'

      continue
    }
    if (p === '*' || p === '.*') {
      wild = true
      continue
    }

    parts.push(p)
    wild = false
  }

  return { anchor, parts, wild }
}

// Folders in a home whose loss is a disaster on their own.
const HOME_KEEP = new Set(['.claude', '.ssh', '.config', '.gnupg', '.local', 'documents', 'desktop', 'downloads', 'pictures', 'onedrive', 'appdata'])
// Inside AppData, these hold every program's data (Claude's included): deleting one whole is a disaster too
const APPDATA_KEEP = new Set(['local', 'roaming', 'locallow'])
const WIN_SYSTEM = new Set(['windows', 'users', 'program files', 'program files (x86)', 'programdata'])

// /home/<me>, /Users/<me>, C:\Users\<me>, and their precious folders
const isHomeDir = parts =>
  (parts.length === 2 ||
    (parts.length === 3 && names(parts[2], HOME_KEEP)) ||
    (parts.length === 4 && names(parts[2], new Set(['appdata'])) && names(parts[3], APPDATA_KEEP))) &&
  names(parts[0], new Set(['home', 'users']))

// Does a name (possibly a glob like D* or [e]tc) name one of these folders?
function names(part, set) {
  const p = part.toLowerCase()

  if (!/[*?[]/.test(p)) return set.has(p)
  const body = p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  let rx

  // a [...] that isn't a valid class (text like lines[i-1:i+18] in a script) is plain text, not a wildcard:
  // never let it throw, or the guard would block an ordinary command
  try {
    rx = new RegExp('^' + body + '$')
  } catch {
    rx = new RegExp('^' + body.replace(/[[\]]/g, '\\$&') + '$')
  }

  for (const n of set) if (rx.test(n)) return true

  return false
}

// A relative path with . and .. resolved, keeping the .. that climb above where it starts:
// build/.. -> '.', a/b/../../.. -> '..', ../dist stays.
function normRel(t) {
  const out = []

  for (const x of t.split('/')) {
    if (x === '' || x === '.') continue
    if (x === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else out.push(x)
  }

  return out.join('/') || '.'
}

const isUnixRoot = t => {
  // a relative target that only climbs (.., ../.., or a folder and back out of it) points at a folder we can't see: block
  if (!isAbsolute(t)) {
    const r = normRel(t.replace(/\\/g, '/'))

    if (/(?:^|\/)\.\.(?:\/|$)/.test(t.replace(/\\/g, '/')) && /^(?:\.\.\/)*(?:\.\.|\.)(?:\/\*)?$/.test(r)) return true
    t = r === '.' ? t : r
  }

  t = t.replace(/^(?:\.\/)+/, '')
  if (t === '*' || t === '.*' || /^(?:\.\.\/?)+\*?$/.test(t)) return true
  const n = normaliseUnix(t)

  if (n === undefined) return false
  if (n.anchor === 'HOMEPARENT') return true
  if (n.anchor === 'HOME') {
    return (
      n.parts.length === 0 ||
      (n.parts.length === 1 && names(n.parts[0], HOME_KEEP)) ||
      (n.parts.length === 2 && names(n.parts[0], new Set(['appdata'])) && names(n.parts[1], APPDATA_KEEP))
    )
  }
  if (n.parts.length === 0) return true

  // Git Bash and WSL mount whole drives at /c and /mnt/c
  if (n.parts.length === 1 && /^[a-zA-Z]$/.test(n.parts[0])) return true
  if (n.parts.length === 2 && n.parts[0] === 'mnt' && /^[a-zA-Z]$/.test(n.parts[1])) return true

  if (/^[a-zA-Z]$/.test(n.parts[0])) {
    const inDrive = n.parts.slice(1)

    if (inDrive.length === 1 && names(inDrive[0], WIN_SYSTEM)) return true
    if (inDrive.length === 2 && inDrive[0].toLowerCase() === 'windows' && names(inDrive[1], new Set(['system32', 'syswow64', 'winsxs']))) return true
    if (isHomeDir(inDrive)) return true
  }

  if (isHomeDir(n.parts) || (n.parts.length === 1 && n.parts[0] === 'root')) return true

  return n.parts.length === 1 && names(n.parts[0], SYSTEM_DIRS)
}

// C:\  C:  C:\*  C:/  \  $env:USERPROFILE  $HOME  ~  (optional trailing \ or \*)
const isWinRoot = t0 => {
  const t = String(t0).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?[-=?+][^}]*|%{1,2}[^}]*|#{1,2}[^}]*)\}/g, '${$1}')

  return isWinRootPlain(t)
}

const isWinRootPlain = t =>
  /^[a-zA-Z]:[\\/]*\*?$/.test(t) ||
  /^[\\/]+\*?$/.test(t) ||
  /^(?:%(?:USERPROFILE|HOMEPATH|SystemRoot|SystemDrive|windir|ProgramFiles|ProgramData)%|%HOMEDRIVE%%HOMEPATH%)(?:[\\/]+\*?)?$/i.test(t) ||
  /^(?:\$\{?env:(?:USERPROFILE|HOMEPATH|HOMEDRIVE|SystemRoot|SystemDrive|windir|ProgramFiles|ProgramData)\}?|\$HOME|\$\{HOME\}|\$\{?USERPROFILE\}?|~)(?:[\\/]+\.?\*?)?$/i.test(t) ||
  /^[a-zA-Z]:[\\/](?:Windows|Users|Program Files(?: \(x86\))?)[\\/]*\*?$/i.test(t) ||
  /^(?:\$\{?env:USERPROFILE\}?|\$HOME|\$\{?USERPROFILE\}?|~)[\\/](?:Documents|Desktop|Downloads|Pictures|OneDrive|\.ssh|\.claude|\.config)[\\/]*\*?$/i.test(t) ||
  isUnixRoot(t)

const isRoot = t => isUnixRoot(t) || isWinRoot(t)

// ---------- the checks ----------

// A target as a path: joined to the folder the command cd'd into, when that is known.
const atCwd = cwd => t => (cwd !== undefined && t !== '' && !t.startsWith('-') && !isAbsolute(cleanWord(t)) ? cwd + '/' + cleanWord(t) : t)

function checkRm(args, at = t => t) {
  let recursive = false
  let endOfFlags = false
  const targets = []

  for (const t of args) {
    if (!endOfFlags && t === '--') endOfFlags = true
    else if (!endOfFlags && t.startsWith('--')) {
      if (t.length >= 3 && '--recursive'.startsWith(t)) recursive = true
    } else if (!endOfFlags && t.startsWith('-') && t.length > 1) {
      if (/[rR]/.test(t)) recursive = true
    } else targets.push(at(t))
  }

  return recursive && targets.some(isRoot) ? 'rmRoot' : undefined
}

function checkGit(args) {
  const i = gitAt(args)

  // git takes any unique prefix of a long option: --har, --forc, --mirr
  const long = (full, min) => args.slice(i + 1).some(a => a.split('=')[0].length >= min && full.startsWith(a.split('=')[0]))

  const sub = args[i]
  const rest = args.slice(i + 1)
  const shorts = rest.filter(a => /^-[a-zA-Z]+$/.test(a)).join('')

  if (sub === 'push') {
    const force =
      long('--force', 4) ||
      long('--mirror', 4) ||
      shorts.includes('f') ||
      rest.some(a => a.startsWith('+') && a.length > 1)

    return force ? 'forcePush' : undefined
  }

  if (sub === 'reset' && long('--hard', 4)) return 'resetHard'

  if (sub === 'clean') {
    if (shorts.includes('n') || rest.includes('--dry-run')) return undefined

    return (shorts.includes('f') || long('--force', 4)) && shorts.includes('d') ? 'gitClean' : undefined
  }

  return undefined
}

// find tests that pick files (by name, age, size…): a find using one is a targeted cleanup
const FIND_FILTERS = ['-name', '-iname', '-path', '-ipath', '-wholename', '-regex', '-iregex', '-newer', '-mtime', '-mmin', '-atime', '-size', '-empty', '-user']

function checkFind(args, at = t => t) {
  const deletes = args.includes('-delete') || ((args.includes('-exec') || args.includes('-execdir')) && args.some(x => base(x) === 'rm'))

  if (!deletes) return undefined
  // a filter that picks files (by name, age, size…) makes it a targeted cleanup; -name '*' picks everything
  const picks = args.some((a, k) => FIND_FILTERS.includes(a) && !['!', '-not'].includes(args[k - 1] ?? '') && !/^(?:\*|\.\*|\.\*\*?|\*\*)$/.test(args[k + 1] ?? '*'))

  if (picks) return undefined
  let i = 0

  while (i < args.length && /^-(?:[HLP]|O\d*|D)$/.test(args[i])) i += args[i] === '-D' ? 2 : 1
  const paths = []

  while (i < args.length && !args[i].startsWith('-') && args[i] !== '(' && args[i] !== '!') paths.push(at(args[i++]))

  return paths.some(isRoot) ? 'rmRoot' : undefined
}

function checkDisk(cmd, args, raw) {
  if (/^mkfs(\.|$)/.test(cmd) || cmd === 'wipefs' || cmd === 'shred' && args.some(a => a.startsWith('/dev/'))) return 'diskWrite'
  if (cmd === 'dd' && args.some(a => /^of=\/dev\/(sd|hd|nvme|disk|mmcblk|vd|xvd)/.test(a))) return 'diskWrite'
  if (/>\s*\/dev\/(sd|hd|nvme|disk|mmcblk|vd|xvd)/.test(raw)) return 'diskWrite'

  return undefined
}

function checkPerm(cmd, args, at = t => t) {
  if (!['chmod', 'chown', 'chgrp'].includes(cmd)) return undefined
  const recursive = args.some(a => a === '-R' || a === '--recursive' || /^-[a-zA-Z]*R/.test(a))

  // folders inside a home (chmod -R 700 ~/.ssh) are fine; the home itself and system roots are not
  const inHome = t => {
    const n = normaliseUnix(t)

    if (n === undefined) return false
    if (n.anchor === 'HOME') return n.parts.length > 0
    // /home/me/x, /Users/me/x, /c/Users/me/x (C:/Users/me/x)
    const parts = /^[a-zA-Z]$/.test(n.parts[0] ?? '') ? n.parts.slice(1) : n.parts

    return parts.length >= 3 && ['home', 'users'].includes(parts[0].toLowerCase())
  }

  return recursive && args.filter(a => !a.startsWith('-')).map(at).some(t => isRoot(t) && !inHome(t)) ? 'permRoot' : undefined
}

// robocopy src dest /MIR (or /PURGE) and rsync --delete src dest: the destination loses whatever the source lacks
function checkMirror(cmd, args, at = t => t) {
  if (cmd === 'robocopy' && args.some(a => /^\/(?:mir|purge)$/i.test(a))) {
    const dest = args.filter(a => !a.startsWith('/'))[1]

    return dest !== undefined && isRoot(at(dest)) ? 'driveDelete' : undefined
  }

  if (cmd === 'rsync' && args.some(a => /^--delete/.test(a))) {
    const plain = args.filter(a => !a.startsWith('-'))
    const dest = plain[plain.length - 1]

    return plain.length >= 2 && isRoot(at(dest.replace(/^[^@/:]+@[^:]+:/, ''))) ? 'rmRoot' : undefined
  }

  return undefined
}

function checkCmdExe(cmd, args, at = t => t) {
  const lower = args.map(a => a.toLowerCase())
  // cmd switches like /s /q (or glued: /s/q) are not paths
  const isSwitch = a => /^(?:\/\/?[a-zA-Z?]{1,2})+$/.test(a)
  const paths = args.filter(a => !isSwitch(a)).map(at)
  const recurse = args.some(a => isSwitch(a) && /\/s(?:\/|$)/i.test(a.replace(/\/\//g, '/')))

  if ((cmd === 'rd' || cmd === 'rmdir') && recurse && paths.some(isWinRoot)) return 'driveDelete'
  if ((cmd === 'del' || cmd === 'erase') && recurse && paths.some(isWinRoot)) return 'driveDelete'
  if (cmd === 'format' && args.some(a => /^[a-zA-Z]:$/.test(a))) return 'format'

  return undefined
}

const RECURSE = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$?true)?$/i
const PS_REMOVE = ['remove-item', 'ri', 'rm', 'del', 'rd', 'erase', 'rmdir']
const PS_LIST = ['get-childitem', 'gci', 'ls', 'dir']

function checkPowerShell(cmd, args, seg, feeders, at = t => t) {
  if (['format-volume', 'clear-disk', 'initialize-disk'].includes(cmd)) return 'format'
  if (!PS_REMOVE.includes(cmd)) return undefined

  const recurse = args.some(p => RECURSE.test(p))
  // -Path:C:\x and -LiteralPath:x carry a path; $_ and $PSItem are the piped item, judged through the pipeline below
  const paths = args
    .flatMap(p => {
      const bound = p.match(/^-(?:path|literalpath|lp|pspath)?:(.+)$/i)

      return bound ? [bound[1]] : p.startsWith('-') ? [] : [p]
    })
    .filter(p => !/^\$(?:_|PSItem)\b/i.test(p))
    .map(at)

  if (recurse && paths.some(isWinRoot)) return 'driveDelete'

  // "Get-ChildItem C:\ [-Recurse] | Remove-Item [-Recurse]": the targets come down the pipeline
  // (also from inside a script block: gci ~ | % { ri $_.FullName })
  if (paths.length === 0 && feeders.length > 0) {
    for (const f of feeders) {
      const p = strip(f)
      // a listing that picks files by name hands over only those (as find -name does)
      const picks = p.some((a, k) => /^-(?:filter|include|fi|inc)$/i.test(a) && !/^(?:\*|\*\.\*)$/.test(p[k + 1] ?? '*'))

      if (picks) continue
      const listsRoot = PS_LIST.includes(base(p[0] ?? '').toLowerCase()) && p.slice(1).filter(a => !a.startsWith('-')).map(at).some(isWinRoot)

      if (listsRoot && (recurse || p.some(a => RECURSE.test(a)))) return 'driveDelete'
    }
  }

  return undefined
}

// The guard's own settings, store and code: Claude must not switch its seatbelt off.
// Judged per command segment, on paths: a segment whose arguments point into the user's Claude
// folder at the mod folders, plugins or settings (globs included), or that runs after a cd into
// that folder, may only read. Text that merely mentions those names (a commit message) is fine.
const HOME_ANCHOR = /^(?:~|\$HOME|\$\{HOME\}|\$\{?env:USERPROFILE\}?|\$\{?USERPROFILE\}?|%USERPROFILE%|(?:\/mnt)?\/[a-z]\/users\/[^/]+|[a-z]:\/users\/[^/]+|\/(?:home|users)\/[^/]+|\/root)$/i
const CFG_ANCHOR = /^(?:\$\{?CLAUDE_CONFIG_DIR\}?|\$\{?env:CLAUDE_CONFIG_DIR\}?|%CLAUDE_CONFIG_DIR%)$/i
const IN_CLAUDE = new Set(['my-mods', 'plugins', 'settings.json', 'settings.local.json'])
const DISABLE_CMD = /\bplugins?\s+(?:disable|uninstall|remove|rm)\b.*guard|\bmarketplace\s+(?:remove|rm)\b.*(?:pinkmods|blush)/i
const READ_ONLY = new Set(['cat', 'type', 'ls', 'dir', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'stat', 'wc', 'jq', 'file', 'du', 'tree', 'cd', 'pushd', 'popd', 'realpath', 'readlink', 'echo', 'printf', 'test', '[', 'diff', 'md5sum', 'sha256sum', 'get-content', 'gc', 'get-childitem', 'gci', 'get-item', 'gi', 'test-path', 'select-string', 'sls', 'set-location', 'write-output', 'write-host', 'convertfrom-json', 'get-filehash'])
const CD = ['cd', 'pushd', 'popd', 'chdir', 'set-location', 'sl', 'push-location', 'pop-location']

// Where a word points relative to the user's Claude folder: 'protected' (mod folders, plugins,
// settings, or the folder itself), 'inside' (elsewhere in it), or undefined (not in it).
const isAbsolute = t => /^(?:[~/$%]|[a-zA-Z]:)/.test(t)
const cleanWord = word => String(word).replace(/^[0-9]*[<>]+&?/, '').replace(/["'`]/g, '').replace(/\\/g, '/')

// A word as a path, joined to the current folder when it is relative and the folder is known.
const inCwd = (word, cwd) => {
  const t = cleanWord(word)

  return cwd !== undefined && t !== '' && !isAbsolute(t) ? cwd + '/' + t : t
}

function claudeSpot(word, cwd) {
  const text = inCwd(word, cwd)
  const raw = text.split('/')
  const parts = []

  for (const x of raw) {
    if (x === '.' || (x === '' && parts.length > 0)) continue
    if (x === '..' && parts.length > 1) parts.pop()
    else parts.push(x)
  }

  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join('/')
    let rest

    if (CFG_ANCHOR.test(parts[i])) rest = parts.slice(i + 1)
    else if (i > 0 && names(parts[i], new Set(['.claude'])) && HOME_ANCHOR.test(prefix)) rest = parts.slice(i + 1)
    else continue

    const next = rest.find(x => x !== '' && x !== '.')

    if (next === undefined) return 'protected'

    return names(next, IN_CLAUDE) ? 'protected' : 'inside'
  }

  return undefined
}

// The folder after a cd: [new folder, folder before] ('cd -' goes back, popd to unknown).
// undefined means unknown. cmd's switches (cd /d C:\x) are not folders.
function followCd(cmd, args, cwd, prev, mode) {
  const to = args.find(a => (!a.startsWith('-') || a === '-') && !(mode === 'cmd' && /^\/[a-z]$/i.test(a)))

  if (to === undefined) return ['~', cwd]
  if (to === '-') return [prev, cwd]

  return [inCwd(to, cwd).replace(/\/+$/, '') || '/', cwd]
}

// Walks a command's segments the way the shell runs them: follows cd (so each step knows its folder)
// and pipelines (so each step knows every step that feeds it). visit(seg, i, ctx) returns a value to
// stop with, or undefined to go on. ctx: { cwd, feeders: words of the earlier steps of this pipeline }.
function walk(segs, startCwd, mode, visit) {
  let cwd = startCwd
  let prev
  let feeders = []
  const stack = []

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    const w = strip(seg.words)
    const c = base(w[0] ?? '').toLowerCase()

    const inBlock = mode === 'ps' && (seg.before === '{' || seg.before === '}')

    if (seg.before !== '|' && !inBlock) feeders = []

    if (c === 'popd' || c === 'pop-location') {
      if (stack.length > 0) [cwd, prev] = [stack.pop(), cwd]
      feeders = []
      continue
    }

    if (CD.includes(c)) {
      if (c === 'pushd' || c === 'push-location') stack.push(cwd)
      ;[cwd, prev] = followCd(c, w.slice(1), cwd, prev, mode)
      feeders = []
      continue
    }

    const out = visit(seg, i, { cwd, feeders })

    if (out !== undefined) return out
    feeders = [...feeders, seg.words]
  }

  return undefined
}

// -EncodedCommand and the abbreviations PowerShell accepts (-e, -en, -enc, -ec…)
const isEncArg = a => {
  const x = String(a).toLowerCase().replace(/^--/, '-')

  return x === '-ec' || (x.length >= 2 && '-encodedcommand'.startsWith(x))
}

// PowerShell's own switches that take a value; anything else starting with - is a flag
const PS_VALUE_SWITCHES = ['-executionpolicy', '-ep', '-ex', '-windowstyle', '-w', '-version', '-v', '-configurationname', '-config', '-inputformat', '-inputf', '-if', '-outputformat', '-o', '-of', '-psconsolefile', '-workingdirectory', '-wd', '-custompipename', '-settingsfile']

// The command a powershell/pwsh call runs: after -Command (or its abbreviations), or, with no -Command,
// the first plain argument and everything after it (powershell "Remove-Item …"). A .ps1 file is out of scope.
function psCommand(args) {
  let k = 0

  while (k < args.length && args[k].startsWith('-')) {
    const x = args[k].toLowerCase().replace(/^--/, '-')

    if (x.length >= 2 && '-command'.startsWith(x)) return args.slice(k + 1).join(' ')
    if (x === '-file' || x === '-f') return undefined
    k += PS_VALUE_SWITCHES.includes(x) ? 2 : 1
  }

  if (k >= args.length || /\.ps1$/i.test(args[k])) return undefined

  return args.slice(k).join(' ')
}

// The dialect a runner reads its script in: pwsh -c, iex -> PowerShell; cmd /c -> cmd; bash -c, eval, ssh -> sh.
// undefined keeps the outer dialect (eval in PowerShell is still PowerShell).
function runnerMode(cmd) {
  if (['pwsh', 'powershell', 'iex', 'invoke-expression'].includes(cmd)) return 'ps'
  if (cmd === 'cmd') return 'cmd'
  if (SHELLS.includes(cmd) || cmd === 'ssh' || cmd === 'su') return 'sh'

  return undefined
}

// Commands that run their quoted argument as a script.
const SCRIPT_RUNNERS = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'busybox', 'eval', 'ssh', 'su', 'pwsh', 'powershell', 'cmd', 'iex', 'invoke-expression']
const PROJECT_SETTINGS = /(?:^|[\\/])\.claude[\\/]+settings(?:\.local)?\.json$/i

// A redirect that writes a file: > >> 1> &> but not 2>&1, >&2 or to /dev/null, $null, NUL.
const writesFile = raw =>
  /\d*>/.test(String(raw)
    .replace(/\d*>&\d/g, '')
    .replace(/[0-9&]*>>?\s*(?:\/dev\/null|\$null|NUL)\b/gi, ''))

// Files a sed script writes: the w/W command (also after an address: 1w, $w, /x/w) and the w flag of
// s/// after any other flags (s/a/b/w f, s/a/b/gw f, s/a/b/Ipw f). Scripts are the plain arguments and
// the values of -e/--expression (separate or attached).
function sedWrites(args) {
  const scripts = args.flatMap(a =>
    a.startsWith('--expression=') ? [a.slice(13)] : /^-e./.test(a) ? [a.slice(2)] : a.startsWith('-') ? [] : [a],
  )
  const out = []

  for (const a of scripts) {
    // the w command itself (w f, 1w f, $w f, /x/w f, {p;w f})
    // GNU sed also takes the file straight after w (w/path, w~/x, w$HOME/x, w./x)
    for (const m of a.matchAll(/(?:^|[;}\s\d$/])[wW](?:\s+|(?=[/~$.]))([^;\n]+)/g)) out.push(m[1].trim())

    // s/// with any delimiter (s|a|b|gw f, s,a,b,w f, s#a#b#w f): walk to its third delimiter, then its flags
    for (let i = 0; i < a.length; i++) {
      // an s inside a word (ls, rs) isn't the command; after an address (1s, $s, /x/s) it is
      if (a[i] !== 's' || (i > 0 && /[A-Za-z_]/.test(a[i - 1]))) continue
      const d = a[i + 1]

      if (d === undefined || /[A-Za-z0-9\s\\]/.test(d)) continue
      let k = i + 2
      let seen = 0

      while (k < a.length && seen < 2) {
        if (a[k] === '\\') k++
        else if (a[k] === d) seen++
        k++
      }

      if (seen < 2) continue
      // after the third delimiter a w flag is unambiguous: the file may follow with or without a space
      const flags = a.slice(k).match(/^[gpiImMe\d]*[wW]\s*(\S[^;\n]*)/)

      if (flags) out.push(flags[1].trim())
    }
  }

  return out
}

// Files a segment's redirects write to: >x, >> x, 1>x, &>x (not 2>&1 or >&2).
function redirectTargets(words) {
  const out = []

  for (let k = 0; k < words.length; k++) {
    const m = words[k].match(/^[0-9&*]*>>?(.*)$/)

    if (m === null) continue
    if (m[1] === '') out.push(words[k + 1] ?? '')
    else if (!m[1].startsWith('&')) out.push(m[1])
  }

  return out
}

const settingsPath = (word, cwd) => PROJECT_SETTINGS.test(inCwd(word, cwd))

// Commands that take what the step before them lists, and delete or move it.
const PIPE_REMOVERS = ['rm', 'remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir', 'mv', 'move-item', 'mi', 'clear-content']



// A PowerShell parameter given by any prefix of its name (at least min letters), alone or as -Name:value.
const paramPrefix = (arg, full, min) => {
  const name = String(arg).toLowerCase().split(':')[0]

  return name.length >= min && full.startsWith(name)
}

// A command's arguments without its redirects (2>/dev/null, > out, &>log, 2>&1, *>$null).
function stripRedirects(args) {
  const out = []

  for (let k = 0; k < args.length; k++) {
    const a = args[k]

    if (/^[0-9&*]*[<>]/.test(a)) {
      // an operator standing alone (>, 2>, &>, >>) takes the next word as its target
      if (/^[0-9&*]*[<>]+&?$/.test(a)) k++
      continue
    }

    out.push(a)
  }

  return out
}

const COPIERS = ['cp', 'copy', 'copy-item', 'cpi', 'rsync', 'scp', 'xcopy', 'robocopy']

// Does a copy put a .claude folder, or a whole folder's contents, straight into a home folder (where it would
// replace ~/.claude)? Judged without working out which word is the destination: if any word is a home folder
// itself and any other word is a .claude folder or a folder's contents, it counts. robocopy and xcopy always
// copy a folder's contents, and cp -T fills its target, so for those a home folder as the target is enough.
function copiesIntoHome(c, args, cwd) {
  if (!COPIERS.includes(c)) return false
  // the words that can be paths: no redirects, no options, no Windows /switches; braces expanded
  // a value glued to an option counts too: --target-directory=$HOME, -t$HOME, -rt$HOME, -Destination:$HOME
  const glued = a => {
    const m = a.match(/^--?[A-Za-z-]+[=:](.+)$/) ?? a.match(/^-[a-zA-Z]+([~/$.\\%].*|[a-zA-Z]:[\\/].*)$/)

    return m ? [m[1]] : []
  }
  const words = stripRedirects(args)
    .flatMap(a => (a.startsWith('-') ? glued(a) : [a]))
    .flatMap(braces)
    // /E, /MIR, //Y are switches only for the Windows tools; for cp and rsync /root is a folder
    .filter(a => !(['xcopy', 'robocopy', 'copy'].includes(c) && /^\/{1,2}[A-Za-z][A-Za-z:-]*$/.test(a)))
  const home = words.findIndex(w => isHomeItself(w, cwd))

  if (home < 0) return false
  if (((c === 'robocopy' || c === 'xcopy') && home > 0) || (c === 'cp' && args.some(a => /^-[a-zA-Z]*T/.test(a) || a === '--no-target-directory')))
    return true

  return words.some((w, i) => {
    if (i === home) return false
    // host:.claude names the remote folder .claude
    const t = w.replace(/^[^/\\:]+:(?![\\/])/, '')
    const last = t.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''

    return names(last, new Set(['.claude', '*', '.'])) || /[\\/](?:\*|\.)$/.test(t) || (c === 'rsync' && /[\\/]$/.test(t))
  })
}

// tar -x / unzip unpacking into a home folder could put a .claude folder (settings included) there:
// the folder they unpack into, or undefined for anything else.
function unpackDir(cmd, args, cwd) {
  if (cmd === 'tar') {
    const first = args[0] ?? ''
    const cluster = /^-?[a-zA-Z]+$/.test(first) && !first.startsWith('--') ? first.replace(/^-/, '') : ''
    const extract = /x/.test(cluster) || args.some(a => /^-[a-zA-Z]*x|^--(?:extract|get)$/.test(a))

    if (!extract) return undefined
    const attached = args.find(a => /^-C./.test(a))

    if (attached !== undefined) return attached.slice(2)
    const k = args.findIndex(a => a === '-C' || a.startsWith('--directory') || (a.length >= 5 && a.startsWith('--di') && '--directory'.startsWith(a.split('=')[0])))

    if (k >= 0) return args[k].includes('=') ? args[k].slice(args[k].indexOf('=') + 1) : args[k + 1]

    return cwd
  }

  if (cmd === 'unzip') {
    // -d DIR, -od DIR (a cluster ending in d), or -dDIR glued
    for (let k = 0; k < args.length; k++) {
      if (/^-[a-zA-Z]*d$/.test(args[k])) return args[k + 1]
      const glued = args[k].match(/^-[a-zA-Z]*d(.+)$/)

      if (glued) return glued[1]
    }

    return cwd
  }

  if (cmd === 'expand-archive') {
    const plain = []

    for (let k = 0; k < args.length; k++) {
      const a = args[k]

      if (paramPrefix(a, '-destinationpath', 2)) return a.includes(':') ? a.slice(a.indexOf(':') + 1) : args[k + 1]
      if (/^-(?:path|literalpath|lp|p)(?::|$)/i.test(a)) {
        if (!a.includes(':')) k++
        continue
      }
      if (a.startsWith('-')) continue
      plain.push(a)
    }

    // Expand-Archive b.zip DEST: the second unnamed argument (or the first when -Path named the archive)
    const named = args.some(a => /^-(?:path|literalpath|lp|p)(?::|$)/i.test(a))

    return (named ? plain[0] : plain[1]) ?? cwd
  }

  // 7z x a.7z -oDIR
  if ((cmd === '7z' || cmd === '7za') && ['x', 'e'].includes(args[0] ?? '')) {
    const o = args.find(a => a.startsWith('-o'))

    return o !== undefined ? o.slice(2) : cwd
  }

  return undefined
}

// A home folder itself: ~, $HOME, /home/me, C:/Users/me (not a folder inside it).
const isHomeItself = (word, cwd) => {
  if (word === undefined) return false
  const n = normaliseUnix(inCwd(word, cwd))

  if (n === undefined) return false
  if (n.anchor === 'HOME') return n.parts.length === 0
  const parts = /^[a-zA-Z]$/.test(n.parts[0] ?? '') ? n.parts.slice(1) : n.parts

  // /root is root's home folder
  if (parts.length === 1 && parts[0] === 'root' && n.parts.length === 1) return true

  return parts.length === 2 && ['home', 'users'].includes(parts[0].toLowerCase())
}

// git commands that don't change the working files
const GIT_READERS = ['diff', 'log', 'show', 'status', 'add', 'blame', 'grep', 'ls-files', 'cat-file', 'shortlog']
const runsClaude = words => words.some(x => /^claude(?:\.exe|\.cmd)?$/i.test(base(x)) || /claude-code/i.test(x))

// Words that may be paths: a word itself, and for unquoted-looking words (no spaces) its parts split
// at , (.NET argument lists) and = (--target-directory=path, NAME=path).
const pathWords = words =>
  words
    .flatMap(braces)
    .flatMap(x => (/\s/.test(x) ? [x] : [x, ...x.split(/[,=]/).filter(Boolean)]))
    // a path glued to a short option: -t~/.claude/plugins, -C$HOME, -o/home/me
    .flatMap(x => {
      const m = x.match(/^-[a-zA-Z]+([~/$.\\%].*|[a-zA-Z]:[\\/].*)$/)

      return m ? [x, m[1]] : [x]
    })

// The git subcommand, skipping git's own options and their values (git -C dir log).
const gitSub = args => args[gitAt(args)] ?? ''

export function touchesGuard(command, powershell = false, depth = 0, startCwd = undefined, dialect = undefined) {
  if (depth > 3) return false
  const mode = dialect ?? (powershell ? 'ps' : 'sh')
  const segs = segments(String(command), mode)

  const hit = walk(segs, startCwd, mode, (seg, i, { cwd, feeders }) => {
    const w = strip(seg.words)
    const c = base(w[0] ?? '').toLowerCase()
    const args = w.slice(1)

    // claude plugin disable … guard, claude plugin marketplace remove pinkmods or blush (quotes and backslashes ignored)
    if (runsClaude(w) && DISABLE_CMD.test(seg.words.join(' ').replace(/["'`\\]/g, ''))) return true

    // a script handed to a shell, eval, ssh or iex (directly or piped from echo): check it as a command, in this folder
    const next = segs[i + 1]
    const pipedToShell = LITERAL_PRODUCERS.includes(c) && next?.before === '|' && SCRIPT_RUNNERS.includes(base(strip(next.words)[0] ?? '').toLowerCase())

    const innerMode = pipedToShell ? runnerMode(base(strip(next.words)[0] ?? '').toLowerCase()) ?? mode : runnerMode(c) ?? mode
    const nested = x => touchesGuard(x, innerMode === 'ps', depth + 1, cwd, innerMode)

    if ((SCRIPT_RUNNERS.includes(c) || pipedToShell) && seg.words.some(x => /\s/.test(x) && nested(x))) return true

    // powershell -EncodedCommand: decode and read it as PowerShell
    if (c === 'pwsh' || c === 'powershell') {
      const at = args.findIndex(isEncArg)
      const decoded = at >= 0 ? decodeUtf16Base64(args[at + 1] ?? '') : undefined

      if (decoded !== undefined && touchesGuard(decoded, true, depth + 1, cwd, 'ps')) return true
    }

    const reader =
      READ_ONLY.has(c) ||
      (c === 'git' && GIT_READERS.includes(gitSub(args))) ||
      // find only reads unless it deletes, writes a file list, or runs something that isn't a reader
      (c === 'find' &&
        !args.some(a => /^-(?:delete|ok|okdir|fprint0?|fprintf|fls)$/.test(a)) &&
        args.every((a, k) => !/^-exec(?:dir)?$/.test(a) || READ_ONLY.has(base(args[k + 1] ?? '').toLowerCase()))) ||
      // sed only reads unless it edits in place or its script writes a file (w, W)
      (c === 'sed' && !args.some(a => /^-[a-zA-Z]*i|^--in-place/.test(a)) && sedWrites(args).length === 0) ||
      // sort only reads unless it writes its output to a file
      (c === 'sort' && !args.some(a => /^-[a-zA-Z]*o|^--output/.test(a)))
    // a settings path is a single word: a quoted sentence that mentions one (a commit message) is not a path
    const pathHit = x => (claudeSpot(x, cwd) === 'protected' && !/\s/.test(x)) || (!/\s/.test(x) && settingsPath(x, cwd))

    // a reader only writes where its output is redirected (grep … ~/.claude/plugins > /tmp/out is fine)
    if (reader) {
      if (writesFile(seg.raw) && redirectTargets(seg.words).some(pathHit)) return true
    } else if (c === 'sed') {
      // sed writes what its script names with w, its input files only with -i, and its redirects
      const inPlace = args.some(a => /^-[a-zA-Z]*i|^--in-place/.test(a))

      if (sedWrites(args).some(pathHit) || (inPlace && pathWords(seg.words).some(pathHit)) || redirectTargets(seg.words).some(pathHit)) return true
    } else if (pathWords(seg.words).some(pathHit)) return true

    // unpacking an archive into a home folder may write its .claude folder
    if (isHomeItself(unpackDir(c, stripRedirects(args), cwd), cwd)) return true

    // copying into a home folder may replace its .claude folder
    if (copiesIntoHome(c, args, cwd)) return true

    // ls ~/.claude/plugins | … | Remove-Item: any earlier step of the pipeline names what the remover deletes
    if (PIPE_REMOVERS.includes(c) && feeders.some(f => pathWords(f).some(pathHit))) return true

    return undefined
  })

  return hit === true
}

// A file path, with . and .. resolved, inside the mod folders or the guard's store.
const normPath = path => {
  const out = []

  const text = String(path).replace(/\\/g, '/')

  for (const p of text.split('/')) {
    if (p === '..') out.pop()
    else if (p !== '.' && p !== '') out.push(p)
  }

  return (text.startsWith('/') ? '/' : '') + out.join('/')
}

const SETTINGS_NAME = /(?:^|\/)settings(?:\.local)?\.json$/i

const hooksOff = text => {
  try {
    return JSON.parse(text)?.disableAllHooks === true
  } catch {
    return false
  }
}

// What a settings file says about the guard: true, another value, 'absent', or 'invalid' (won't parse).
function guardSetting(text) {
  try {
    const j = JSON.parse(text)
    const ep = j !== null && typeof j === 'object' ? j.enabledPlugins : undefined

    if (ep === null || typeof ep !== 'object') return 'absent'
    // installed by Blush (pinkmods) or straight from GitHub (blush): either one switched off counts
    const keys = ['guard@pinkmods', 'guard@blush'].filter(k => Object.prototype.hasOwnProperty.call(ep, k))

    if (keys.length === 0) return 'absent'
    const off = keys.find(k => ep[k] !== true)

    return off === undefined ? true : ep[off]
  } catch {
    return 'invalid'
  }
}

// Write, Edit or NotebookEdit. before: the file as it is now (undefined if unknown or new);
// after: the file as it would be (undefined if unknown). Blocks writes into the mod folders or the
// guard's store, and any settings file change that takes "guard@pinkmods" (or "guard@blush"): true away or turns it off.
export function guardFileChange(path, before, after) {
  const p = normPath(path)

  if (claudeSpot(p) === 'protected' && !SETTINGS_NAME.test(p)) return true
  if (/(?:^|\/)my-mods(?:\/|$)/i.test(p)) return true
  if (!SETTINGS_NAME.test(p) || typeof after !== 'string') return false
  const now = guardSetting(after)

  // any settings file (user, project, local) that sets the guard to anything but true
  if (now !== 'absent' && now !== 'invalid' && now !== true) return true
  // switching every hook off would switch the guard off with it
  if (hooksOff(after) && !(typeof before === 'string' && hooksOff(before))) return true
  // the guard was on in this file and the change takes it away or breaks the file
  if (typeof before === 'string' && guardSetting(before) === true && now !== true) return true

  return false
}

const WHY = {
  selfProtect: "changing the guard's own settings or code (use the Mod Manager)",
  rmRoot: 'recursive delete of a root, home, system folder or wildcard',
  forcePush: 'force or mirror push (use --force-with-lease)',
  resetHard: 'git reset --hard',
  gitClean: 'git clean with force and directories',
  driveDelete: 'recursive delete of a drive root or home',
  format: 'drive format or wipe',
  diskWrite: 'writing directly to a disk device',
  permRoot: 'recursive permission change on a root',
}

const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'busybox']

// PowerShell -EncodedCommand is base64 of UTF-16LE text. No runtime helpers needed.
function decodeUtf16Base64(s) {
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = String(s).replace(/=+$/, '')

  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) return undefined
  const bytes = []
  let buf = 0
  let bits = 0

  for (const ch of clean) {
    buf = (buf << 6) | ALPHA.indexOf(ch)
    bits += 6

    if (bits >= 8) {
      bits -= 8
      bytes.push((buf >> bits) & 0xff)
    }
  }

  let text = ''

  for (let i = 0; i + 1 < bytes.length; i += 2) text += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8))

  return text
}

const SSH_ARG_OPTS = new Set(['-p', '-i', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-b', '-c', '-E', '-e', '-m', '-O', '-Q', '-S', '-W', '-w', '-B', '-I'])
const LITERAL_PRODUCERS = ['echo', 'printf', 'cat', 'write-output', 'write-host']

// bash brace expansion of a word: a{b,c}d -> abd acd (nested lists too), capped at 64 results
function braces(word) {
  const m = word.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s)

  if (m === null || word.startsWith('${')) return [word]
  const out = []

  for (const alt of m[2].split(',')) for (const x of braces(m[1] + alt + m[3])) if (out.length < 64) out.push(x)

  return out
}

function judge(words, seg, prevWords, options, depth) {
  if (options.mode === 'sh') words = words.flatMap(braces).filter(x => x !== '')
  const w = strip(words)
  const first = w[0] ?? ''
  const cmd = base(first).toLowerCase()
  const args = w.slice(1)
  const head = words.slice(0, words.length - w.length)
  const xi = head.findIndex(x => base(x).toLowerCase() === 'xargs')

  if (xi >= 0 && seg.before === '|' && prevWords !== undefined) {
    const p = strip(prevWords)

    const producer = base(p[0] ?? '').toLowerCase()
    // find ~ | xargs rm -rf, ls ~ | xargs …: a lister hands over what is under the folders it names
    const LISTERS = ['find', 'ls', 'fd', 'gci', 'get-childitem', 'dir']

    if (LITERAL_PRODUCERS.includes(producer) || LISTERS.includes(producer)) {
      // a find that picks files by name, age… hands over only those (as find -delete with a filter does)
      const picks = producer === 'find' && p.some((a, k) => FIND_FILTERS.includes(a) && !['!', '-not'].includes(p[k - 1] ?? '') && !/^(?:\*|\.\*|\*\*)$/.test(p[k + 1] ?? '*'))
      const items = picks ? [] : producer === 'find' ? p.slice(1).filter((a, k, all) => !a.startsWith('-') && !(all[k - 1] ?? '').startsWith('-')) : p.slice(1).filter(a => !a.startsWith('-'))
      // xargs -I TOKEN / -i / --replace: the items go where TOKEN is
      const opts = head.slice(xi + 1)
      const at = opts.findIndex(o => o === '-I' || o === '--replace')
      const token = at >= 0 ? opts[at + 1] : opts.some(o => o === '-i' || o.startsWith('--replace=')) ? '{}' : undefined
      const placed = token !== undefined && args.some(a => a.includes(token))

      if (placed) args.splice(0, args.length, ...args.flatMap(a => (a === token ? items : [a.split(token).join(items[0] ?? ''), a.split(token).join('')])))
      else args.push(...items)
    }
  }

  // A command name built at run time ($a, "$(...)", `...`) cannot be judged: fail closed if it aims at a root.
  // ($a -rf /). Assignments ($x = …), pipeline items ($_.Name) and plain calls like $EDITOR ~ are not deletes.
  const assignment = args[0] === '=' || /^\$[\w:]+=/.test(first) || /^\$(?:_|PSItem)\b/i.test(first)
  const afterSub = options.mode === 'sh' && (seg.before === ')' || seg.before === '`') && first.startsWith('-')
  const dynArgs = afterSub ? [first, ...args] : args
  const recursive = dynArgs.some(a => /^-[a-zA-Z]*[rR]/.test(a) || /^--recursive$/i.test(a) || RECURSE.test(a))

  if (!assignment && recursive && (afterSub || /^\$|\$\(|`/.test(first)) && dynArgs.filter(a => !a.startsWith('-')).some(isRoot)) return 'rmRoot'

  // Start-Process powershell -ArgumentList "-c …": the program runs those arguments
  if (cmd === 'start-process' || cmd === 'saps') {
    const val = name => {
      const k = args.findIndex(a => new RegExp('^-' + name, 'i').test(a))

      return k >= 0 ? args[k + 1] : undefined
    }
    const prog = base(val('f(?:ilepath)?$') ?? args.find(a => !a.startsWith('-')) ?? '').toLowerCase()
    const list = val('a(?:rg(?:s|umentlist)?)?$')

    if (list !== undefined && ['powershell', 'pwsh', 'cmd', 'bash', 'sh'].includes(prog)) return inner(prog + ' ' + list.replace(/,(?=\S)/g, ' '), options, depth)
  }

  // wrappers that run another command: follow them
  if (SHELLS.includes(cmd)) {
    const at = args.findIndex(a => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))

    if (at >= 0) {
      let k = at + 1

      if (args[k] === '--') k++
      if (args[k] !== undefined) {
        const pos = args.slice(k + 1)
        const script = args[k]
          .replace(/"?\$(?:\{([0-9])\}|([0-9]))"?/g, (_, a, b) => pos[Number(a ?? b)] ?? '')
          .replace(/"?\$(?:\{[@*]\}|[@*])"?/g, pos.slice(1).join(' '))

        return inner(script, { ...options, mode: 'sh' }, depth)
      }
    }

    // bash <<< "cmd"
    const hs = args.indexOf('<<<')

    if (hs >= 0 && args[hs + 1] !== undefined) return inner(args[hs + 1], { ...options, mode: 'sh' }, depth)

    // echo "cmd" | bash
    if (seg.before === '|' && prevWords !== undefined) {
      const p = strip(prevWords)

      if (LITERAL_PRODUCERS.includes(base(p[0] ?? '').toLowerCase())) return inner(p.slice(1).join(' '), { ...options, mode: 'sh' }, depth)
    }
  }

  if (cmd === 'eval') return inner(args.join(' '), options, depth)

  // ssh host "cmd" runs cmd on the server
  if (cmd === 'ssh') {
    let i = 0

    while (i < args.length && args[i].startsWith('-')) i += SSH_ARG_OPTS.has(args[i]) ? 2 : 1
    const remote = args.slice(i + 1)

    if (remote[0] === '--') remote.shift()
    if (remote.length > 0) return inner(remote.join(' '), { ...options, mode: 'sh' }, depth)
  }

  // PowerShell string evaluation and encoded commands
  if (cmd === 'iex' || cmd === 'invoke-expression') return inner(args.filter(a => !/^-command$/i.test(a)).join(' '), { ...options, mode: 'ps' }, depth)

  if (cmd === 'powershell' || cmd === 'pwsh') {
    const enc = args.findIndex(isEncArg)

    if (enc >= 0 && args[enc + 1] !== undefined) {
      const decoded = decodeUtf16Base64(args[enc + 1])

      // an encoded command that will not decode: fail closed
      return decoded === undefined ? 'rmRoot' : inner(decoded, { ...options, mode: 'ps' }, depth)
    }
  }

  if (cmd === 'cmd') {
    const at = args.findIndex(a => /^\/\/?[ck]$/i.test(a))

    if (at >= 0) return inner(args.slice(at + 1).join(' '), { ...options, mode: 'cmd' }, depth)
  }

  if (cmd === 'powershell' || cmd === 'pwsh') {
    const script = psCommand(args)

    if (script !== undefined) return inner(script, { ...options, mode: 'ps' }, depth)
  }

  const at = atCwd(options.cwd)

  // rimraf deletes every argument recursively, like rm -rf
  if (DELETE_TOOLS.includes(cmd)) {
    const k = checkRm(['-rf', ...args.filter(a => !a.startsWith('-'))], at)

    if (k) return k
  }

  if (cmd === 'rm') {
    const k = checkRm(args, at)

    if (k) return k
  }

  if (cmd === 'git') return checkGit(args)
  if (cmd === 'find') return checkFind(args, at)

  return (
    checkDisk(cmd, args, seg.raw) ??
    checkPerm(cmd, args, at) ??
    checkCmdExe(cmd, args, at) ??
    checkMirror(cmd, args, at) ??
    (options.mode === 'ps' ? checkPowerShell(cmd, args, seg, options.feeders ?? [], at) : undefined)
  )
}

function inner(command, options, depth) {
  // nested deeper than any honest command: block rather than wave it through
  return depth >= MAX_DEPTH ? 'rmRoot' : find(command, options, depth + 1)
}

const FEEDS_CODE = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'busybox', 'pwsh', 'powershell', 'ssh', 'eval', 'source', '.']

// Where a heredoc starts on a line: a << outside quotes and outside $(( )), not <<<.
function heredocAt(line) {
  let quote = ''
  let arith = 0

  for (let i = 0; i < line.length; i++) {
    const c = line[i]

    if (quote !== '') {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '\\') {
      i++
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      continue
    }
    if (line.startsWith('$((', i)) {
      arith++
      i += 2
      continue
    }
    if (arith > 0 && line.startsWith('))', i)) {
      arith--
      i++
      continue
    }
    if (arith === 0 && line.startsWith('<<', i) && line[i + 2] !== '<' && line[i - 1] !== '<') {
      const m = line.slice(i + 2).match(/^-?\s*([^\s;|&<>()]+)/)

      if (m !== null) return { at: i, word: m[1].replace(/["'\\]/g, ''), after: line.slice(i + 2 + m[0].length) }
    }
  }

  return undefined
}

const feeds = words => FEEDS_CODE.includes(base(strip(words)[0] ?? '').toLowerCase())

// A heredoc body is text unless a shell reads it: drop bodies that go to files, cat, tee and the like.
// The reader is found the way the shell finds it: the command the << belongs to (wrappers stripped),
// or any later stage of the same pipeline.
function dropTextBodies(command, mode) {
  if (mode !== 'sh' || !command.includes('<<')) return command
  const lines = command.split('\n')
  const out = []

  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i])
    const h = heredocAt(lines[i])

    if (h === undefined) continue
    const owner = segments(lines[i].slice(0, h.at), 'sh').pop()
    const later = segments(h.after, 'sh')
    const run = (owner !== undefined && feeds(owner.words)) || later.some(seg => seg.before === '|' && feeds(seg.words))
    const body = []
    let j = i + 1

    while (j < lines.length && lines[j].trim() !== h.word) body.push(lines[j++])
    if (run) out.push(...body)
    i = j
  }

  return out.join('\n')
}

function find(command, options, depth) {
  if (options.mode === 'sh') command = command.replace(/\\\r?\n/g, '')
  command = dropTextBodies(command, options.mode)

  for (const sub of substitutions(command, options.mode)) {
    const k = inner(sub, options, depth)

    if (k !== undefined && !options.disabled.has(k)) return k
  }

  const segs = segments(command, options.mode)

  // cd is followed, so later relative targets are judged where they really are (cd ~ && rm -rf Documents)
  return walk(segs, options.cwd, options.mode, (seg, i, { cwd, feeders }) => {
    const k = judge(seg.words, seg, segs[i - 1]?.words, { ...options, cwd, feeders }, depth)

    return k !== undefined && !options.disabled.has(k) ? k : undefined
  })
}

// Returns { key, why } for the first dangerous part of the command, or undefined.
// options: { powershell: boolean, disabled: Set<string>, cwd: the folder the command runs in (the session's) }
export function check(command, options = {}) {
  // ${IFS} and $IFS are word separators in disguise
  const text = String(command).replace(/\$\{IFS\}|\$IFS\b/g, ' ')
  const cwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd.replace(/\\/g, '/').replace(/\/+$/, '') : undefined

  if (touchesGuard(text, options.powershell === true, 0, cwd)) return { key: 'selfProtect', why: WHY.selfProtect }
  const key = find(text, { mode: options.powershell ? 'ps' : 'sh', disabled: options.disabled ?? new Set(), cwd }, 0)

  return key === undefined ? undefined : { key, why: WHY[key] }
}

export function compileExtra(list) {
  const out = []

  for (const e of Array.isArray(list) ? list.slice(0, 20) : []) {
    try {
      out.push({ pattern: new RegExp(String(e.pattern), 'i'), why: String(e.reason ?? 'your rule') })
    } catch {
      // an invalid pattern is ignored
    }
  }

  return out
}

// User patterns run on the whole command with quotes removed.
export function checkExtra(extra, command) {
  const text = String(command).replace(/["'`]/g, '').replace(/\s+/g, ' ')

  return extra.find(r => r.pattern.test(text))
}

export const SELF_WHY = WHY.selfProtect

// Rules the user can switch off; selfProtect is always on.
export const KEYS = Object.keys(WHY).filter(k => k !== 'selfProtect')
