import type { EngineInterface, ProcessRunInit, Register, TurnCompleteInput } from 'claude-code'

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
  cacheWarnDue,
  cacheWarnText,
  canAlert,
  cleanForSpeech,
  describeAsk,
  fmtDuration,
  focusSummary,
  meanwhile,
  packOf,
  parseFocusArgs,
  platformOf,
  PS_SPEAK_COMMAND,
  psPlayCommand,
  readSettings,
  soundAsset,
  statusText,
  ttlSeconds,
} from './logic.js'
import type { Held, Platform, Settings, SoundEvent } from './logic.js'

// Every feature is off until the person turns it on in Blush; while all are off this module
// shows nothing, registers no command and makes no sound.

const TITLE = 'Claude Code'

let cfg: Settings = readSettings({})
let platform: Platform = 'unknown'
let ticker: { cancel: () => void } | undefined
let ticks = 0
let isTicking = false

// the status line as last set (undefined: none)
let shown: string | undefined

// needs-you: when the last alert went out, for the five-second debounce
let lastAlertAt = 0

// model switch: the main loop's model at its last turn
let prevModel: string | undefined

// prompt cache: when it goes cold (epoch ms, 0 when not counting) and whether the warning went out
let cacheUntil = 0
let isCacheWarned = false

// focus: when the timer ends (epoch ms, 0 when none runs) and what it held meanwhile
let focusUntil = 0
let held: Held = { turns: 0, needs: 0, models: 0, cache: 0 }
let isFocusRegistered = false

// speech: one utterance at a time, and at most one waiting (a newer one replaces it)
let isSpeaking = false
let queuedSpeech: string | undefined

const isFocusing = (now: number) => cfg.focus.on && focusUntil > now

const emptyHeld = (): Held => ({ turns: 0, needs: 0, models: 0, cache: 0 })

// ---------- engine helpers (each takes $, so each is a plain function declared here) ----------

async function detectPlatform($: EngineInterface): Promise<Platform> {
  try {
    const info = await $.session.info()
    const p = platformOf(info.platform, undefined)

    if (p !== 'unknown') return p
  } catch {
    // ask the machine instead
  }

  try {
    return platformOf(undefined, (await $.session.machine()).sysname)
  } catch {
    return 'unknown'
  }
}

// Shows what the status line should show now, only when that changed.
function refreshStatus($: EngineInterface) {
  const text = statusText(Date.now(), {
    focusUntil: cfg.focus.on ? focusUntil : 0,
    cacheUntil: cfg.cacheTimer.on ? cacheUntil : 0,
  })

  if (text === shown) return
  shown = text

  try {
    $.ui.status(text)
  } catch {
    // nothing to draw on
  }
}

function toast($: EngineInterface, text: string, timeoutMs?: number) {
  try {
    $.ui.toast(text, timeoutMs === undefined ? undefined : { timeoutMs })
  } catch {
    // nothing to draw on
  }
}

// A native notification; where none can be sent, a toast in its place.
async function notifyOrToast($: EngineInterface, text: string) {
  try {
    const sent = await $.ui.notify(text, { title: TITLE })

    if (sent.isSent) return
  } catch {
    // fall back to the toast
  }

  toast($, text, 8000)
}

// A native notification beside a toast already shown; nothing more when it can't be sent.
async function notifyOnly($: EngineInterface, text: string) {
  try {
    await $.ui.notify(text, { title: TITLE })
  } catch {
    // the toast said it
  }
}

// Runs a host program quietly; true when it ran and exited 0. Never throws.
async function runQuiet($: EngineInterface, argv: string[], init?: ProcessRunInit): Promise<boolean> {
  try {
    const r = await $.process.run(argv, { timeoutMs: 20000, ...init })

    return r.exitCode === 0
  } catch {
    return false
  }
}

// Plays one of the pack's sounds. The engine's player only exists on macOS (afplay): a Windows or
// Linux terminal resolves without a sound, which can't be told from a played one, so there the
// mod plays the file with the system's own player.
async function playSound($: EngineInterface, event: SoundEvent) {
  const asset = soundAsset(packOf(cfg), event)
  const file = `${$.plugin.root.replace(/\\/g, '/').replace(/\/+$/, '')}/${asset}`

  try {
    if (platform === 'windows') {
      await runQuiet($, ['powershell', '-NoProfile', '-NonInteractive', '-Command', psPlayCommand(file)])
    } else if (platform === 'linux' || platform === 'wsl') {
      if (!(await runQuiet($, ['paplay', file]))) await runQuiet($, ['aplay', '-q', file])
    } else {
      try {
        await $.audio.play({ asset })
      } catch {
        if (platform === 'macos') await runQuiet($, ['afplay', file])
      }
    }
  } catch {
    // a sound is never worth an error
  }
}

// A needs-you alert: a notification and a sound, as the person chose; one per five seconds.
async function fireAlert($: EngineInterface, text: string, event: SoundEvent) {
  const now = Date.now()

  if (!canAlert(now, lastAlertAt)) return
  lastAlertAt = now

  const jobs: Promise<unknown>[] = []

  if (cfg.needsYou.notify) jobs.push(notifyOrToast($, text))
  if (cfg.needsYou.sound) jobs.push(playSound($, event))
  await Promise.allSettled(jobs)
}

async function sayNow($: EngineInterface, text: string) {
  try {
    await $.audio.speak(text)

    return
  } catch {
    // no synthesizer in the engine here: the system's own
  }

  if (platform === 'windows') {
    await runQuiet($, ['powershell', '-NoProfile', '-NonInteractive', '-Command', PS_SPEAK_COMMAND], {
      stdin: text,
      timeoutMs: 180000,
    })
  } else if (platform === 'linux' || platform === 'wsl') {
    if (!(await runQuiet($, ['spd-say', '-w', '-e'], { stdin: text, timeoutMs: 180000 }))) {
      await runQuiet($, ['espeak', '--stdin'], { stdin: text, timeoutMs: 180000 })
    }
  }
}

async function speakQueue($: EngineInterface, first: string) {
  isSpeaking = true
  let text: string | undefined = first

  try {
    while (text !== undefined) {
      await sayNow($, text)
      text = cfg.speak.on ? queuedSpeech : undefined
      queuedSpeech = undefined
    }
  } catch {
    // never out of a hook
  } finally {
    isSpeaking = false
  }
}

function speak($: EngineInterface, text: string) {
  if (isSpeaking) {
    queuedSpeech = text // replaces one still waiting

    return
  }

  void speakQueue($, text)
}

async function registerFocus($: EngineInterface) {
  if (isFocusRegistered) return

  try {
    await $.command.register({
      name: 'focus-timer',
      description: 'Start a focus timer that holds alerts',
      argumentHint: '[minutes|off]',
    })
    isFocusRegistered = true
  } catch {
    // tried again when the settings change
  }
}

// The settings changed (or were read for the first time).
async function applyLive($: EngineInterface, live: Record<string, unknown>) {
  cfg = readSettings(live)

  if (cfg.focus.on) await registerFocus($)
  else if (focusUntil > 0) {
    focusUntil = 0
    held = emptyHeld()
  }

  if (!cfg.cacheTimer.on) {
    cacheUntil = 0
    isCacheWarned = false
  }

  if (!cfg.speak.on) queuedSpeech = undefined
  refreshStatus($)
}

// The focus timer ran out: one sound, one toast, one notification.
function finishFocus($: EngineInterface) {
  const text = focusSummary(held)

  focusUntil = 0
  held = emptyHeld()
  refreshStatus($)
  toast($, text, 10000)
  void playSound($, 'focus')
  void notifyOnly($, text)
}

async function tick($: EngineInterface, state: LiveState) {
  if (isTicking) return
  isTicking = true

  try {
    ticks++

    if (ticks % 2 === 0) {
      const changed = await pollLive($, state)

      if (changed !== undefined) await applyLive($, changed)
    }

    const now = Date.now()

    if (focusUntil > 0 && now >= focusUntil) {
      if (cfg.focus.on) finishFocus($)
      else focusUntil = 0
    }

    if (cfg.cacheTimer.on && cacheWarnDue(now, cacheUntil, cfg.cacheTimer.warn, cfg.cacheTimer.ttl, isCacheWarned)) {
      isCacheWarned = true

      if (isFocusing(now)) held.cache++
      else toast($, cacheWarnText(cacheUntil - now), 8000)
    }

    refreshStatus($)
  } catch {
    // the next tick tries again
  } finally {
    isTicking = false
  }
}

// A turn ended. The main loop's alone counts; a subagent's end is not the person's business.
function onTurn($: EngineInterface, e: TurnCompleteInput) {
  if (e.agentId !== undefined) return
  const now = Date.now()
  const focusing = isFocusing(now)
  const model = e.usage?.model

  if (typeof model === 'string' && model !== '') {
    if (cfg.modelSwitch.on && prevModel !== undefined && prevModel !== model) {
      if (focusing) held.models++
      else {
        const text = `Model changed: ${prevModel} → ${model}`

        toast($, text, 8000)
        if (cfg.needsYou.on && cfg.needsYou.notify) void notifyOnly($, text)
      }
    }

    prevModel = model
  }

  // the cache was written by this turn's requests, an interrupted turn's too
  if (cfg.cacheTimer.on && (e.usage !== undefined || !e.isAborted)) {
    cacheUntil = now + ttlSeconds(cfg.cacheTimer.ttl) * 1000
    isCacheWarned = false
    refreshStatus($)
  }

  if (e.isAborted) return
  if (focusing) held.turns++

  if (cfg.needsYou.on && e.durationMs >= cfg.needsYou.after * 1000 && !focusing) {
    void fireAlert($, `Claude finished after ${fmtDuration(e.durationMs)}.`, 'done')
  }

  if (cfg.speak.on && e.durationMs >= cfg.speak.after * 1000) {
    const text = cleanForSpeech(e.answer, cfg.speak.maxChars)

    if (text !== '') speak($, text)
  }
}

function onAsk($: EngineInterface, tool: string, input: unknown) {
  if (isFocusing(Date.now())) {
    held.needs++

    return
  }

  void fireAlert($, `Claude needs your permission: ${describeAsk(tool, input)}`, 'needs')
}

// A new prompt: the cache is about to be read again, so the countdown stops.
function stopCache($: EngineInterface) {
  if (cacheUntil === 0) return
  cacheUntil = 0
  isCacheWarned = false
  refreshStatus($)
}

function focusCommand($: EngineInterface, args: string): string {
  if (!cfg.focus.on) return 'Focus mode is off. Turn it on in Blush, under Alerts.'
  const now = Date.now()
  const running = focusUntil > now
  const asked = parseFocusArgs(args)
  let text: string

  if (asked.kind === 'bad') return 'Usage: /focus-timer [minutes|off], for example /focus-timer 25'

  if (asked.kind === 'off') {
    if (!running) return 'No focus timer is running.'
    text = `Focus ended early. ${meanwhile(held)}`
    focusUntil = 0
    held = emptyHeld()
  } else if (asked.kind === 'show' && running) {
    const left = Math.ceil((focusUntil - now) / 60000)

    return `Focus: ${left}m left. Alerts wait until then; /focus-timer off ends it now.`
  } else {
    const minutes = asked.kind === 'start' ? asked.minutes : cfg.focus.minutes

    focusUntil = now + minutes * 60000

    if (running) text = `Focus timer set to ${minutes} minutes from now.`
    else {
      held = emptyHeld()
      text = `Focus for ${minutes} minutes. Alerts wait until then; /focus-timer off ends it early.`
    }
  }

  refreshStatus($)

  return text
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      ticker?.cancel()
      ticker = undefined
      prevModel = undefined
      cacheUntil = 0
      isCacheWarned = false
      focusUntil = 0
      held = emptyHeld()
      queuedSpeech = undefined
      platform = await detectPlatform($)

      const state = await liveState($)
      const live = await pollLive($, state)

      await applyLive($, live ?? {})

      // live settings every 2 s, the countdowns every second (the line itself moves every 5 s)
      ticker = $.clock.every(1000, () => {
        void tick($, state)
      })
    } catch {
      // the mod stays quiet rather than break the session
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    try {
      onTurn($, e)
    } catch {
      // never out of a hook
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // Observes the permission verdict and never changes it.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)

    try {
      // a real call (not a query) that a person will be asked about
      if (
        verdict.decision === 'ask' &&
        cfg.needsYou.on &&
        cfg.needsYou.permission &&
        e.tool_use_id !== undefined &&
        e.approver !== undefined
      ) {
        onAsk($, e.tool, e.input)
      }
    } catch {
      // the verdict goes on untouched
    }

    return verdict
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    try {
      if (e.command === undefined) stopCache($)
    } catch {
      // never out of a hook
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    try {
      if (e.agentId === undefined) stopCache($)
    } catch {
      // never out of a hook
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'focus-timer' }, async ($, e) => ({ text: focusCommand($, e.args) })).catch(() => ({
    text: 'The focus timer hit a problem; try /focus-timer again.',
  }))
}
