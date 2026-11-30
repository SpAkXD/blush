import type { Register } from 'claude-code'

import type { Settings } from './logic.js'
import {
  HANDOFF_FILE,
  addChanged,
  bandText,
  buildHandoff,
  changedPath,
  colorFor,
  extraSections,
  isFresh,
  joinPath,
  keepHidden,
  levelFor,
  readSettings,
  relPath,
  shouldWarn,
  userPrompts,
} from './logic.js'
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

// What the person turned on in Blush: everything off until the settings file says otherwise.
let settings: Settings = readSettings({})
// The context window's fill (undefined until a response reports one, and again after a compaction)
let percent: number | undefined
// The highest warning level the fill has reached (0: none), and the level "Hide" was pressed at
let level = 0
let hidden = 0
// What the band showed last, so a redraw is asked only when it changes
let shown = ''
// HANDOFF.md from the last session, read at the start when loading it is on
let handoffText: string | undefined
// Files Edit, Write, MultiEdit and NotebookEdit changed this session, oldest first
let changed: string[] = []
let isRegistered = false

function isWarning() {
  return settings.warnOn && percent !== undefined && shouldWarn(level, hidden)
}

function redraw($: LiveEngine) {
  const now = isWarning() ? `${level}:${Math.round(percent ?? 0)}` : ''

  if (now === shown) return
  shown = now
  $.ui.invalidate('ui.render')
}

function setFill($: LiveEngine, fill: number | undefined) {
  percent = typeof fill === 'number' && Number.isFinite(fill) ? fill : undefined
  level = levelFor(percent, settings.levels)
  hidden = keepHidden(hidden, level)
  redraw($)
}

async function readFill($: LiveEngine) {
  try {
    const usage = await $.session.usage()

    setFill($, usage.context.percent)
  } catch {
    // no reading yet: the next session.measure brings one
  }
}

// /handoff exists only once the warning is on (a command can't be taken back mid-session: turned
// off again, it says how to turn it on).
async function registerCommand($: LiveEngine) {
  if (isRegistered) return
  isRegistered = true

  try {
    await $.command.register({
      name: 'handoff',
      description: 'Save HANDOFF.md: your last prompts and the files changed, for the next session',
    })
  } catch {
    isRegistered = false
  }
}

async function apply($: LiveEngine, live: Record<string, unknown>) {
  const wasOn = settings.warnOn

  settings = readSettings(live)

  if (settings.warnOn) {
    await registerCommand($)
    if (!wasOn) await readFill($)
  }

  level = levelFor(percent, settings.levels)
  hidden = keepHidden(hidden, level)
  redraw($)
}

// HANDOFF.md from the last session, when it is in the session root and under 7 days old.
async function loadHandoff($: LiveEngine) {
  try {
    const path = joinPath(await $.session.root(), HANDOFF_FILE)
    const stat = await $.fs.stat(path)

    if (stat.kind !== 'file' || !isFresh(stat.mtimeMs, Date.now())) return
    const text = await $.fs.read(path)

    if (typeof text !== 'string' || text.trim() === '') return
    handoffText = text
    $.ui.toast('Loaded HANDOFF.md from your last session')
  } catch {
    // no HANDOFF.md, or it can't be read: nothing to load
  }
}

// Writes HANDOFF.md in the session root. No model call.
async function saveHandoff($: LiveEngine): Promise<{ path: string; text: string; error?: string; prompts: number }> {
  const root = await $.session.root()
  let prompts: string[] = []

  try {
    const found = await $.session.messages({ last: 40 })

    prompts = Array.isArray(found) ? userPrompts(found) : []
  } catch {
    // the prompts are left out; the files still go in
  }

  const files = changed.map(p => relPath(root, p))
  const text = buildHandoff({ date: new Date(), prompts, files })
  const path = joinPath(root, HANDOFF_FILE)

  try {
    await $.fs.write(path, text)

    return { path, text, prompts: prompts.length }
  } catch (err) {
    return { path, text, prompts: prompts.length, error: err instanceof Error ? err.message : String(err) }
  }
}

async function handOffNow($: LiveEngine) {
  const saved = await saveHandoff($)

  $.ui.toast(saved.error === undefined ? 'Saved HANDOFF.md for your next session' : `Could not write HANDOFF.md: ${saved.error}`)
}

async function compactNow($: LiveEngine) {
  try {
    await $.command.run({ command: 'compact' })
  } catch (err) {
    $.ui.toast(`Could not start /compact: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function hideNow($: LiveEngine) {
  hidden = level
  redraw($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) await apply($, live)
    if (settings.warnOn) {
      await readFill($)
      if (settings.loadHandoff) await loadHandoff($)
    }

    $.clock.every(2000, async () => {
      const update = await pollLive($, state)

      if (update !== undefined) await apply($, update)
    })

    return next(e)
  })

  on('session.measure', ($, e, next) => {
    if (settings.warnOn) setFill($, e.context.percent)

    return next(e)
  })

  // the files this session changed, for HANDOFF.md
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)

    if (settings.warnOn && ran.deny === undefined && ran.isError !== true) {
      const path = changedPath(String(e.tool), e)

      if (path !== undefined) changed = addChanged(changed, path)
    }

    return ran
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'handoff' }, async $ => {
    if (!settings.warnOn) {
      return { text: 'Turn on "Context warning and handoff" in Blush to use /handoff.' }
    }

    const saved = await saveHandoff($)

    if (saved.error !== undefined) {
      return {
        text: `Could not write ${saved.path} (${saved.error}). Here is the handoff to save yourself:\n\n${saved.text}`,
      }
    }

    return {
      text: `Wrote ${saved.path}: ${saved.prompts} recent prompts and ${changed.length} changed files. The next session loads it when "Load HANDOFF.md" is on, or ask Claude to read it.`,
    }
  })

  // the pinned rules, and last session's HANDOFF.md, in the system prompt (so compaction keeps them)
  on('prompt.compose', async ($, e, next) => {
    const extra = extraSections(settings, handoffText)

    if (extra.length === 0) return next(e)
    const ids = new Set(extra.map(s => s.id))
    const r = await next(e)

    return { sections: [...r.sections.filter(s => !ids.has(s.id)), ...extra] }
  })

  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (e.props.hasSurvey || !isWarning() || percent === undefined) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="row">
        <Text color={colorFor(level, settings.levels)}>{bandText(percent)} </Text>
        <Button key="compact" label="Compact" variant="primary" onPress={() => compactNow($)} />
        <Text> </Text>
        <Button key="handoff" label="Hand off" onPress={() => handOffNow($)} />
        <Text> </Text>
        <Button key="hide" label="Hide" dimColor onPress={() => hideNow($)} />
      </Box>
    )
  })
}
