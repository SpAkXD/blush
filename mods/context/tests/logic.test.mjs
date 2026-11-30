// Plain node tests of the context mod's pure logic: node mods/context/tests/logic.test.mjs
import assert from 'node:assert/strict'

import {
  DEFAULT_LEVELS,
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
  parseLevels,
  readSettings,
  relPath,
  shouldWarn,
  stamp,
  userPrompts,
} from '../hooks/logic.js'

let passed = 0
const test = (name, fn) => {
  try {
    fn()
    passed++
  } catch (err) {
    console.error(`FAIL ${name}`)
    throw err
  }
}

test('parseLevels: good input, sorted and deduped', () => {
  assert.deepEqual(parseLevels('70,85,95'), [70, 85, 95])
  assert.deepEqual(parseLevels(' 95, 50 ,80 '), [50, 80, 95])
  assert.deepEqual(parseLevels('60 60 90'), [60, 90])
  assert.deepEqual(parseLevels('1,99'), [1, 99])
  assert.deepEqual(parseLevels('5,10,20,30,40'), [5, 10, 20, 30, 40])
})

test('parseLevels: bad input gives the defaults', () => {
  for (const bad of ['', '   ', 'abc', '0,50', '100', '50,abc', '2.5', '-5', '1,2,3,4,5,6', undefined, null, 80]) {
    assert.deepEqual(parseLevels(bad), DEFAULT_LEVELS, String(bad))
  }
})

test('readSettings: empty or broken means everything off', () => {
  for (const live of [{}, null, [], 'x', { features: 5 }, { features: { contextWarn: 'yes' } }]) {
    const s = readSettings(live)

    assert.equal(s.warnOn, false)
    assert.equal(s.pinOn, false)
    assert.equal(s.rules, '')
    assert.deepEqual(s.levels, DEFAULT_LEVELS)
    assert.equal(s.loadHandoff, true)
  }
})

test('readSettings: reads the manager file', () => {
  const s = readSettings({
    features: {
      contextWarn: { on: true, levels: '50,90', loadHandoff: false },
      pinRules: { on: true, rules: '  Use tabs.\nNo emojis.  ' },
    },
  })

  assert.deepEqual(s, { warnOn: true, levels: [50, 90], loadHandoff: false, pinOn: true, rules: 'Use tabs.\nNo emojis.' })
  assert.equal(readSettings({ features: { contextWarn: { on: 'true' } } }).warnOn, false)
  assert.equal(readSettings({ features: { pinRules: { on: true, rules: 'x'.repeat(5000) } } }).rules.length, 4000)
})

test('levelFor / keepHidden / shouldWarn: crossing, hiding, compaction', () => {
  const levels = [70, 85, 95]

  assert.equal(levelFor(undefined, levels), 0)
  assert.equal(levelFor(NaN, levels), 0)
  assert.equal(levelFor(69, levels), 0)
  assert.equal(levelFor(70, levels), 70)
  assert.equal(levelFor(86, levels), 85)
  assert.equal(levelFor(120, levels), 95)

  let hidden = 0
  let level = levelFor(72, levels)

  assert.equal(shouldWarn(level, hidden), true)
  hidden = level // Hide
  level = levelFor(80, levels)
  hidden = keepHidden(hidden, level)
  assert.equal(shouldWarn(level, hidden), false, 'hidden until the next level')
  level = levelFor(86, levels)
  hidden = keepHidden(hidden, level)
  assert.equal(shouldWarn(level, hidden), true, 'the next level shows again')
  hidden = level
  level = levelFor(undefined, levels) // compacted: no reading
  hidden = keepHidden(hidden, level)
  assert.equal(hidden, 0)
  level = levelFor(71, levels)
  hidden = keepHidden(hidden, level)
  assert.equal(shouldWarn(level, hidden), true, 'warns again after a compaction')
  assert.equal(shouldWarn(0, 0), false)
})

test('colorFor: warmer the higher', () => {
  assert.deepEqual([70, 85, 95].map(l => colorFor(l, [70, 85, 95])), ['claude', 'warning', 'error'])
  assert.deepEqual([90].map(l => colorFor(l, [90])), ['error'])
  assert.deepEqual(
    [10, 20, 30, 40, 50].map(l => colorFor(l, [10, 20, 30, 40, 50])),
    ['suggestion', 'suggestion', 'claude', 'warning', 'error'],
  )
})

test('bandText', () => {
  assert.equal(bandText(86.4), 'Context 86% full')
})

test('userPrompts: user text only, newest 8, trimmed to 200', () => {
  const messages = [
    { role: 'user', text: 'first' },
    { role: 'assistant', text: 'reply' },
    { role: 'user', text: '' , toolResults: [{}] },
    { role: 'user', text: '<command-name>/handoff</command-name>' },
    ...Array.from({ length: 9 }, (_, i) => ({ role: 'user', text: `  prompt ${i}\n  more  ` })),
    { role: 'user', text: 'y'.repeat(300) },
  ]
  const out = userPrompts(messages)

  assert.equal(out.length, 8)
  assert.equal(out[0], 'prompt 2 more')
  assert.equal(out.at(-1).length, 200)
  assert.ok(out.at(-1).endsWith('…'))
  assert.deepEqual(userPrompts({ deny: 'no' }), [])
})

test('changedPath: the file-changing tools', () => {
  assert.equal(changedPath('Edit', { file_path: 'C:\\a\\b.ts' }), 'C:\\a\\b.ts')
  assert.equal(changedPath('Write', { file_path: '/x/y' }), '/x/y')
  assert.equal(changedPath('MultiEdit', { file_path: '/x/z' }), '/x/z')
  assert.equal(changedPath('NotebookEdit', { notebook_path: '/n.ipynb' }), '/n.ipynb')
  assert.equal(changedPath('Read', { file_path: '/x/y' }), undefined)
  assert.equal(changedPath('Bash', { command: 'rm x' }), undefined)
  assert.equal(changedPath('Edit', {}), undefined)
})

test('addChanged: once each, newest last, capped', () => {
  let list = []

  list = addChanged(list, 'a')
  list = addChanged(list, 'b')
  list = addChanged(list, 'a')
  assert.deepEqual(list, ['b', 'a'])
  for (let i = 0; i < 300; i++) list = addChanged(list, `f${i}`)
  assert.equal(list.length, 200)
  assert.equal(list.at(-1), 'f299')
})

test('relPath / joinPath', () => {
  assert.equal(relPath('C:\\Proj', 'C:\\Proj\\src\\a.ts'), 'src/a.ts')
  assert.equal(relPath('C:\\Proj\\', 'c:/proj/src/a.ts'), 'src/a.ts')
  assert.equal(relPath('/home/p', '/home/p/a.ts'), 'a.ts')
  assert.equal(relPath('/home/p', '/home/pp/a.ts'), '/home/pp/a.ts')
  assert.equal(relPath('/home/p', '/etc/x'), '/etc/x')
  assert.equal(joinPath('C:\\Proj\\', 'HANDOFF.md'), 'C:\\Proj\\HANDOFF.md')
  assert.equal(joinPath('/home/p', 'HANDOFF.md'), '/home/p/HANDOFF.md')
})

test('buildHandoff', () => {
  const date = new Date(2026, 10, 30, 9, 5)

  assert.equal(stamp(date), '2026-11-30 09:05')
  const text = buildHandoff({ date, prompts: ['fix the bug', 'add tests'], files: ['src/a.ts'] })

  assert.ok(text.startsWith('# Handoff\n'))
  assert.ok(text.includes('2026-11-30 09:05'))
  assert.ok(text.includes('Next session: read this file first'))
  assert.ok(text.includes('1. fix the bug\n2. add tests'))
  assert.ok(text.includes('- src/a.ts'))
  const empty = buildHandoff({ date, prompts: [], files: [] })

  assert.ok(empty.includes('(none found)'))
  assert.ok(empty.includes('(none recorded)'))
})

test('isFresh: 7 days', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')

  assert.equal(isFresh(now - 1000, now), true)
  assert.equal(isFresh(now - 6.9 * 86400000, now), true)
  assert.equal(isFresh(now - 7.1 * 86400000, now), false)
  assert.equal(isFresh(undefined, now), false)
})

test('extraSections: nothing when off, rules and handoff when on', () => {
  const off = readSettings({})

  assert.deepEqual(extraSections(off, 'notes'), [])
  assert.deepEqual(extraSections({ ...off, rules: 'x' }, 'notes'), [], 'rules need pinRules on')

  const on = readSettings({
    features: { contextWarn: { on: true }, pinRules: { on: true, rules: 'Be brief.' } },
  })
  const s = extraSections(on, 'h'.repeat(7000))

  assert.deepEqual(s.map(x => x.id), ['blush-handoff', 'blush-pinned-rules'])
  assert.ok(s.every(x => x.scope === 'session'))
  assert.equal(s[0].text, `# Notes from your previous session (HANDOFF.md)\n${'h'.repeat(6000)}`)
  assert.equal(s[1].text, '# Rules the person pinned (always follow these)\nBe brief.')
  assert.deepEqual(extraSections({ ...on, loadHandoff: false }, 'h').map(x => x.id), ['blush-pinned-rules'])
  assert.deepEqual(extraSections({ ...on, rules: '' }, undefined), [])
})

console.log(`context logic: ${passed} tests passed`)
