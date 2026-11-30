// Runs the ledger mod's hooks in Claude Code's test kit (claude plugin test mods/ledger).
import { expect, mock, test } from 'claude-code/testing'

function world(on: any, features: Record<string, unknown>) {
  mock.env(on, { HOME: '/home/t' })
  mock.store(on)
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 30, 10, 0) })
  const seen = { commands: [] as string[], toasts: [] as string[], writes: [] as string[] }
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/ledger.json')

  on('fs.stat', (_: any, e: any) => {
    if (isLive(e.path)) return { value: { kind: 'file', mtimeMs: 1, size: 100 } }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.read', (_: any, e: any) => {
    if (isLive(e.path)) return { value: JSON.stringify({ features }) }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.write', (_: any, e: any) => {
    seen.writes.push(String(e.path))
    return { value: undefined }
  })
  on('command.register', (_: any, e: any) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.root', () => ({ value: '/p/shop' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))

  return { clock, seen }
}

const run = (command: string, args = '') => ({ command, args, origin: { kind: 'person' }, presentation: 'transcript' }) as any

test('all off: no commands', async ($, on) => {
  const { seen } = world(on, {})

  await $.session.start({ cwd: '/p/shop', surface: 'terminal', isInteractive: true })
  await $.session.measure({ context: { window: 200000 }, rateLimits: [], cost: { usd: 3 }, changed: ['cost'] } as any)

  expect(seen.commands).toEqual([])
})

test('spend: cost adds up and /ledger shows it; the budget alert fires once', async ($, on) => {
  const { clock, seen } = world(on, { spend: { on: true, daily: 1, weekly: 0 } })

  await $.session.start({ cwd: '/p/shop', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toContain('ledger')
  await $.session.measure({ context: { window: 200000 }, rateLimits: [], cost: { usd: 0.4 }, changed: ['cost'] } as any)
  await $.session.measure({ context: { window: 200000 }, rateLimits: [], cost: { usd: 1.6 }, changed: ['cost'] } as any)
  await $.session.measure({ context: { window: 200000 }, rateLimits: [], cost: { usd: 2.5 }, changed: ['cost'] } as any)
  await clock.settle()

  const r = await $.command.run(run('ledger'))
  expect(r.text).toMatch(/\$2\.\d\d|\$2\.50|2\.5/)
  expect(seen.toasts.filter(t => /budget|passed/i.test(t)).length).toBe(1)
})

test('diary: a turn that changed files is listed by /diary', async ($, on) => {
  const { clock } = world(on, { diary: { on: true } })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/p/shop', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: 'Fix the checkout button' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/p/shop/src/cart.ts', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'Fixed.', durationMs: 4000, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await clock.settle()

  const r = await $.command.run(run('diary'))
  expect(r.text).toMatch(/checkout button/)
  expect(r.text).toMatch(/cart\.ts/)
})
