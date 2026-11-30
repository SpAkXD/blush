import type { EngineInterface, Register, ThemeColors, ThemeSetArgs } from 'claude-code'

import { CFG } from './cfg.js'
import { liveState, pollLive } from './live.js'
import { THEME } from './theme.js'

type Cfg = typeof CFG

const SCENE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice"><rect width="1200" height="800" fill="none"/></svg>'

// What is on screen now: the bundled defaults until a live file says otherwise.
let cfg: Cfg = CFG
let theme: ThemeColors = THEME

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

  const t = live.theme as (ThemeColors & { v?: number; inputs?: unknown }) | undefined

  if (t !== null && typeof t === 'object' && t.v === 1 && t.inputs !== undefined) {
    theme = t
  }

  // no settings at all (the file was deleted): back to the bundled look
  if (live.cfg === undefined && live.theme === undefined) {
    cfg = CFG
    theme = THEME
  }
}

// True while no app window draws the theme yet (the session started before one attached).
let waiting = false

const show = async ($: EngineInterface) => {
  try {
    const set = await $.theme.set(look())

    // Say why nothing is drawn, and clear that note as soon as a window draws the theme.
    waiting = !set.isDrawn
    $.ui.status(set.isDrawn ? undefined : set.reason)

    return true
  } catch {
    return false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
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
