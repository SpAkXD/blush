import type { EngineInterface, Register, ThemeColors, ThemeSetArgs } from 'claude-code'

import { CFG } from './cfg.js'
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
import { THEME } from './theme.js'

type Cfg = typeof CFG

const SCENE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice"><rect width="1200" height="800" fill="none"/></svg>'

// What is on screen now: the bundled defaults until a live file says otherwise.
let cfg: Cfg = CFG
let theme: ThemeColors = THEME
// The session's project folder (forward slashes): a project with its own colours wins over the main look.
let root = ''

const isLook = (t: unknown): t is ThemeColors =>
  t !== null && typeof t === 'object' && (t as { v?: number }).v === 1 && (t as { inputs?: unknown }).inputs !== undefined

// The look of the project this session runs in (the longest matching folder), if one has its own.
const projectLook = (projects: unknown): ThemeColors | undefined => {
  if (!Array.isArray(projects) || root === '') return undefined
  const here = root.toLowerCase().replace(/\/+$/, '')
  let best: { len: number; look: ThemeColors } | undefined

  for (const p of projects) {
    const path = typeof p?.path === 'string' ? p.path.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') : ''

    if (path !== '' && (here === path || here.startsWith(path + '/')) && isLook(p.theme) && (best === undefined || path.length > best.len)) {
      best = { len: path.length, look: p.theme }
    }
  }

  return best?.look
}

const hasScene = () => cfg.animation || cfg.wave.enabled

const look = (): ThemeSetArgs =>
  hasScene() ? { colors: theme, backdrop: { scene: 'drift' } } : { colors: theme }

const channel = (hex: string, i: number) =>
  Math.round((parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255) * 1000) / 1000

const values = () => ({
  strength: cfg.wave.enabled ? cfg.wave.strength : 0,
  panel: cfg.wave.panel,
  r: channel(cfg.accent, 0),
  g: channel(cfg.accent, 1),
  b: channel(cfg.accent, 2),
  count: cfg.animation ? cfg.bubbles : 0,
  speed: cfg.speed,
  opacity: cfg.opacity,
})

// Takes settings from the Mod Manager's live file; {} (file deleted) means the bundled look.
const applyLive = (live: Record<string, unknown>) => {
  const c = live.cfg as Record<string, unknown> | undefined

  if (c !== null && typeof c === 'object') {
    // Every value the shader sees is checked: a bad file can't paint NaN.
    const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)
    const flag = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
    const w = (c.wave !== null && typeof c.wave === 'object' ? c.wave : {}) as Record<string, unknown>

    cfg = {
      ...CFG,
      accent: typeof c.accent === 'string' && /^#[0-9a-f]{6}$/i.test(c.accent) ? c.accent : CFG.accent,
      animation: flag(c.animation, CFG.animation),
      bubbles: Math.round(num(c.bubbles, 0, 14, CFG.bubbles)),
      speed: num(c.speed, 0.5, 2, CFG.speed),
      opacity: num(c.opacity, 0.5, 2.5, CFG.opacity),
      wave: {
        ...CFG.wave,
        enabled: flag(w.enabled, CFG.wave.enabled),
        strength: num(w.strength, 0.2, 1, CFG.wave.strength),
        panel: num(w.panel, 180, 520, CFG.wave.panel),
      },
    }
  }

  if (isLook(live.theme)) theme = live.theme

  // colour per project (Blush, Theme tab): this folder's own look, when it has one
  const own = projectLook(live.projects)

  if (own !== undefined) theme = own

  // no settings at all (the file was deleted): back to the bundled look
  if (live.cfg === undefined && live.theme === undefined) {
    cfg = CFG
    theme = THEME
  }
}

// True while no app window draws the theme yet (the session started before one attached).
let waiting = false

async function show($: EngineInterface) {
  try {
    const set = await $.theme.set(look())

    // Not drawn means no desktop or phone window is attached (a terminal session): the theme
    // stands and draws once one attaches, so there is nothing to tell. The terminal gets its
    // colours from the Blush terminal theme instead. Clear any note an older version left.
    waiting = !set.isDrawn
    $.ui.status(undefined)

    return true
  } catch {
    return false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      root = (await $.session.root()).replace(/\\/g, '/')
    } catch {
      root = (e.cwd ?? '').replace(/\\/g, '/')
    }

    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) applyLive(live)

    if (!(await show($))) {
      // a saved look the engine refuses: go back to the bundled one
      cfg = CFG
      theme = THEME
      await show($)
    }

    $.ui.invalidate('ui.render')

    $.clock.every(1500, async () => {
      const changed = await pollLive($, state)

      if (changed === undefined) {
        if (waiting) await show($)
        return
      }
      const before = { cfg, theme }

      applyLive(changed)

      if (await show($)) {
        $.ui.invalidate('ui.render')
      } else {
        // an invalid live file: keep what is on screen
        cfg = before.cfg
        theme = before.theme
      }
    })

    return next(e)
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    if (!hasScene() || (e.surface !== 'desktop' && e.surface !== 'mobile')) {
      return next(e)
    }

    const { Svg, Shader } = $.ui.resolve(e)
    const scene = <Svg source={SCENE} alt="Soft shapes drifting" isInteractive />

    if (Shader === undefined) {
      return scene
    }

    return (
      <Shader module="./wave.ts" values={values()}>
        {scene}
      </Shader>
    )
  })
}
