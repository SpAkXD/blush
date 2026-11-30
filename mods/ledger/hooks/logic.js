// Pure helpers for the ledger mod: settings, dates, sums, text and CSV. No `$` here (see
// tools/check-dollar.mjs); register.tsx does the reading and writing. Tested by tests/logic.test.mjs.

export const MINUTE = 60000
// a gap between a turn's end and the next prompt shorter than this counts as the person's work
export const THINK_MS = 5 * MINUTE
// a gap at least this long is a break: the continuous-activity clock starts again
export const BREAK_GAP_MS = 10 * MINUTE
export const KEEP_DAYS = 60
export const DIARY_CAP = 300
export const MILESTONES = [10, 25, 50, 100]

const num = (v, min, max, dflt) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : dflt

  return Math.min(max, Math.max(min, n))
}

const obj = v => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {})

// The Blush manager's file, { features: { spend: { on, daily, weekly }, ... } }; anything missing is
// the features.json default, and every feature is off unless `on` is exactly true.
export function readSettings(live) {
  const f = obj(obj(live).features)
  const spend = obj(f.spend)
  const time = obj(f.time)

  return {
    spend: { on: spend.on === true, daily: num(spend.daily, 0, 10000, 0), weekly: num(spend.weekly, 0, 50000, 0) },
    time: { on: time.on === true, breakAfter: num(time.breakAfter, 0, 480, 90) },
    diary: { on: obj(f.diary).on === true },
    apologies: { on: obj(f.apologies).on === true },
  }
}

export const anyOn = s => s.spend.on || s.time.on || s.diary.on || s.apologies.on

// ----- dates (local time) -----

const pad = n => String(n).padStart(2, '0')

export function dateKey(ms) {
  const d = new Date(ms)

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const fromKey = key => {
  const [y, m, d] = key.split('-').map(Number)

  return new Date(y, m - 1, d, 12)
}

export function addDays(key, n) {
  const d = fromKey(key)

  d.setDate(d.getDate() + n)

  return dateKey(d.getTime())
}

// The Monday of the week (Mon-Sun) holding `key`.
export function weekStart(key) {
  const day = fromKey(key).getDay() // 0 Sunday

  return addDays(key, -((day + 6) % 7))
}

export const weekDays = key => Array.from({ length: 7 }, (_, i) => addDays(weekStart(key), i))

export const isDateKey = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && dateKey(fromKey(s).getTime()) === s

export const hhmm = ms => {
  const d = new Date(ms)

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ----- the day record: { usd, ms, apol, corr, p: { [project]: { usd, ms } } } -----

export const DAY_PREFIX = 'day:'

export function asDay(v) {
  const d = obj(v)
  const p = {}

  for (const [k, x] of Object.entries(obj(d.p))) {
    const r = obj(x)

    p[k] = { usd: num(r.usd, 0, 1e9, 0), ms: num(r.ms, 0, 1e12, 0) }
  }

  return { usd: num(d.usd, 0, 1e9, 0), ms: num(d.ms, 0, 1e12, 0), apol: num(d.apol, 0, 1e9, 0), corr: num(d.corr, 0, 1e9, 0), p }
}

const round6 = x => Math.round(x * 1e6) / 1e6

// Adds { usd, ms, apol, corr } (each optional) to a day; usd and ms go to the project too.
export function addToDay(day, project, add) {
  const d = asDay(day)
  const usd = add.usd ?? 0
  const ms = add.ms ?? 0

  d.usd = round6(d.usd + usd)
  d.ms = Math.round(d.ms + ms)
  d.apol += add.apol ?? 0
  d.corr += add.corr ?? 0

  if (project && (usd > 0 || ms > 0)) {
    const p = d.p[project] ?? { usd: 0, ms: 0 }

    d.p[project] = { usd: round6(p.usd + usd), ms: Math.round(p.ms + ms) }
  }

  return d
}

// What a session's cumulative cost added since the last reading. A total below the last one
// (a counter that started again) counts from zero.
export function costDelta(last, usd) {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) return 0
  if (typeof last !== 'number' || !Number.isFinite(last)) return usd

  return usd < last ? usd : usd - last
}

// The person's gap between a turn's end and the next prompt, when short enough to be work.
export function thinkGap(lastEnd, now) {
  if (!(lastEnd > 0)) return 0
  const gap = now - lastEnd

  return gap > 0 && gap < THINK_MS ? gap : 0
}

// Continuous activity across sessions: { start, last }. An activity from `from` to `to`; a gap of
// BREAK_GAP_MS or more before it starts the clock again. Returns the new streak and, when it ran
// past `breakMs`, `nudge` (how long it ran) with the clock started again.
export function noteActivity(streak, from, to, breakMs) {
  const s = obj(streak)
  let start = typeof s.start === 'number' ? s.start : from
  let last = typeof s.last === 'number' ? s.last : from

  if (from - last >= BREAK_GAP_MS) start = from
  last = Math.max(last, to)
  start = Math.min(start, from)

  if (breakMs > 0 && last - start >= breakMs) return { streak: { start: last, last }, nudge: last - start }

  return { streak: { start, last }, nudge: undefined }
}

// ----- apologies -----

const APOLOGY = /\b(you(?:'|’)?re|you are) (absolutely |completely |totally |quite )?right\b|\bI apologi[sz]e\b|\bmy (mistake|bad)\b|\bsorry about that\b/i
const CORRECTION = /^(no,|no\.|nope\b|wrong\b|that(?:'|’)?s not\b|that is not\b|actually,|you didn(?:'|’)?t\b|you did not\b)/i

export const isApology = answer => typeof answer === 'string' && APOLOGY.test(answer)
export const isCorrection = text => typeof text === 'string' && CORRECTION.test(text.trim())

// The highest milestone passed by going from `before` to `after`, or undefined.
export function crossed(before, after, marks = MILESTONES) {
  let hit

  for (const m of marks) if (before < m && after >= m) hit = m

  return hit
}

// A budget alert is due once per period and budget: `sent` is what the alerts record holds.
export const budgetDue = (sent, period, budget, total) => budget > 0 && total >= budget && sent !== `${period}@${budget}`
export const budgetMark = (period, budget) => `${period}@${budget}`

// ----- formatting -----

export const fmtUsd = usd => `$${(Math.round((usd ?? 0) * 100) / 100).toFixed(2)}`

export function fmtDuration(ms) {
  const minutes = Math.floor((ms ?? 0) / MINUTE)
  const h = Math.floor(minutes / 60)

  return h > 0 ? `${h}h ${pad(minutes % 60)}m` : `${minutes}m`
}

export function projectName(root) {
  const parts = String(root ?? '').replace(/\\/g, '/').replace(/\/+$/, '').split('/')

  return parts[parts.length - 1] || String(root ?? '') || '(no folder)'
}

const slash = p => String(p).replace(/\\/g, '/').replace(/\/+$/, '')

// A changed file relative to the project root, or as given when outside it.
export function relPath(root, file) {
  const f = slash(file)
  const r = slash(root ?? '')

  if (r === '') return f
  const isWin = /^[A-Za-z]:/.test(r)
  const head = f.slice(0, r.length + 1)

  if ((isWin ? head.toLowerCase() : head) === (isWin ? r.toLowerCase() : r) + '/') return f.slice(r.length + 1)

  return f
}

// ----- summaries -----

const sum = (days, keys) => {
  const t = { usd: 0, ms: 0, apol: 0, corr: 0 }

  for (const k of keys) {
    const d = asDay(days[k])

    t.usd += d.usd
    t.ms += d.ms
    t.apol += d.apol
    t.corr += d.corr
  }

  return t
}

// days: { 'YYYY-MM-DD': day }. Today, this week (Mon-Sun) and the week's top projects.
export function summarize(days, today, top = 5) {
  const week = weekDays(today)
  const projects = {}

  for (const k of week) {
    for (const [p, v] of Object.entries(asDay(days[k]).p)) {
      const t = projects[p] ?? { usd: 0, ms: 0 }

      projects[p] = { usd: t.usd + v.usd, ms: t.ms + v.ms }
    }
  }

  const list = Object.entries(projects)
    .map(([project, v]) => ({ project, ...v }))
    .sort((a, b) => b.usd - a.usd || b.ms - a.ms)
    .slice(0, top)

  return { today: sum(days, [today]), week: sum(days, week), top: list }
}

// The /ledger text: only what the person turned on.
export function ledgerLines(s, show) {
  const part = t => {
    const bits = []

    if (show.spend) bits.push(fmtUsd(t.usd))
    if (show.time) bits.push(`${fmtDuration(t.ms)} active`)

    return bits.join(' · ')
  }

  const lines = []

  if (show.spend || show.time) {
    lines.push(`Today:     ${part(s.today)}`)
    lines.push(`This week: ${part(s.week)}`)

    if (s.top.length > 0) {
      lines.push('Top projects this week:')

      for (const p of s.top) lines.push(`  ${projectName(p.project)}  ${part(p)}`)
    } else {
      lines.push('No project activity recorded this week yet.')
    }
  }

  if (show.apologies) {
    lines.push(`"You're right" this week: ${s.week.apol} (today ${s.today.apol}) · your corrections: ${s.week.corr} (today ${s.today.corr})`)
  }

  if (show.spend) lines.push('Costs are estimates at API prices, not your bill.')

  return lines
}

const csvCell = v => {
  const s = String(v)

  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// date, project, active minutes, cost USD for the last `n` days (today included), oldest first.
export function timesheetCsv(days, today, n = 30) {
  const rows = [['date', 'project', 'active_minutes', 'cost_usd']]

  for (let i = n - 1; i >= 0; i--) {
    const key = addDays(today, -i)
    const d = asDay(days[key])

    for (const p of Object.keys(d.p).sort()) {
      const v = d.p[p]

      rows.push([key, p, Math.round(v.ms / MINUTE), v.usd.toFixed(2)])
    }
  }

  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

// ----- diary -----

// The day /diary asks for: '' or 'today', 'yesterday', or YYYY-MM-DD; undefined when unreadable.
export function diaryDate(args, today) {
  const a = String(args ?? '').trim().toLowerCase()

  if (a === '' || a === 'today') return today
  if (a === 'yesterday') return addDays(today, -1)

  return isDateKey(a) ? a : undefined
}

export function diaryEntry(at, project, prompt, files) {
  return { t: at, d: dateKey(at), p: project, q: String(prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 100), f: [...new Set(files)] }
}

export function asDiary(v) {
  return (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object' && typeof x.t === 'number' && typeof x.d === 'string' && Array.isArray(x.f))
}

// Newest last; entries older than KEEP_DAYS dropped; at most DIARY_CAP kept.
export function trimDiary(list, today) {
  const oldest = addDays(today, -KEEP_DAYS)

  return asDiary(list).filter(x => x.d >= oldest).slice(-DIARY_CAP)
}

export function diaryText(list, date) {
  const entries = asDiary(list).filter(x => x.d === date).sort((a, b) => a.t - b.t)

  if (entries.length === 0) return `No diary entries for ${date}.`
  const byProject = new Map()

  for (const x of entries) {
    const k = String(x.p ?? '')

    if (!byProject.has(k)) byProject.set(k, [])
    byProject.get(k).push(x)
  }

  const lines = [`Diary for ${date}`]

  for (const [p, xs] of byProject) {
    lines.push('', `${projectName(p)}  (${p})`)

    for (const x of xs) {
      lines.push(`  ${hhmm(x.t)}  ${x.q === '' ? '(no prompt text)' : `"${x.q}"`}`)
      lines.push(`         ${x.f.join(', ')}`)
    }
  }

  return lines.join('\n')
}

// ----- keeping the store small -----

// The day keys older than KEEP_DAYS.
export function staleDayKeys(keys, today) {
  const oldest = addDays(today, -KEEP_DAYS)

  return keys.filter(k => k.startsWith(DAY_PREFIX) && k.slice(DAY_PREFIX.length) < oldest)
}

// The per-session cost readings, without the ones not touched for KEEP_DAYS.
export function trimSessions(map, now) {
  const out = {}

  for (const [id, v] of Object.entries(obj(map))) {
    const r = obj(v)

    if (typeof r.usd === 'number' && typeof r.at === 'number' && now - r.at < KEEP_DAYS * 86400000) out[id] = { usd: r.usd, at: r.at }
  }

  return out
}
