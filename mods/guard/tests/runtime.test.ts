// Runs the guard's hooks in Claude Code's test kit (claude plugin test mods/guard): its optional
// extras block what they should when on, and stay out of the way when off.
import { expect, mock, test } from 'claude-code/testing'

function world(on: any, features: Record<string, unknown>, branch = 'feature/x') {
  mock.env(on, { HOME: '/home/t' })
  mock.store(on)
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  const seen = { commands: [] as string[] }
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/guard.json')

  on('fs.stat', (_: any, e: any) => {
    if (isLive(e.path)) return { value: { kind: 'file', mtimeMs: 1, size: 100 } }
    if (String(e.path).endsWith('big.log')) return { value: { kind: 'file', mtimeMs: 1, size: 9 * 1024 * 1024 } }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.read', (_: any, e: any) => {
    if (isLive(e.path)) return { value: JSON.stringify({ enabled: true, features }) }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('command.register', (_: any, e: any) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('process.run', (_: any, e: any) =>
    e.argv.join(' ').includes('rev-parse --abbrev-ref HEAD') ? { value: { exitCode: 0, stdout: branch + '\n', stderr: '' } } : { value: { exitCode: 0, stdout: '', stderr: '' } },
  )
  on('session.cwd', () => ({ value: '/p' }))
  on('session.root', () => ({ value: '/p' }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('tool.call', () => ({ result: { text: 'ran' } }))

  return { clock, seen }
}

// A call the guard blocks resolves errored, with the reason as its text.
const blocked = (r: any) => JSON.stringify(r).includes('guard: blocked')

test('extras off: reading .env and committing on main go through', async ($, on) => {
  world(on, {}, 'main')
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })

  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/.env' } as any))).toBe(false)
  expect(blocked(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as any))).toBe(false)
})

test('secrets guard: .env and env dumps are blocked, ordinary files are not', async ($, on) => {
  world(on, { secrets: { on: true, paths: '' } })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })

  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/.env' } as any))).toBe(true)
  expect(blocked(await $.tool.call({ tool: 'Bash', command: 'printenv' } as any))).toBe(true)
  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/src/app.ts' } as any))).toBe(false)
})

test('branch guard: a commit on main is blocked, on a feature branch it is not', async ($, on) => {
  world(on, { branch: { on: true, branches: 'main, master' } }, 'main')
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(blocked(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as any))).toBe(true)
})

test('branch guard: feature branches are fine', async ($, on) => {
  world(on, { branch: { on: true, branches: 'main, master' } }, 'feature/x')
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(blocked(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as any))).toBe(false)
})

test('token-waste guard: lockfiles and huge files are blocked whole, a range is fine', async ($, on) => {
  world(on, { tokenWaste: { on: true, maxLines: 2000 } })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })

  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/package-lock.json' } as any))).toBe(true)
  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/big.log' } as any))).toBe(true)
  expect(blocked(await $.tool.call({ tool: 'Read', file_path: '/p/big.log', offset: 1, limit: 100 } as any))).toBe(false)
})

test('scope fence: /fence keeps edits inside the folder', async ($, on) => {
  const { seen } = world(on, { fence: { on: true } })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toContain('fence')

  const r = await $.command.run({ command: 'fence', args: 'src/ui', origin: { kind: 'person' }, presentation: 'transcript' } as any)
  expect(r.text).toMatch(/src\/ui/)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/src/ui/a.ts', old_string: 'a', new_string: 'b' } as any))).toBe(false)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/src/api/b.ts', old_string: 'a', new_string: 'b' } as any))).toBe(true)
})

test('diff budget: the turn stops past the budget, a new message starts over', async ($, on) => {
  world(on, { diffBudget: { on: true, files: 2, lines: 500 } })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })

  await $.prompt.submit({ text: 'refactor' } as any)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } as any))).toBe(false)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/b.ts', old_string: 'a', new_string: 'b' } as any))).toBe(false)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/c.ts', old_string: 'a', new_string: 'b' } as any))).toBe(true)

  await $.prompt.submit({ text: 'go on' } as any)
  expect(blocked(await $.tool.call({ tool: 'Edit', file_path: '/p/c.ts', old_string: 'a', new_string: 'b' } as any))).toBe(false)
})
