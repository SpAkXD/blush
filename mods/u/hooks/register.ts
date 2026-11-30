import type { Register, SessionRateLimit } from 'claude-code'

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

type Opts = { enabled: boolean; show: 'both' | 'five' | 'week'; separator: string; resets: boolean }

const DEFAULTS: Opts = { enabled: true, show: 'both', separator: ' - ', resets: false }

let opts: Opts = DEFAULTS
let limits: SessionRateLimit[] = []
// when these numbers were measured (any session's), so every session shows the newest
let limitsAt = 0
let shown: string | undefined
// false in a terminal-only session whose Blush status line already shows the usage on its own row
let isWanted = true
let checkedAt = 0
let sessionState: LiveState | undefined

// The Blush status line (blush-term statusline) shows usage beside the model and folder, so in a
// terminal with it on, a second row from this mod would only repeat it. A desktop or phone window
// still gets this line: the status line is a terminal thing.
async function wanted($: LiveEngine, state: LiveState): Promise<boolean> {
  let surfaces: readonly string[] = []

  try {
    surfaces = await $.session.surfaces()
  } catch {
    return true
  }

  if (surfaces.length === 0 || surfaces.some(s => s !== 'terminal')) return true

  for (const live of state.files) {
    const settings = live.replace(/\/my-mods\/live\/[^/]+$/, '/settings.json')

    try {
      const text = await $.fs.read(settings)
      const parsed = JSON.parse(typeof text === 'string' ? text : '{}')
      const command = parsed?.statusLine?.command

      return !(typeof command === 'string' && command.includes('blush-term'))
    } catch {
      // not here: try the next place
    }
  }

  return true
}

// Takes the saved numbers when they are newer than the ones shown (saved by any session).
async function adoptSaved($: LiveEngine) {
  try {
    const at = await $.store.get('limitsAt')
    const when = typeof at === 'number' ? at : 0

    if (limits.length > 0 && when <= limitsAt) return
    const saved = await $.store.get('limits')

    if (typeof saved === 'string') {
      limits = JSON.parse(saved)
      limitsAt = when
    }
  } catch {
    // keep what is shown
  }
}

// Shows the line, or clears it where it isn't wanted; only when something changed.
async function refresh($: LiveEngine, state: LiveState, force: boolean) {
  if (force || Date.now() - checkedAt > 30000) {
    isWanted = await wanted($, state)
    checkedAt = Date.now()
  }

  const text = isWanted ? render() : undefined

  if (text !== shown) {
    shown = text
    $.ui.status(text)
  }
}

// Time until a reset, from the reset moment (UTC) and the clock: right in every time zone.
// Two units, so 1 hour 55 minutes reads 1h 55m, not 1h.
const left = (iso: string | undefined) => {
  if (iso === undefined) return ''
  const ms = Date.parse(iso) - Date.now()

  if (!(ms > 0)) return ''
  const minutes = Math.max(1, Math.floor(ms / 60000))

  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)

  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`
  const days = Math.floor(hours / 24)

  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`
}

const render = (): string | undefined => {
  if (!opts.enabled) return undefined
  const five = limits.find(l => l.kind === 'five_hour')
  const week = limits.find(l => l.kind === 'seven_day')

  if (five === undefined && week === undefined) return undefined

  const pct = (l: SessionRateLimit | undefined) => {
    if (l === undefined) return '–'
    // a window whose reset time has passed has really reset, even if the saved numbers say otherwise
    const isOver = l.resetsAt !== undefined && Date.parse(l.resetsAt) <= Date.now()
    const reset = opts.resets && !isOver ? left(l.resetsAt) : ''

    return `${isOver ? 0 : Math.round(l.percentUsed)}%${reset === '' ? '' : ` (${reset})`}`
  }

  const parts = opts.show === 'five' ? [pct(five)] : opts.show === 'week' ? [pct(week)] : [pct(five), pct(week)]

  return parts.join(opts.separator)
}

const applyOpts = (live: Record<string, unknown>) => {
  opts = {
    enabled: live.enabled !== false,
    show: live.show === 'five' || live.show === 'week' ? live.show : 'both',
    separator: typeof live.separator === 'string' ? live.separator.slice(0, 8) : DEFAULTS.separator,
    resets: live.resets === true,
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) applyOpts(live)

    // Show the last known numbers at once (fresh ones replace them after Claude's next reply).
    await adoptSaved($)

    sessionState = state
    await refresh($, state, true)

    // New options, a countdown that moved on, a window that reset, or the terminal's status line
    // switched on or off: redraw only when the text changes.
    $.clock.every(2000, async () => {
      const changed = await pollLive($, state)

      if (changed !== undefined) applyOpts(changed)
      // another session (desktop or terminal) may have newer numbers: a session only learns its
      // own after its own replies, and every session's usage counts against the same limits
      await adoptSaved($)
      await refresh($, state, false)
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (Array.isArray(e.rateLimits) && e.rateLimits.length > 0) {
      limits = e.rateLimits
      limitsAt = Date.now()

      try {
        await $.store.set('limits', JSON.stringify(limits))
        await $.store.set('limitsAt', limitsAt)
      } catch {
        // the numbers still show; only the copy for the next session is lost
      }
    }

    if (sessionState !== undefined) await refresh($, sessionState, false)

    return next(e)
  })

  // a desktop or phone window joined or left: it may want the line now, or not any more
  on('session.attach', async ($, e, next) => {
    if (sessionState !== undefined) await refresh($, sessionState, true)

    return next(e)
  })

  on('session.detach', async ($, e, next) => {
    if (sessionState !== undefined) await refresh($, sessionState, true)

    return next(e)
  })
}
