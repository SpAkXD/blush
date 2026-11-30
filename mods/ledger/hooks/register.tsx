import type { Register } from 'claude-code'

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
  DAY_PREFIX, addDays, addToDay, anyOn, budgetDue, budgetMark, costDelta, crossed, dateKey, diaryDate, diaryEntry,
  diaryText, fmtDuration, fmtUsd, isApology, isCorrection, ledgerLines, noteActivity, readSettings, relPath, staleDayKeys,
  summarize, thinkGap, timesheetCsv, trimDiary, trimSessions, weekDays, weekStart,
} from './logic.js'

// What your sessions cost and how long you worked, kept in this mod's store (one JSON file shared
// by every session). Four features, each off until the person turns it on in Blush; with all off
// the hooks below pass straight through: no command, no pane, no toast, no store write.
//
// Store keys: `day:YYYY-MM-DD` (the day's totals and per-project totals), `sessions` (each
// session's last cost reading), `diary` (entries, newest last), `alerts` (which budget and
// milestone toasts were shown), `streak` (continuous activity, for the break nudge). Every write
// re-reads its key first, because other sessions write the same store.

const PANE = 'ledger'
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

let settings = readSettings({})
// spend turned on mid-session: the session's next cost reading is a starting point, not new spend
let isCostBaseline = false
const registered = new Set<string>()
let isPaneOpen = false
let tidiedOn = ''
// the end of this session's last main turn while the person has the keys; 0 while a turn runs
let lastTurnEnd = 0
let prompt = ''
const changed = new Set<string>()

// One store write at a time in this session, so two hooks never read-modify-write the same key at once.
let chain: Promise<unknown> = Promise.resolve()

function queue(task: () => Promise<unknown>): Promise<unknown> {
  const run = chain.then(task).catch(() => undefined)

  chain = run

  return run
}

const showLedger = () => settings.spend.on || settings.time.on || settings.apologies.on

function apply(live: Record<string, unknown>) {
  const before = settings.spend.on

  settings = readSettings(live)
  if (!before && settings.spend.on) isCostBaseline = true
}

// Registers the commands of the features that are on (a command can't be taken back in a session:
// one whose feature was turned off says so when run).
// Each name is written out (not looped over), so `claude plugin validate` sees the module answers
// its own commands.
async function syncCommands($: LiveEngine) {
  try {
    if (showLedger() && !registered.has('ledger')) {
      await $.command.register({ name: 'ledger', description: 'Ledger: spend, active time and counts for today and this week' })
      registered.add('ledger')
    }

    if (settings.time.on && !registered.has('timesheet')) {
      await $.command.register({ name: 'timesheet', description: 'Ledger: write the last 30 days of active time and cost as a CSV' })
      registered.add('timesheet')
    }

    if (settings.diary.on && !registered.has('diary')) {
      await $.command.register({ name: 'diary', description: "Ledger: a day's turns and the files they changed", argumentHint: '[yesterday|YYYY-MM-DD]' })
      registered.add('diary')
    }
  } catch {
    // tried again at the next settings change
  }
}

async function now($: LiveEngine): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

async function readDays($: LiveEngine, keys: string[]): Promise<Record<string, unknown>> {
  const days: Record<string, unknown> = {}

  for (const k of keys) days[k] = await $.store.get(DAY_PREFIX + k)

  return days
}

// Read-modify-write of one day; drops days and diary entries past keeping, once a day per session.
async function updateDay($: LiveEngine, today: string, project: string, add: { usd?: number; ms?: number; apol?: number; corr?: number }) {
  const key = DAY_PREFIX + today
  const day = addToDay(await $.store.get(key), project, add)

  await $.store.set(key, day)
  if (tidiedOn !== today) await tidy($, today)
  if (isPaneOpen) $.ui.invalidate('ui.render')

  return day
}

async function tidy($: LiveEngine, today: string) {
  tidiedOn = today

  try {
    for (const k of staleDayKeys(await $.store.keys(), today)) await $.store.delete(k)
    const diary = await $.store.get('diary')

    if (Array.isArray(diary)) {
      const kept = trimDiary(diary, today)

      if (kept.length !== diary.length) await $.store.set('diary', kept)
    }
  } catch {
    // tried again tomorrow
  }
}

async function readAlerts($: LiveEngine): Promise<Record<string, string>> {
  const a = await $.store.get('alerts')

  return a !== null && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, string>) : {}
}

async function recordCost($: LiveEngine, usd: number) {
  const at = await now($)
  const id = await $.session.id()
  const sessions = trimSessions(await $.store.get('sessions'), at)
  const last = sessions[id]?.usd
  const delta = isCostBaseline && last === undefined ? 0 : costDelta(last, usd)

  isCostBaseline = false
  if (last === usd) return
  sessions[id] = { usd, at }
  await $.store.set('sessions', sessions)
  if (!(delta > 0)) return

  const today = dateKey(at)

  await updateDay($, today, await $.session.root(), { usd: delta })
  await checkBudgets($, today)
}

async function checkBudgets($: LiveEngine, today: string) {
  const { daily, weekly } = settings.spend

  if (daily <= 0 && weekly <= 0) return
  const s = summarize(await readDays($, weekDays(today)), today)
  const alerts = await readAlerts($)
  const week = weekStart(today)
  let isChanged = false

  if (budgetDue(alerts.daily, today, daily, s.today.usd)) {
    $.ui.toast(`Today's Claude spend passed ${fmtUsd(daily)} (estimate)`, { timeoutMs: 8000 })
    alerts.daily = budgetMark(today, daily)
    isChanged = true
  }

  if (budgetDue(alerts.weekly, week, weekly, s.week.usd)) {
    $.ui.toast(`This week's Claude spend passed ${fmtUsd(weekly)} (estimate)`, { timeoutMs: 8000 })
    alerts.weekly = budgetMark(week, weekly)
    isChanged = true
  }

  if (isChanged) await $.store.set('alerts', { ...(await readAlerts($)), daily: alerts.daily, weekly: alerts.weekly })
}

// Continuous activity across sessions; a toast once it runs past the break setting.
async function noteStreak($: LiveEngine, from: number, to: number) {
  const breakMs = settings.time.breakAfter * 60000

  if (breakMs <= 0) return
  const { streak, nudge } = noteActivity(await $.store.get('streak'), from, to, breakMs)

  await $.store.set('streak', streak)
  if (nudge !== undefined) $.ui.toast(`You've been at it for ${fmtDuration(nudge)} – a short break helps`, { timeoutMs: 10000 })
}

async function checkMilestone($: LiveEngine, today: string) {
  const s = summarize(await readDays($, weekDays(today)), today)
  const m = crossed(s.week.apol - 1, s.week.apol)

  if (m === undefined) return
  const alerts = await readAlerts($)
  const mark = `${weekStart(today)}@${m}`

  if (alerts.apol === mark) return
  await $.store.set('alerts', { ...alerts, apol: mark })
  $.ui.toast(`Claude has said you're right ${m} times this week`)
}

async function onTurnEnd($: LiveEngine, durationMs: number, answer: string) {
  const at = await now($)
  const today = dateKey(at)
  const root = await $.session.root()
  const isSorry = settings.apologies.on && isApology(answer)

  if (settings.time.on || isSorry) {
    await updateDay($, today, root, { ms: settings.time.on ? durationMs : 0, apol: isSorry ? 1 : 0 })
  }

  if (settings.time.on) {
    lastTurnEnd = at
    await noteStreak($, at - durationMs, at)
  }

  if (isSorry) await checkMilestone($, today)

  if (settings.diary.on && changed.size > 0) {
    const files = [...changed].map(f => relPath(root, f))
    const diary = await $.store.get('diary')

    await $.store.set('diary', trimDiary([...(Array.isArray(diary) ? diary : []), diaryEntry(at, root, prompt, files)], today))
  }
}

async function onPrompt($: LiveEngine, text: string, isCommand: boolean) {
  const at = await now($)
  const today = dateKey(at)
  const gap = settings.time.on ? thinkGap(lastTurnEnd, at) : 0
  const isFix = settings.apologies.on && !isCommand && isCorrection(text)

  // a prompt starts a turn, whose own length counts; a command leaves the person at the keys
  lastTurnEnd = isCommand ? at : 0
  if (gap > 0 || isFix) await updateDay($, today, await $.session.root(), { ms: gap, corr: isFix ? 1 : 0 })
  if (settings.time.on) await noteStreak($, at, at)
}

async function ledgerText($: LiveEngine): Promise<string[]> {
  const today = dateKey(await now($))
  const s = summarize(await readDays($, weekDays(today)), today)

  return ledgerLines(s, { spend: settings.spend.on, time: settings.time.on, apologies: settings.apologies.on })
}

async function writeTimesheet($: LiveEngine): Promise<string> {
  const today = dateKey(await now($))
  const keys = Array.from({ length: 30 }, (_, i) => addDays(today, -i))
  const csv = timesheetCsv(await readDays($, keys), today, 30)
  const rows = csv.trim().split('\r\n').length - 1
  const root = (await $.session.root()).replace(/[\\/]+$/, '')
  const path = `${root}/blush-timesheet.csv`

  try {
    await $.fs.write(path, csv)

    return `Wrote ${rows} row${rows === 1 ? '' : 's'} (the last 30 days, date, project, active minutes, cost USD) to ${path}`
  } catch (err) {
    return `Could not write ${path} (${err instanceof Error ? err.message : String(err)}). The CSV:\n\n${csv}`
  }
}

const OFF = (what: string, command: string) => `${what} is off. Turn it on in Blush to use /${command}.`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) apply(live)
    isCostBaseline = false // a session that starts with spend on counts from its first request
    await syncCommands($)

    $.clock.every(2000, async () => {
      const changedLive = await pollLive($, state)

      if (changedLive === undefined) return
      apply(changedLive)
      await syncCommands($)
      if (isPaneOpen) $.ui.invalidate('ui.render')
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const usd = e.cost?.usd

    if (settings.spend.on && typeof usd === 'number') await queue(() => recordCost($, usd))

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta || !anyOn(settings)) return next(e)
    const isCommand = e.command !== undefined

    if (settings.diary.on && !isCommand) prompt = e.text
    if (settings.time.on || settings.apologies.on) await queue(() => onPrompt($, e.text, isCommand))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const result = await next(e)

    if (!settings.diary.on || !EDIT_TOOLS.has(String(e.tool))) return result
    if ('deny' in result && result.deny !== undefined) return result
    if (result.isError === true) return result
    const args = e as unknown as Record<string, unknown>
    const path = typeof args.file_path === 'string' ? args.file_path : args.notebook_path

    if (typeof path === 'string' && path !== '') changed.add(path)

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    if (anyOn(settings)) await queue(() => onTurnEnd($, e.durationMs, e.answer))
    changed.clear()

    return next(e)
  })

  on('command.run', { command: 'ledger' }, async $ => {
    if (!showLedger()) return { text: OFF('The ledger', 'ledger') }
    const lines = await ledgerText($)

    try {
      await $.ui.open({ id: PANE, title: 'Ledger' })
      isPaneOpen = true
    } catch {
      // the text below still shows
    }

    return { text: lines.join('\n') }
  })

  on('command.run', { command: 'timesheet' }, async $ => {
    if (!settings.time.on) return { text: OFF('The time tracker', 'timesheet') }

    return { text: await writeTimesheet($) }
  })

  on('command.run', { command: 'diary' }, async ($, e) => {
    if (!settings.diary.on) return { text: OFF('The session diary', 'diary') }
    const today = dateKey(await now($))
    const date = diaryDate(e.args, today)

    if (date === undefined) return { text: 'Usage: /diary [yesterday|YYYY-MM-DD]' }

    return { text: diaryText(trimDiary(await $.store.get('diary'), today), date) }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)

    if (!showLedger()) return <Text dimColor>The ledger is off. Turn spend, time or the counter on in Blush.</Text>
    const lines = await ledgerText($)

    return (
      <Box flexDirection="column">
        {lines.map(line => (line.startsWith('Costs are estimates') ? <Text dimColor>{line}</Text> : line.endsWith(':') ? <Text bold>{line}</Text> : <Text>{line}</Text>))}
      </Box>
    )
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    isPaneOpen = false

    return next(e)
  }).catch(($, e, next) => next(e))
}
