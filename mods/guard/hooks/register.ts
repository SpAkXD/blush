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
import { check, checkExtra, compileExtra, guardFileChange, KEYS, SELF_WHY, touchesGuard } from './rules.js'
import type { Extra } from './rules.js'
import { branchCommand, changeOf, globList, insideFence, isSecretPath, overBudget, resolveFence, secretCommand, wastefulPath } from './extras.js'

let enabled = true
let disabled = new Set<string>()
let extra: Extra[] = []

// The optional extras (Blush: Guard extras), each off until switched on.
type Feature = Record<string, unknown>
let features: Record<string, Feature> = {}
let fence: string | undefined
let isFenceRegistered = false
let turn = { files: new Set<string>(), lines: 0 }

const isOn = (id: string) => features[id]?.on === true
const num = (id: string, key: string, d: number) => (typeof features[id]?.[key] === 'number' ? (features[id][key] as number) : d)
const str = (id: string, key: string, d: string) => (typeof features[id]?.[key] === 'string' ? (features[id][key] as string) : d)

const applyLive = (live: Record<string, unknown>) => {
  enabled = live.enabled !== false
  const rules = live.rules !== null && typeof live.rules === 'object' ? (live.rules as Record<string, unknown>) : {}

  disabled = new Set(KEYS.filter(k => rules[k] === false))
  extra = compileExtra(live.extra)
  features = live.features !== null && typeof live.features === 'object' ? (live.features as Record<string, Feature>) : {}

  if (!isOn('fence')) fence = undefined
}

// cwd: the folder the session's shell is in, so relative targets are judged where they really are
const verdict = (command: string, powershell: boolean, cwd: string | undefined) => {
  // the guard's own files stay protected even while the guard is switched off
  if (touchesGuard(command, powershell, 0, cwd?.replace(/\\/g, '/'))) return SELF_WHY
  if (!enabled) return undefined
  const hit = check(command, { powershell, disabled, cwd })

  if (hit !== undefined) return hit.why

  return checkExtra(extra, command)?.why
}

function deny($: EngineInterface, why: string) {
  return { deny: `${$.plugin.name}: blocked (${why}). Ask the user to run it themselves if it is really intended.` }
}

// The branch the session's repository is on, or undefined (not a repo, detached, git missing).
async function currentBranch($: EngineInterface): Promise<string | undefined> {
  try {
    const r = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 5000 })
    const b = r.stdout.trim()

    return r.exitCode === 0 && b !== '' && b !== 'HEAD' ? b : undefined
  } catch {
    return undefined
  }
}

// A file's line count, or undefined when it can't be read. Huge files count as huge without reading.
async function linesOf($: EngineInterface, path: string): Promise<number | undefined> {
  try {
    const size = (await $.fs.stat(path)).size

    if (typeof size === 'number' && size > 4 * 1024 * 1024) return Number.MAX_SAFE_INTEGER
    const text = await $.fs.read(path)

    return typeof text === 'string' ? text.split('\n').length : undefined
  } catch {
    return undefined
  }
}

// Registers /fence once the scope fence is switched on.
async function registerFence($: EngineInterface) {
  if (isFenceRegistered || !isOn('fence')) return
  isFenceRegistered = true

  try {
    await $.command.register({ name: 'fence', description: "Keep Claude's edits inside one folder (Blush guard)", argumentHint: '<folder> | off' })
  } catch {
    isFenceRegistered = false
  }
}

// Why the extras block this call, or undefined. Only switched-on extras are asked.
async function extrasVerdict($: EngineInterface, tool: string, input: Record<string, unknown>): Promise<string | undefined> {
  const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : undefined
  const command = typeof input.command === 'string' ? input.command : undefined

  if (isOn('secrets')) {
    const more = globList(str('secrets', 'paths', ''))

    if ((tool === 'Read' || tool === 'NotebookRead') && path !== undefined && isSecretPath(path, more)) return `${path} holds secrets (secrets guard)`
    if (tool === 'Grep') {
      const target = [input.path, input.glob].filter(x => typeof x === 'string') as string[]

      if (target.some(t => isSecretPath(t, more))) return 'searches files that hold secrets (secrets guard)'
    }

    if (command !== undefined) {
      const why = secretCommand(command, more)

      if (why !== undefined) return why + ' (secrets guard)'
    }
  }

  if (isOn('branch') && command !== undefined && /\bgit\b[^;&|]*\b(commit|push)\b/.test(command)) {
    const why = branchCommand(command, await currentBranch($), globList(str('branch', 'branches', 'main, master, release*')))

    if (why !== undefined) return why + ' (branch guard)'
  }

  if (isOn('tokenWaste') && tool === 'Read' && path !== undefined && input.offset === undefined && input.limit === undefined) {
    const waste = wastefulPath(path)

    if (waste !== undefined) return `${waste}; read a part of it (offset and limit) or search it with Grep instead (token-waste guard)`
    const lines = await linesOf($, path)
    const max = num('tokenWaste', 'maxLines', 2000)

    if (lines !== undefined && lines > max)
      return `${path} is ${lines === Number.MAX_SAFE_INTEGER ? 'very large' : lines + ' lines'}; read it in parts (offset and limit, up to ${max} lines) or search it with Grep (token-waste guard)`
  }

  const change = changeOf(tool, input)

  if (change !== undefined && typeof change.file === 'string') {
    if (isOn('fence') && fence !== undefined && !insideFence(change.file, fence))
      return `${change.file} is outside the scope fence (${fence}); only edit files inside it, or ask the user to lift it with /fence off`

    if (isOn('diffBudget')) {
      const why = overBudget(turn, change, { files: num('diffBudget', 'files', 10), lines: num('diffBudget', 'lines', 500) })

      if (why !== undefined) return `${why}. Stop here, tell the user what is left, and ask whether to go on: their next message starts a new budget (diff budget)`
      turn.files.add(change.file.replace(/\\/g, '/').toLowerCase())
      turn.lines += change.lines
    }
  }

  return undefined
}

function failClosed($: EngineInterface) {
  return { deny: `${$.plugin.name}: the guard failed, so this command was blocked for safety.` }
}

// The folder the session runs in, or undefined when it can't be read.
async function sessionCwd($: EngineInterface): Promise<string | undefined> {
  try {
    return await $.session.cwd()
  } catch {
    return undefined
  }
}

// A settings file as it is now, to judge an edit on the whole result. Other files are not read.
async function current($: EngineInterface, path: string): Promise<string | undefined> {
  if (!/settings(?:\.local)?\.json$/i.test(path)) return undefined

  try {
    const text = await $.fs.read(path)

    return typeof text === 'string' ? text : undefined
  } catch {
    return undefined
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) applyLive(live)

    $.clock.every(2000, async () => {
      const changed = await pollLive($, state)

      if (changed !== undefined) {
        applyLive(changed)
        await registerFence($)
      }
    })

    await registerFence($)

    return next(e)
  })

  // A new message from the person starts a new diff budget.
  on('prompt.submit', ($, e, next) => {
    turn = { files: new Set<string>(), lines: 0 }

    return next(e)
  })

  // /fence <folder> | off | (nothing: what is fenced now)
  on('command.run', { command: 'fence' }, async ($, e) => {
    if (!isOn('fence')) return { text: 'The scope fence is off. Turn it on in Blush (Mods, guard, Guard extras).' }
    const arg = e.args.trim()

    if (arg === '') return { text: fence === undefined ? "No fence. /fence <folder> keeps Claude's edits inside that folder." : `Claude can only edit files inside ${fence}. /fence off lifts it.` }
    if (arg === 'off') {
      fence = undefined

      return { text: 'Fence lifted: Claude can edit files anywhere again.' }
    }

    fence = resolveFence(arg, await $.session.root())

    return { text: `Claude can now only edit files inside ${fence}. /fence off lifts it.` }
  })

  // The optional extras. They fail open: a broken extra never blocks work the main guard allows.
  on('tool.call', async ($, e, next) => {
    if (!enabled || Object.keys(features).length === 0) return next(e)
    const why = await extrasVerdict($, String(e.tool), e as unknown as Record<string, unknown>)

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const why = verdict(e.command, false, await sessionCwd($))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const why = verdict(e.command, true, await sessionCwd($))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  // Monitor runs a shell command too.
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const cwd = await sessionCwd($)
    const why = e.command === undefined ? undefined : (verdict(e.command, false, cwd) ?? verdict(e.command, true, cwd))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  // File tools must not switch the guard off by rewriting its settings or code. For a settings file the
  // change is judged on the whole file as it would be after the edit.
  on('tool.call', { tool: 'Write' }, async ($, e, next) =>
    guardFileChange(e.file_path, await current($, e.file_path), e.content) ? deny($, SELF_WHY) : next(e),
  ).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const before = await current($, e.file_path)
    const after =
      before === undefined ? undefined : e.replace_all === true ? before.split(e.old_string).join(e.new_string) : before.replace(e.old_string, () => e.new_string)

    return guardFileChange(e.file_path, before, after) ? deny($, SELF_WHY) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'NotebookEdit' }, ($, e, next) => (guardFileChange(e.notebook_path, undefined, undefined) ? deny($, SELF_WHY) : next(e)))
    .catch(($, e, next) => (next.called ? next(e) : failClosed($)))
}
