// node mods/workbench/tests/logic.test.mjs
import assert from 'node:assert/strict'
import {
  readSettings, splitArgs, parseRules, matchRule, buildArgv, formatterName, cmdFallback, resolvePath,
  isInside, relativeTo, looksWindows, isRisky, RISKY, isDue, prune, parseUndoArgs, ago, reasonFor, firstLine,
  listText, DEFAULT_RULES,
} from '../hooks/logic.js'

let n = 0
const t = (name, fn) => {
  try {
    fn()
    n++
  } catch (err) {
    console.error(`FAIL ${name}`)
    throw err
  }
}

t('settings default off', () => {
  for (const live of [undefined, null, {}, { features: {} }, { features: { snapshot: 'x', format: [] } }]) {
    const s = readSettings(live)

    assert.equal(s.snapshot.on, false)
    assert.equal(s.snapshot.every, 10)
    assert.equal(s.format.on, false)
    assert.equal(s.format.rules, DEFAULT_RULES)
  }
})

t('settings read and clamped', () => {
  const s = readSettings({ features: { snapshot: { on: true, every: 500 }, format: { on: true, rules: '.py = black {file}' } } })

  assert.deepEqual(s, { snapshot: { on: true, every: 120 }, format: { on: true, rules: '.py = black {file}' } })
  assert.equal(readSettings({ features: { snapshot: { on: 'yes', every: 0 } } }).snapshot.on, false)
  assert.equal(readSettings({ features: { snapshot: { every: 0 } } }).snapshot.every, 1)
  assert.equal(readSettings({ features: { snapshot: { every: NaN } } }).snapshot.every, 10)
})

t('splitArgs', () => {
  assert.deepEqual(splitArgs('prettier --write {file}'), ['prettier', '--write', '{file}'])
  assert.deepEqual(splitArgs('  "C:\\Program Files\\fmt.exe"  -w   \'{file}\' '), ['C:\\Program Files\\fmt.exe', '-w', '{file}'])
  assert.deepEqual(splitArgs('a "" b'), ['a', '', 'b'])
  assert.deepEqual(splitArgs('--opt="a b"c'), ['--opt=a bc'])
  assert.equal(splitArgs('bad "quote'), undefined)
  assert.deepEqual(splitArgs(''), [])
})

t('parseRules', () => {
  const rules = parseRules(DEFAULT_RULES)

  assert.equal(rules.length, 4)
  assert.deepEqual(rules[0].exts, ['.js', '.jsx', '.ts', '.tsx', '.json', '.css', '.md'])
  assert.deepEqual(rules[1], { exts: ['.py'], argv: ['black', '-q', '{file}'] })

  const mixed = parseRules(
    [
      '# comment',
      '',
      '.JS,.mjs = prettier --write {file}',
      'js = nope {file}', // ext without a dot
      '.ts = ', // no command
      'no equals sign',
      ' = cmd {file}', // no exts
      '.x = "open quote {file}',
      '.cfg = tool --config=a.toml {file}', // = inside the command
      '. = dot',
      '.d.ts, .ts =   tsfmt   {file}',
    ].join('\r\n'),
  )

  assert.deepEqual(mixed, [
    { exts: ['.js', '.mjs'], argv: ['prettier', '--write', '{file}'] },
    { exts: ['.cfg'], argv: ['tool', '--config=a.toml', '{file}'] },
    { exts: ['.d.ts', '.ts'], argv: ['tsfmt', '{file}'] },
  ])
  assert.deepEqual(parseRules(undefined), [])
})

t('matchRule', () => {
  const rules = parseRules(DEFAULT_RULES)

  assert.equal(matchRule(rules, 'C:\\x\\App.TSX').ext, '.tsx')
  assert.equal(matchRule(rules, '/a/b/c.py').rule.argv[0], 'black')
  assert.equal(matchRule(rules, '/a/b/c.pyc'), undefined)
  assert.equal(matchRule(rules, '/a/b.ts/readme'), undefined)
  assert.equal(matchRule(rules, '/a/.ts'), undefined) // a dotfile named like the extension
  assert.equal(matchRule([], '/a/b.ts'), undefined)
})

t('buildArgv', () => {
  assert.deepEqual(buildArgv(['prettier', '--write', '{file}'], 'C:\\a b\\x.ts'), ['prettier', '--write', 'C:\\a b\\x.ts'])
  assert.deepEqual(buildArgv(['fmt', '--path={file}', '{file}'], '/x.go'), ['fmt', '--path=/x.go', '/x.go'])
  assert.deepEqual(buildArgv(['gofmt', '-w'], '/x.go'), ['gofmt', '-w', '/x.go'])
})

t('formatterName', () => {
  assert.equal(formatterName('prettier'), 'prettier')
  assert.equal(formatterName('C:\\nvm\\prettier.CMD'), 'prettier')
  assert.equal(formatterName('/usr/local/bin/black'), 'black')
  assert.equal(formatterName('rustfmt.exe'), 'rustfmt')
})

t('cmdFallback', () => {
  assert.deepEqual(cmdFallback(['prettier', '--write', 'C:\\a b\\x.ts']), ['cmd', '/d', '/c', 'prettier', '--write', 'C:\\a b\\x.ts'])
  assert.deepEqual(cmdFallback(['C:\\Program Files\\f.cmd', 'x']), ['cmd', '/d', '/c', 'call', 'C:\\Program Files\\f.cmd', 'x'])

  for (const bad of ['a&b', 'a|b', 'a<b', 'a>b', 'a^b', '%PATH%', 'a"b', 'a\nb']) assert.equal(cmdFallback(['fmt', bad]), undefined, bad)
  assert.equal(cmdFallback([]), undefined)
})

t('paths', () => {
  assert.equal(resolvePath('C:\\proj', 'src\\a.ts'), 'C:\\proj\\src\\a.ts')
  assert.equal(resolvePath('/home/u/p/', './a.py'), '/home/u/p/a.py')
  assert.equal(resolvePath('/home/u/p', '/etc/x.py'), '/etc/x.py')
  assert.equal(resolvePath('/home/u/p', 'D:\\x.py'), 'D:\\x.py')
  assert.ok(isInside('C:/Users/me/proj', 'c:\\users\\me\\proj\\src\\a.ts'))
  assert.ok(isInside('/repo', '/repo'))
  assert.ok(!isInside('/repo', '/repo2/a'))
  assert.ok(!isInside('/repo', '/other/a'))
  assert.equal(relativeTo('C:/r', 'C:\\r\\src\\a.ts'), 'src/a.ts')
  assert.equal(relativeTo('/r', '/x/a.ts'), '/x/a.ts')
  assert.ok(looksWindows('C:\\x') && looksWindows('d:/x') && looksWindows('\\\\server\\share'))
  assert.ok(!looksWindows('/home/u'))
})

t('risky commands', () => {
  const risky = [
    'rm -rf build', 'rm a.txt', 'cd x && rm -rf y', 'sudo rm /x', 'ls | xargs rm', 'find . -name "*.o" -delete',
    'find . -exec rm {} +', 'mv a b', 'cp a b', 'git checkout -- .', 'git checkout main', 'git reset --hard HEAD~1',
    'git clean -fdx', 'git restore src/a.ts', 'git stash', 'git -C sub reset --hard', 'git --no-pager stash pop',
    'git switch dev', 'git rebase main', 'git pull', 'sed -i s/a/b/ f.txt', "sed -i.bak 's/a/b/' f", 'sed -ri x f',
    'perl -pi -e s/a/b/ f', 'echo hi > out.txt', 'cat a >b', 'echo x>$file', 'Remove-Item -Recurse dist',
    'Get-ChildItem *.log | Remove-Item', 'remove-item x', 'del /s *.tmp', 'Move-Item a b', 'Set-Content f.txt "x"',
    'Clear-Content f', '"x" | Out-File f.txt', 'rmdir build', '(cd a; rm b)', 'echo $(rm x)', 'truncate -s 0 f',
    'npm run build; git stash',
  ]
  const safe = [
    'ls -la', 'git status', 'git diff', 'git log --oneline', 'git add .', 'git commit -m "x"', 'npm test', 'cargo build',
    'echo hi >> log.txt', 'node x.js 2>&1', 'cmd 2>/dev/null', 'cmd > /dev/null', 'cmd >/dev/null 2>&1',
    'Get-Process > $null', 'dir > NUL', 'node -e "const f = x => x"', 'docker run --rm img', 'grep -rn mv src',
    'sed s/a/b/ f.txt', 'sed -n 1,5p f', 'cat a | grep b', 'echo "a >= b"', 'npm i', 'Get-ChildItem', 'python -m pytest',
    'cargo fmt -- --check', 'git commit --amend', 'arm-none-eabi-gcc x.c', 'Remove-ItemProperty', 'format.sh',
  ]

  for (const c of risky) assert.ok(isRisky(c), `should be risky: ${c}`)
  for (const c of safe) assert.ok(!isRisky(c), `should be safe: ${c}`)
  assert.equal(isRisky(undefined), false)
  assert.equal(RISKY.global, false) // a matcher RegExp must not keep state between tests
})

t('snapshot list helpers', () => {
  const now = 1_000_000_000
  const list = [{ time: now - 5 * 60000 }]

  assert.ok(isDue([], now, 10))
  assert.ok(!isDue(list, now, 10))
  assert.ok(isDue(list, now, 5))
  const many = Array.from({ length: 23 }, (_, i) => ({ sha: 's' + i, time: now - i, reason: 'r', ref: 'refs/blush/snapshots/' + i }))
  const { kept, dropped } = prune(many)

  assert.equal(kept.length, 20)
  assert.deepEqual(dropped.map(s => s.sha), ['s20', 's21', 's22'])
})

t('undo args', () => {
  assert.deepEqual(parseUndoArgs(''), { kind: 'restore', n: 1 })
  assert.deepEqual(parseUndoArgs('  '), { kind: 'restore', n: 1 })
  assert.deepEqual(parseUndoArgs('list'), { kind: 'list' })
  assert.deepEqual(parseUndoArgs(' LIST '), { kind: 'list' })
  assert.deepEqual(parseUndoArgs('3'), { kind: 'restore', n: 3 })
  assert.deepEqual(parseUndoArgs('0'), { kind: 'bad' })
  assert.deepEqual(parseUndoArgs('-1'), { kind: 'bad' })
  assert.deepEqual(parseUndoArgs('abc'), { kind: 'bad' })
})

t('text helpers', () => {
  assert.equal(ago(10_000), 'just now')
  assert.equal(ago(3 * 60000), '3 min ago')
  assert.equal(ago(125 * 60000), '2 h 5 min ago')
  assert.equal(ago(50 * 3600000), '2 days ago')
  assert.equal(reasonFor('Edit', { file_path: 'C:\\r\\src\\a.ts' }, 'C:/r'), 'Edit src/a.ts')
  assert.equal(reasonFor('NotebookEdit', { notebook_path: '/r/n.ipynb' }, '/r'), 'NotebookEdit n.ipynb')
  assert.equal(reasonFor('Bash', { command: 'rm -rf x\necho done' }, '/r'), 'Bash: rm -rf x')
  assert.equal(reasonFor('Bash', { command: 'x'.repeat(100) }, '/r').length, 'Bash: '.length + 60)
  assert.equal(firstLine('\n  \n error: bad syntax \n more'), 'error: bad syntax')
  assert.equal(firstLine(''), undefined)
  const now = Date.now()
  const text = listText([{ sha: 'abcdef1234567', time: now - 120000, reason: 'Edit a.ts', ref: 'r' }], now, '/repo')

  assert.match(text, /^Snapshots of \/repo/)
  assert.match(text, /1\. \d\d:\d\d \(2 min ago\), before Edit a\.ts {2}abcdef12/)
  assert.equal(listText([], now, '/repo'), 'No snapshots yet for /repo.')
})

console.log(`workbench logic: ${n} tests passed`)
