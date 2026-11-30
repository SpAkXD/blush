// Runs the workbench mod's hooks in Claude Code's test kit (claude plugin test mods/workbench).
// The test answers git and the formatter itself and records what the mod asked to run.
import { expect, mock, test } from 'claude-code/testing'

function world(on: any, features: Record<string, unknown>) {
  mock.env(on, { HOME: '/home/t' })
  mock.store(on)
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  const seen = { commands: [] as string[], runs: [] as string[][], toasts: [] as string[] }
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/workbench.json')

  on('fs.stat', (_: any, e: any) => {
    if (isLive(e.path)) return { value: { kind: 'file', mtimeMs: 1, size: 100 } }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.read', (_: any, e: any) => {
    if (isLive(e.path)) return { value: JSON.stringify({ features }) }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('command.register', (_: any, e: any) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_: any, e: any) => {
    const argv = [...e.argv]
    seen.runs.push(argv)
    const sub = argv.slice(1).join(' ')

    if (argv[0] === 'git' && sub.includes('--show-toplevel')) return { value: { exitCode: 0, stdout: '/p\n', stderr: '' } }
    if (argv[0] === 'git' && sub.startsWith('stash create')) return { value: { exitCode: 0, stdout: 'abc1234def\n', stderr: '' } }
    if (argv[0] === 'git' && sub.includes('rev-parse HEAD')) return { value: { exitCode: 0, stdout: 'feed0000\n', stderr: '' } }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('session.cwd', () => ({ value: '/p' }))
  on('session.root', () => ({ value: '/p' }))
  on('session.repo', () => ({ value: { root: '/p' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  return { clock, seen }
}

test('all off: nothing runs and no command is added', async ($, on) => {
  const { seen } = world(on, {})

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/a.ts', old_string: 'a', new_string: 'b' } as any)

  expect(seen.commands).toEqual([])
  expect(seen.runs).toEqual([])
})

test('format: the matching formatter runs on the edited file', async ($, on) => {
  const { clock, seen } = world(on, { format: { on: true, rules: '.ts .tsx = prettier --write {file}\n.py = black -q {file}' } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/a.ts', old_string: 'a', new_string: 'b' } as any)
  await clock.settle()

  const ran = seen.runs.map(a => a.join(' '))
  expect(ran.some(r => /prettier --write .*\/p\/src\/a\.ts/.test(r))).toBe(true)
  expect(ran.some(r => /black/.test(r))).toBe(false)
})

test('snapshot: a git snapshot is taken before an edit, and /undo-last is added', async ($, on) => {
  const { clock, seen } = world(on, { snapshot: { on: true, every: 10 } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toContain('undo-last')
  await $.tool.call({ tool: 'Write', file_path: '/p/src/new.ts', content: 'x' } as any)
  await clock.settle()

  const ran = seen.runs.map(a => a.join(' '))
  expect(ran.some(r => /^git .*stash create/.test(r))).toBe(true)
  expect(ran.some(r => /^git .*update-ref refs\/blush\/snapshots\/\d+ abc1234def/.test(r))).toBe(true)
})
