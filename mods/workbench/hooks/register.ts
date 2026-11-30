import type { EngineInterface, Register } from 'claude-code'

// ----- live settings reader: generated from tools/live.ts by build.ps1, edit it there -----
import type { EngineInterface as LiveEngine } from 'claude-code'

// Finds and re-reads the settings file the Mod Manager writes for this mod:
// <claude home>/my-mods/live/<mod>.json. The claude home is tried several
// ways (CLAUDE_CONFIG_DIR, the mod's own folder, HOME, USERPROFILE), because a
// mod can run from the plugin cache, a dev folder, or straight from the
// marketplace folder, on Windows or on a Linux server.
//
// Each successful read is also copied into the mod's store; the Mod Manager's
// Health page reads that copy to show when a session last picked the settings up.
// The copy is never applied: delete the file and the mod is back to its defaults,
// in running sessions too.

type Live = Record<string, unknown>

// broken: files that failed to parse, with the mtime they failed at
type LiveState = { files: string[]; current: string | undefined; stamp: number; broken: Record<string, number> }

function slash(p: string) {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

function asObject(v: unknown): Live | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Live) : undefined
}

function addHome(homes: string[], dir: string | undefined) {
  if (dir === undefined || dir === '') return
  const d = slash(dir)

  if (!homes.includes(d)) homes.push(d)
}

// Every place the settings file may be, most likely first.
async function liveState($: LiveEngine): Promise<LiveState> {
  const homes: string[] = []

  try {
    addHome(homes, await $.env.get('CLAUDE_CONFIG_DIR'))
  } catch {
    // not readable here: try the next way
  }

  const m = slash($.plugin.root).match(/^(.*\/\.claude)\/(?:plugins|dev-mods|my-mods)\//)

  addHome(homes, m === null ? undefined : m[1])

  try {
    const home = await $.env.get('HOME')

    addHome(homes, home === undefined || home === '' ? undefined : `${slash(home)}/.claude`)
  } catch {
    // not readable here: try the next way
  }

  try {
    const profile = await $.env.get('USERPROFILE')

    addHome(homes, profile === undefined || profile === '' ? undefined : `${slash(profile)}/.claude`)
  } catch {
    // not readable here
  }

  return { files: homes.map(h => `${h}/my-mods/live/${$.plugin.name}.json`), current: undefined, stamp: -1, broken: {} }
}

// Resolves with the settings when they changed since the last call, and
// undefined when nothing changed. The places are always tried in order, so a
// file that appears in a higher place takes over. When the file that was in use
// disappears and no other is found, resolves with {} once: the mod goes back to
// its defaults in running sessions too. Never throws.
async function pollLive($: LiveEngine, state: LiveState): Promise<Live | undefined> {
  for (const file of state.files) {
    let mtime: number

    try {
      mtime = (await $.fs.stat(file)).mtimeMs
    } catch {
      continue // not here: try the next place
    }

    if (file === state.current && mtime === state.stamp) return undefined
    // failed to parse before and unchanged since: not a half-written file but a broken one, so look below it
    if (state.broken[file] === mtime) continue

    let text: unknown

    try {
      text = await $.fs.read(file)
    } catch {
      // locked for a moment (a backup or antivirus scan): keep what is active and read it again next time
      return undefined
    }

    try {
      const live = asObject(JSON.parse(typeof text === 'string' ? text : ''))

      if (live === undefined) {
        state.broken[file] = mtime

        return undefined
      }

      delete state.broken[file]
      state.current = file
      state.stamp = mtime

      try {
        await $.store.set('live', live)
      } catch {
        // the copy only feeds the Mod Manager's Health page
      }

      return live
    } catch {
      // half-written: keep what is active and look again next time (if it is still the same next
      // time, it is broken, and the places below it, or the defaults, are used)
      state.broken[file] = mtime

      return undefined
    }
  }

  if (state.current === undefined) return undefined
  state.current = undefined
  state.stamp = -1

  return {}
}
// ----- end of the live settings reader -----
import {
  buildArgv, cmdFallback, describe, firstLine, formatterName, isDue, isInside, listText, looksWindows, matchRule,
  parseRules, parseUndoArgs, prune, readSettings, reasonFor, resolvePath, RISKY,
} from './logic.js'
import type { Rule, Settings, Snap } from './logic.js'

// Workbench: two features, both off until the person turns them on in Blush.
//   snapshot: a git snapshot of the session's repo before Claude edits files or runs a risky
//             shell command (at most one every N minutes), and /undo-last to put files back.
//   format:   runs the person's formatter on each file Claude edits.
// Neither ever blocks or changes a tool call: they look, then pass it on untouched.

let settings: Settings = readSettings({})
let rules: Rule[] = parseRules(settings.format.rules)
let isCommandRegistered = false

// a snapshot running per repo, so parallel edits wait for the one snapshot rather than racing it
const running = new Map<string, Promise<Snap | undefined>>()
// toasts shown this session: one per formatter that can't start, one per file a formatter failed on
const told = new Set<string>()
// the repo of each folder, once asked (a folder that isn't in one maps to '')
const roots = new Map<string, string>()

type Input = Record<string, unknown>

function apply(live: Record<string, unknown>) {
  settings = readSettings(live)
  rules = parseRules(settings.format.rules)
}

async function git($: EngineInterface, cwd: string, args: string[]) {
  return $.process.run(['git', ...args], { cwd, timeoutMs: 15000 })
}

// The top of the git repo `cwd` is in, or undefined outside one (or without git).
async function repoRoot($: EngineInterface, cwd: string): Promise<string | undefined> {
  const known = roots.get(cwd)

  if (known !== undefined) return known === '' ? undefined : known

  try {
    const r = await git($, cwd, ['rev-parse', '--show-toplevel'])
    const top = r.exitCode === 0 ? r.stdout.trim() : ''

    roots.set(cwd, top)

    return top === '' ? undefined : top
  } catch {
    return undefined // git isn't installed: no snapshots, and asked again next time
  }
}

async function loadAll($: EngineInterface): Promise<Record<string, Snap[]>> {
  try {
    const all = await $.store.get('snapshots')

    return all !== null && typeof all === 'object' && !Array.isArray(all) ? (all as Record<string, Snap[]>) : {}
  } catch {
    return {}
  }
}

async function listFor($: EngineInterface, root: string): Promise<Snap[]> {
  const list = (await loadAll($))[root]

  return Array.isArray(list) ? list.filter(s => s !== null && typeof s === 'object' && typeof s.sha === 'string') : []
}

// git stash create records the tracked files as they are (staged or not) without touching the
// working tree, the index or the stash list; it prints nothing when nothing changed, and then HEAD
// is the snapshot. A ref under refs/blush/snapshots keeps the commit from being garbage-collected.
async function snapshotNow($: EngineInterface, root: string, reason: string, force: boolean): Promise<Snap | undefined> {
  const list = await listFor($, root)

  if (!force && !isDue(list, Date.now(), settings.snapshot.every)) return undefined

  const made = await git($, root, ['stash', 'create', `blush workbench: before ${reason}`])

  if (made.exitCode !== 0) return undefined // no commit yet, or not a working tree
  let sha = made.stdout.trim()

  if (sha === '') {
    const head = await git($, root, ['rev-parse', 'HEAD'])

    if (head.exitCode !== 0) return undefined
    sha = head.stdout.trim()
  }

  const newest = list[0]
  let time = Date.now()

  if (newest !== undefined && newest.time >= time) time = newest.time + 1
  const ref = `refs/blush/snapshots/${time}`
  const kept = await git($, root, ['update-ref', ref, sha])

  if (kept.exitCode !== 0) return undefined
  const snap: Snap = { sha, time, reason, ref }
  // read again: another session may have added its own meanwhile
  const all = await loadAll($)
  const current = Array.isArray(all[root]) ? all[root] : []
  const merged = [snap, ...current.filter(s => s.ref !== ref)].sort((a, b) => b.time - a.time)
  const { kept: keep, dropped } = prune(merged)

  all[root] = keep

  try {
    await $.store.set('snapshots', all)
  } catch {
    // the ref still holds the snapshot; it just isn't listed
  }

  for (const old of dropped) {
    try {
      await git($, root, ['update-ref', '-d', old.ref])
    } catch {
      // a ref left behind costs nothing but disk
    }
  }

  return snap
}

// One snapshot at a time per repo: a call that comes while one runs waits for it.
async function snapshot($: EngineInterface, root: string, reason: string, force: boolean): Promise<Snap | undefined> {
  const before = running.get(root)

  if (before !== undefined) {
    await before.catch(() => undefined)
    if (!force) return undefined
  }

  const run = snapshotNow($, root, reason, force)

  running.set(root, run)

  try {
    return await run
  } catch {
    return undefined
  } finally {
    if (running.get(root) === run) running.delete(root)
  }
}

// Before a main-session tool call that may change files: a snapshot when one is due.
async function beforeChange($: EngineInterface, tool: string, input: Input) {
  if (!settings.snapshot.on || input.agentId !== undefined) return

  try {
    const cwd = await $.session.cwd()
    const root = await repoRoot($, cwd)

    if (root === undefined) return
    const file = input.file_path ?? input.notebook_path

    // an edit outside the repo changes nothing a snapshot of it could put back
    if (typeof file === 'string' && !isInside(root, resolvePath(cwd, file))) return
    await snapshot($, root, reasonFor(tool, input, root), false)
  } catch {
    // a snapshot that fails never holds up the tool
  }
}

function toastOnce($: EngineInterface, key: string, text: string) {
  if (told.has(key)) return
  told.add(key)
  $.ui.toast(text, { timeoutMs: 8000 })
}

// After a main-session edit that went through: the person's formatter on that file.
async function format($: EngineInterface, input: Input) {
  if (!settings.format.on || input.agentId !== undefined || typeof input.file_path !== 'string') return
  const hit = matchRule(rules, input.file_path)

  if (hit === undefined) return
  const cwd = await $.session.cwd()
  const file = resolvePath(cwd, input.file_path)
  const argv = buildArgv(hit.rule.argv, file)
  const name = formatterName(argv[0] ?? '')
  const short = file.replace(/\\/g, '/').split('/').pop()
  let ran

  try {
    ran = await $.process.run(argv, { cwd, timeoutMs: 20000 })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)

    if (/timed?\s*out|timeout/i.test(message)) {
      toastOnce($, `timeout:${file}`, `${name} took over 20 s on ${short} and was stopped`)

      return
    }

    // on Windows a formatter is often a .cmd shim, which only cmd.exe can start
    const viaCmd = looksWindows(cwd) ? cmdFallback(argv) : undefined

    if (viaCmd === undefined) {
      toastOnce($, `missing:${name}`, `${name} isn't installed, so auto-format skipped ${hit.ext} files`)

      return
    }

    try {
      ran = await $.process.run(viaCmd, { cwd, timeoutMs: 20000 })
    } catch {
      toastOnce($, `missing:${name}`, `${name} isn't installed, so auto-format skipped ${hit.ext} files`)

      return
    }

    // cmd's own "is not recognized" (exit 9009): not installed after all
    if (ran.exitCode === 9009 || /is not recognized as an internal or external command/i.test(ran.stderr)) {
      toastOnce($, `missing:${name}`, `${name} isn't installed, so auto-format skipped ${hit.ext} files`)

      return
    }
  }

  if (ran.exitCode !== 0) {
    const why = firstLine(ran.stderr) ?? firstLine(ran.stdout) ?? `exit code ${ran.exitCode}`

    toastOnce($, `failed:${file}`, `${name} couldn't format ${short}: ${why}`)
  }
}

async function registerUndo($: EngineInterface) {
  if (isCommandRegistered || !settings.snapshot.on) return

  try {
    await $.command.register({
      name: 'undo-last',
      description: 'Put files back as they were at the last Workbench snapshot (list: show them, n: an older one)',
      argumentHint: '[list | n]',
    })
    isCommandRegistered = true
  } catch {
    // tried again at the next settings check
  }
}

// /undo-last, /undo-last list, /undo-last <n>
async function undo($: EngineInterface, args: string): Promise<string> {
  if (!settings.snapshot.on) return 'Snapshot and undo is off. Turn it on in Blush to use /undo-last.'
  const asked = parseUndoArgs(args)

  if (asked.kind === 'bad') return 'Usage: /undo-last (the newest snapshot), /undo-last list, or /undo-last <n> (the n-th newest).'
  const cwd = await $.session.cwd()
  const root = await repoRoot($, cwd)

  if (root === undefined) return "This folder isn't in a git repository, so Workbench has no snapshots here."
  const list = await listFor($, root)
  const now = Date.now()

  if (asked.kind === 'list') return listText(list, now, root)
  if (list.length === 0) return `No snapshots yet for ${root}. Workbench takes one before Claude edits files or runs a risky command.`
  const target = list[asked.n - 1]

  if (target === undefined) return `There ${list.length === 1 ? 'is only 1 snapshot' : `are only ${list.length} snapshots`} of ${root}. /undo-last list shows them.`

  const exists = await git($, root, ['cat-file', '-e', `${target.sha}^{commit}`])

  if (exists.exitCode !== 0) return `Snapshot ${asked.n} (${target.sha.slice(0, 8)}) is gone from this repository, so nothing was restored.`

  // the undo itself can be undone: the files as they are now become the newest snapshot
  const saved = await snapshot($, root, `/undo-last${asked.n === 1 ? '' : ` ${asked.n}`}`, true)

  // --overlay: a file the snapshot doesn't have (created, even git-added, after it) is left alone
  let done = await git($, root, ['restore', `--source=${target.sha}`, '--worktree', '--overlay', '--', '.'])

  if (done.exitCode !== 0 && /not a git command|unknown option|usage: git/i.test(done.stderr)) {
    // git before 2.23 has no restore
    done = await git($, root, ['checkout', target.sha, '--', '.'])
  }

  if (done.exitCode !== 0) return `Restoring snapshot ${asked.n} failed: ${firstLine(done.stderr) ?? `git exited with ${done.exitCode}`}`

  $.ui.toast(`Files restored to the snapshot from ${describe(target, now)}`, { timeoutMs: 8000 })

  return [
    `Restored the tracked files of ${root} to snapshot ${asked.n}: ${describe(target, now)} (${target.sha.slice(0, 8)}).`,
    'Files created after it were left in place.',
    saved === undefined ? '' : 'The files as they were just before this are the newest snapshot now: /undo-last again puts them back.',
  ]
    .filter(s => s !== '')
    .join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      const state = await liveState($)
      const live = await pollLive($, state)

      if (live !== undefined) apply(live)
      await registerUndo($)

      $.clock.every(2000, async () => {
        const changed = await pollLive($, state)

        if (changed !== undefined) {
          apply(changed)
          await registerUndo($)
        }
      })
    } catch {
      // without settings both features stay off
    }

    return next(e)
  })

  // Claude's file tools: a snapshot before (when due), the formatter after (when the edit went through).
  on('tool.call', { tool: /^(?:Edit|Write|MultiEdit|NotebookEdit)$/ }, async ($, e, next) => {
    const input = e as unknown as Input

    await beforeChange($, e.tool, input)
    const result = await next(e)

    try {
      if (e.tool !== 'NotebookEdit' && result.deny === undefined && result.isError !== true) await format($, input)
    } catch {
      // the edit stands as it is
    }

    return result
  }).catch(($, e, next) => next(e))

  // Shell commands that may delete or overwrite files: a snapshot before, when due.
  on('tool.call', { tool: /^(?:Bash|PowerShell)$/, command: RISKY }, async ($, e, next) => {
    await beforeChange($, e.tool, e as unknown as Input)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'undo-last' }, async ($, e, next) => {
    if (!isCommandRegistered) return next(e)

    try {
      return { text: await undo($, e.args) }
    } catch (err) {
      return { text: `/undo-last failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }).catch(($, e, next) => (next.called ? next(e) : { text: '/undo-last failed, so nothing was restored.' }))
}
