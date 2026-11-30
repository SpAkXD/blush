// Tests for the alerts mod's pure logic (mods/alerts/hooks/logic.js). Run: node mods/alerts/tests/logic.test.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

import {
  ALERT_GAP_MS,
  cacheWarnDue,
  cacheWarnText,
  canAlert,
  cleanForSpeech,
  COLD_SHOW_MS,
  DEFAULTS,
  describeAsk,
  fmtClock,
  fmtDuration,
  focusSummary,
  meanwhile,
  packOf,
  parseFocusArgs,
  platformOf,
  psPlayCommand,
  psQuote,
  readSettings,
  soundAsset,
  statusText,
  ttlSeconds,
} from '../hooks/logic.js'

let n = 0
const eq = (a, b, what) => {
  n++
  assert.deepEqual(a, b, what)
}

// ---------- defaults match tools/features.json, and every feature is off ----------
const spec = JSON.parse(readFileSync(new URL('../../../tools/features.json', import.meta.url), 'utf8')).mods.alerts

for (const feature of spec.features) {
  const fields = Object.fromEntries(feature.fields.map(f => [f.key, f.default]))

  eq(DEFAULTS[feature.id], fields, `defaults of ${feature.id}`)
  eq(DEFAULTS[feature.id].on, false, `${feature.id} is off by default`)
}

eq(Object.keys(DEFAULTS).sort(), spec.features.map(f => f.id).sort(), 'same features as the spec')

// ---------- settings ----------
eq(readSettings({}), DEFAULTS, 'no file: defaults')
eq(readSettings(undefined), DEFAULTS, 'nothing: defaults')
eq(readSettings({ features: 'x' }), DEFAULTS, 'broken features: defaults')

const s = readSettings({
  features: {
    needsYou: { on: true, after: 9999, notify: false },
    cacheTimer: { on: true, ttl: '2h', warn: 5 },
    sounds: { on: true, pack: 'retro' },
    speak: { on: 'yes', maxChars: '120' },
    focus: { on: true, minutes: -3 },
  },
})

eq(s.needsYou, { on: true, after: 600, permission: true, notify: false, sound: true }, 'needsYou clamped, rest default')
eq(s.cacheTimer, { on: true, ttl: '5m', warn: 10 }, 'bad ttl falls back, warn clamped')
eq(s.sounds.pack, 'retro', 'pack taken')
eq(s.speak, { on: false, maxChars: 120, after: 30 }, 'non-bool on ignored, numeric string read')
eq(s.focus.minutes, 5, 'minutes clamped')
eq(s.modelSwitch.on, false, 'missing feature off')

// every pack option in the spec exists as files
for (const pack of spec.features.find(f => f.id === 'sounds').fields.find(f => f.key === 'pack').options.map(o => o.value)) {
  for (const ev of ['done', 'needs', 'focus']) {
    eq(existsSync(new URL(`../${soundAsset(pack, ev)}`, import.meta.url)), true, `sound ${pack}/${ev} exists`)
  }
}

eq(soundAsset('nope', 'done'), 'sounds/chime/done.wav', 'unknown pack: chime')
eq(packOf(readSettings({ features: { sounds: { on: false, pack: 'calm' } } })), 'chime', 'pack feature off: chime')
eq(packOf(readSettings({ features: { sounds: { on: true, pack: 'calm' } } })), 'calm', 'pack feature on: its pack')

// ---------- formatting ----------
eq(fmtDuration(45_400), '45s', 'seconds')
eq(fmtDuration(185_000), '3m 05s', 'minutes')
eq(fmtDuration(3_725_000), '1h 02m', 'hours')
eq(fmtClock(252), '4:12', 'clock')
eq(fmtClock(59.2), '1:00', 'clock rounds up')
eq(fmtClock(-4), '0:00', 'clock never negative')
eq(ttlSeconds('5m'), 300, '5m')
eq(ttlSeconds('1h'), 3600, '1h')

// ---------- debounce ----------
eq(canAlert(1000, 0), true, 'first alert')
eq(canAlert(10_000, 10_000 - ALERT_GAP_MS + 1), false, 'within 5 s')
eq(canAlert(10_000, 10_000 - ALERT_GAP_MS), true, 'after 5 s')

// ---------- status line ----------
const t0 = 1_000_000_000

eq(statusText(t0), undefined, 'nothing running: no line')
eq(statusText(t0, { cacheUntil: t0 + 300_000 }), 'cache warm 5:00', 'full cache')
eq(statusText(t0, { cacheUntil: t0 + 252_000 }), 'cache warm 4:15', '5 s steps (rounded up)')
eq(statusText(t0, { cacheUntil: t0 + 250_000 }), 'cache warm 4:10', 'on a step')
eq(statusText(t0, { cacheUntil: t0 - 1 }), 'cache cold', 'just cold')
eq(statusText(t0, { cacheUntil: t0 - COLD_SHOW_MS }), undefined, 'cold line gone after a minute')
eq(statusText(t0, { focusUntil: t0 + 18 * 60_000, cacheUntil: t0 + 100_000 }), 'focus 18m left', 'focus wins')
eq(statusText(t0, { focusUntil: t0 + 17 * 60_000 + 1 }), 'focus 18m left', 'focus minutes round up')
eq(statusText(t0, { focusUntil: t0 - 1, cacheUntil: t0 + 60_000 }), 'cache warm 1:00', 'focus over: cache again')

// ---------- cache warning ----------
const until = t0 + 300_000

eq(cacheWarnDue(t0, until, 60, '5m', false), false, 'too early')
eq(cacheWarnDue(until - 60_000, until, 60, '5m', false), true, 'at warn')
eq(cacheWarnDue(until - 30_000, until, 60, '5m', true), false, 'only once')
eq(cacheWarnDue(until + 1, until, 60, '5m', false), false, 'already cold')
eq(cacheWarnDue(until - 1000, until, 300, '5m', false), false, 'warn not shorter than the lifetime: never')
eq(cacheWarnDue(until - 1000, until, 300, '1h', false), true, 'fine for 1h')
eq(cacheWarnDue(t0, 0, 60, '5m', false), false, 'not counting')
eq(cacheWarnText(60_000), 'Prompt cache goes cold in 1:00 – reply now to keep it', 'warn text')

// ---------- focus ----------
eq(parseFocusArgs(''), { kind: 'show' }, 'no args')
eq(parseFocusArgs('  OFF '), { kind: 'off' }, 'off')
eq(parseFocusArgs('stop'), { kind: 'off' }, 'stop')
eq(parseFocusArgs('40'), { kind: 'start', minutes: 40 }, 'minutes')
eq(parseFocusArgs('15m'), { kind: 'start', minutes: 15 }, 'minutes with m')
eq(parseFocusArgs('0'), { kind: 'bad' }, 'zero')
eq(parseFocusArgs('soon'), { kind: 'bad' }, 'words')
eq(focusSummary({ turns: 3, needs: 1 }), 'Focus done. Meanwhile: 3 turns finished, 1 needed you.', 'summary')
eq(focusSummary({}), 'Focus done. Nothing happened meanwhile.', 'empty summary')
eq(meanwhile({ turns: 1, models: 2, cache: 1 }), 'Meanwhile: 1 turn finished, the model changed 2 times, the prompt cache went cold.', 'all parts')
eq(meanwhile({ models: 1 }), 'Meanwhile: the model changed once.', 'once')

// ---------- permission line ----------
eq(describeAsk('Bash', { command: 'rm   -rf\n build' }), 'Bash (rm -rf build)', 'bash')
eq(describeAsk('Edit', { file_path: 'C:\\proj\\src\\app.ts' }), 'Edit (app.ts)', 'file')
eq(describeAsk('mcp__github__create_issue', {}), 'github: create_issue', 'mcp')
eq(describeAsk(undefined, null), 'a tool', 'nothing')
eq(describeAsk('Bash', { command: 'x'.repeat(100) }).length, 'Bash ()'.length + 60, 'cut to 60')

// ---------- speech ----------
const answer = `## Done

I fixed the **login bug** in \`auth.ts\` — see [the PR](https://github.com/x/y/pull/1).

\`\`\`ts
const secret = 1
\`\`\`

- Added a _test_
- Ran https://example.com/check

| a | b |
|---|---|
| 1 | 2 |`

const spoken = cleanForSpeech(answer, 1000)

assert.ok(!spoken.includes('const secret'), 'code block dropped')
assert.ok(!spoken.includes('auth.ts'), 'inline code dropped')
assert.ok(!spoken.includes('http'), 'URLs dropped')
assert.ok(!/[*#`_|]/.test(spoken), 'markdown dropped: ' + spoken)
assert.ok(spoken.startsWith('Done. I fixed the login bug in'), 'reads naturally: ' + spoken)
assert.ok(spoken.includes('the PR'), 'link text kept')
assert.ok(spoken.includes('Added a test'), 'list item kept')
n += 7

eq(cleanForSpeech('```js\nunclosed code', 100), '', 'unclosed fence dropped')
eq(cleanForSpeech('snake_case_name stays', 100), 'snake_case_name stays', 'underscores in words kept')
eq(cleanForSpeech(42, 100), '', 'not text')

const long = 'First sentence is here. Second sentence goes on a while. Third one is long enough to be cut somewhere.'

eq(cleanForSpeech(long, 60), 'First sentence is here. Second sentence goes on a while.', 'cut at a sentence')
eq(cleanForSpeech('one two three four five six seven eight nine ten', 22), 'one two three four', 'cut at a word')
assert.ok(cleanForSpeech('a'.repeat(500), 50).length <= 50, 'hard cut')
n++

// ---------- host commands ----------
eq(psQuote("C:/Users/o'neil/x.wav"), "'C:\\Users\\o''neil\\x.wav'", 'powershell quoting')
eq(psPlayCommand('C:/a/b.wav'), "(New-Object Media.SoundPlayer 'C:\\a\\b.wav').PlaySync()", 'play command')
eq(platformOf('windows', undefined), 'windows', 'platform from info')
eq(platformOf(undefined, 'Windows_NT'), 'windows', 'platform from machine')
eq(platformOf('unknown', 'Darwin'), 'macos', 'darwin')
eq(platformOf(undefined, undefined), 'unknown', 'unknown')

console.log(`alerts logic: ${n} checks passed`)
