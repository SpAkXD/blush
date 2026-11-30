// Tests for the ledger mod's pure helpers (mods/ledger/hooks/logic.js). Run: node mods/ledger/tests/logic.test.mjs
import assert from 'node:assert/strict'
import {
  MINUTE, addDays, addToDay, anyOn, asDay, budgetDue, budgetMark, costDelta, crossed, dateKey, diaryDate, diaryEntry,
  diaryText, fmtDuration, fmtUsd, isApology, isCorrection, isDateKey, ledgerLines, noteActivity, projectName, readSettings,
  relPath, staleDayKeys, summarize, thinkGap, timesheetCsv, trimDiary, trimSessions, weekDays, weekStart,
} from '../hooks/logic.js'

let n = 0
const eq = (a, b, what) => {
  n++
  assert.deepEqual(a, b, what)
}
const ok = (c, what) => {
  n++
  assert.ok(c, what)
}

// settings: everything off by default, defaults filled in
const off = readSettings({})

eq(off, { spend: { on: false, daily: 0, weekly: 0 }, time: { on: false, breakAfter: 90 }, diary: { on: false }, apologies: { on: false } }, 'defaults')
eq(anyOn(off), false, 'all off')
eq(readSettings(null), off, 'null file')
eq(readSettings({ features: { spend: { on: 'yes' } } }).spend.on, false, 'only true turns on')
const on = readSettings({ features: { spend: { on: true, daily: 5, weekly: -3 }, time: { on: true, breakAfter: 9999 }, diary: { on: true }, apologies: { on: true } } })

eq(on.spend, { on: true, daily: 5, weekly: 0 }, 'spend clamps')
eq(on.time.breakAfter, 480, 'break clamps')
eq(anyOn(on), true, 'any on')

// dates
const t = new Date(2026, 10, 30, 15, 4).getTime() // Monday 30 Nov 2026

eq(dateKey(t), '2026-11-30', 'date key')
eq(addDays('2026-11-30', 1), '2026-12-01', 'next day')
eq(addDays('2026-03-01', -1), '2026-02-28', 'previous day')
eq(weekStart('2026-11-30'), '2026-11-30', 'monday is its own week start')
eq(weekStart('2026-12-06'), '2026-11-30', 'sunday belongs to the week before')
eq(weekStart('2026-12-07'), '2026-12-07', 'next monday')
eq(weekDays('2026-12-02').length, 7, 'seven days')
ok(isDateKey('2026-02-28') && !isDateKey('2026-02-30') && !isDateKey('yesterday'), 'date validation')

// cost deltas
eq(costDelta(undefined, 0.5), 0.5, 'first reading counts from zero')
eq(costDelta(0.5, 0.75), 0.25, 'delta')
eq(costDelta(0.75, 0.1), 0.1, 'counter reset counts from zero')
eq(costDelta(0.5, NaN), 0, 'bad value')

// day records
let d = addToDay(undefined, '/p/a', { usd: 0.25, ms: 60000 })

d = addToDay(d, '/p/b', { usd: 1 })
d = addToDay(d, '/p/a', { apol: 1, corr: 2 })
eq(d, { usd: 1.25, ms: 60000, apol: 1, corr: 2, p: { '/p/a': { usd: 0.25, ms: 60000 }, '/p/b': { usd: 1, ms: 0 } } }, 'day sums')
eq(asDay({ usd: 'x', p: { q: { usd: -1 } } }).p.q, { usd: 0, ms: 0 }, 'bad day data cleaned')

// think gap
eq(thinkGap(0, 1000), 0, 'no turn yet')
eq(thinkGap(1000, 1000 + 4 * MINUTE), 4 * MINUTE, 'short gap counts')
eq(thinkGap(1000, 1000 + 5 * MINUTE), 0, 'five minutes is away')

// break nudge
let s = noteActivity(undefined, 0, 0, 90 * MINUTE)

eq(s.nudge, undefined, 'start')
s = noteActivity(s.streak, 5 * MINUTE, 80 * MINUTE, 90 * MINUTE)
eq(s.nudge, undefined, 'a short gap keeps the streak, not yet 90')
s = noteActivity(s.streak, 85 * MINUTE, 95 * MINUTE, 90 * MINUTE)
eq(s.nudge, 95 * MINUTE, 'nudge after 90 minutes')
eq(s.streak, { start: 95 * MINUTE, last: 95 * MINUTE }, 'then the clock starts again')
s = noteActivity({ start: 0, last: 80 * MINUTE }, 95 * MINUTE, 100 * MINUTE, 90 * MINUTE)
eq(s.nudge, undefined, 'a 15 minute break resets')
eq(s.streak.start, 95 * MINUTE, 'new start')
eq(noteActivity({ start: 0, last: 0 }, 0, 1000 * MINUTE, 0).nudge, undefined, 'breakAfter 0 never nudges')

// apologies and corrections
ok(isApology("You're absolutely right, I missed that."), 'absolutely right')
ok(isApology('you\u2019re right'), 'curly apostrophe')
ok(isApology('I apologize for the confusion') && isApology('My mistake.') && isApology('Sorry about that!'), 'other phrases')
ok(!isApology('The right answer is 4.') && !isApology(''), 'not apologies')
ok(isCorrection('No, use the other file') && isCorrection('  wrong file') && isCorrection("That's not it") && isCorrection('Actually, keep it') && isCorrection("you didn't run the tests"), 'corrections')
ok(!isCorrection('Now add a test') && !isCorrection('note this'), 'not corrections')
eq(crossed(9, 10), 10, 'crosses 10')
eq(crossed(24, 51), 50, 'highest crossed')
eq(crossed(10, 11), undefined, 'nothing new')

// budgets
ok(budgetDue(undefined, '2026-11-30', 5, 5.01), 'over budget')
ok(!budgetDue(budgetMark('2026-11-30', 5), '2026-11-30', 5, 9), 'once per day')
ok(budgetDue(budgetMark('2026-11-29', 5), '2026-11-30', 5, 9), 'again the next day')
ok(budgetDue(budgetMark('2026-11-30', 5), '2026-11-30', 8, 9), 'again for a raised budget')
ok(!budgetDue(undefined, '2026-11-30', 0, 9), 'no budget')

// formatting
eq(fmtUsd(5), '$5.00', 'usd')
eq(fmtUsd(0.005), '$0.01', 'usd rounds')
eq(fmtDuration(90 * MINUTE), '1h 30m', 'hours')
eq(fmtDuration(65 * MINUTE), '1h 05m', 'padded minutes')
eq(fmtDuration(59 * 1000), '0m', 'under a minute')
eq(projectName('C:\\Users\\me\\blush\\'), 'blush', 'project name')
eq(relPath('C:\\Users\\me\\blush', 'c:/users/me/blush/src/a.ts'), 'src/a.ts', 'windows relative, any case')
eq(relPath('/home/me/x', '/home/me/xy/a'), '/home/me/xy/a', 'outside the root')
eq(relPath('/home/me/x', '/home/me/x/a/b'), 'a/b', 'posix relative')

// summaries
const days = {
  '2026-11-30': addToDay(addToDay(undefined, '/p/a', { usd: 2, ms: 30 * MINUTE, apol: 2 }), '/p/b', { usd: 1, ms: 90 * MINUTE }),
  '2026-11-29': addToDay(undefined, '/p/c', { usd: 50, ms: 5 * MINUTE }), // the week before
  '2026-12-01': addToDay(undefined, '/p/b', { usd: 4, ms: 10 * MINUTE, corr: 1 }),
}
const sm = summarize(days, '2026-12-01')

eq(sm.today.usd, 4, 'today')
eq(sm.week.usd, 7, 'week stays Mon-Sun')
eq(sm.week.apol, 2, 'week apologies')
eq(sm.top.map(p => p.project), ['/p/b', '/p/a'], 'top by cost')
eq(sm.top[0].ms, 100 * MINUTE, 'project time summed')
const all = ledgerLines(sm, { spend: true, time: true, apologies: true }).join('\n')

ok(all.includes('Today:     $4.00 · 10m active') && all.includes('  b  $5.00 · 1h 40m active') && all.includes('this week: 2 (today 0)'), 'ledger text')
ok(all.includes('estimates'), 'cost labelled an estimate')
const timeOnly = ledgerLines(sm, { spend: false, time: true, apologies: false }).join('\n')

ok(!timeOnly.includes('$') && !timeOnly.includes('right'), 'only what is on')

// CSV
const csv = timesheetCsv({ ...days, '2026-10-01': addToDay(undefined, '/old', { usd: 1, ms: MINUTE }), '2026-11-30': addToDay(days['2026-11-30'], 'C:\\a, "b"', { ms: 2 * MINUTE }) }, '2026-12-01')
const rows = csv.trim().split('\r\n')

eq(rows[0], 'date,project,active_minutes,cost_usd', 'header')
eq(rows[1], '2026-11-29,/p/c,5,50.00', 'oldest first')
ok(rows.includes('2026-11-30,"C:\\a, ""b""",2,0.00'), 'escaped')
ok(!csv.includes('/old'), 'older than 30 days left out')

// diary
eq(diaryDate('', '2026-12-01'), '2026-12-01', 'today')
eq(diaryDate('Yesterday', '2026-12-01'), '2026-11-30', 'yesterday')
eq(diaryDate('2026-11-02', '2026-12-01'), '2026-11-02', 'a date')
eq(diaryDate('last week', '2026-12-01'), undefined, 'unreadable')
const at = new Date(2026, 11, 1, 9, 5).getTime()
const e1 = diaryEntry(at, '/p/a', '  fix   the\nbug '.padEnd(150, 'x'), ['a.ts', 'a.ts', 'b.ts'])

eq(e1.q.length, 100, 'prompt cut to 100')
ok(e1.q.startsWith('fix the bug'), 'whitespace folded')
eq(e1.f, ['a.ts', 'b.ts'], 'files deduped')
const text = diaryText([e1, diaryEntry(at + 60000, '/p/b', 'other', ['c.ts']), diaryEntry(at - 86400000, '/p/a', 'old', ['d.ts'])], '2026-12-01')

ok(text.startsWith('Diary for 2026-12-01') && text.includes('a  (/p/a)') && text.includes('09:05') && text.includes('a.ts, b.ts') && !text.includes('d.ts'), 'diary text')
eq(diaryText([], '2026-12-01'), 'No diary entries for 2026-12-01.', 'empty diary')
const many = Array.from({ length: 400 }, (_, i) => diaryEntry(at + i, '/p', 'x', ['f']))

eq(trimDiary([diaryEntry(at - 90 * 86400000, '/p', 'x', ['f']), ...many], '2026-12-01').length, 300, 'diary capped, old dropped')
eq(trimDiary([{ junk: 1 }], '2026-12-01'), [], 'junk dropped')

// pruning
eq(staleDayKeys(['day:2026-09-30', 'day:2026-10-02', 'day:2026-12-01', 'diary', 'live'], '2026-12-01'), ['day:2026-09-30'], 'days older than 60 dropped')
eq(trimSessions({ a: { usd: 1, at: 0 }, b: { usd: 2, at: 100 * 86400000 }, c: 'x' }, 101 * 86400000), { b: { usd: 2, at: 100 * 86400000 } }, 'old sessions dropped')

console.log(`ledger logic: ${n} checks passed`)
