// Runs the alerts mod's hooks in Claude Code's test kit (claude plugin test mods/alerts): no account,
// no model. The test stands for the engine beneath the mod and for the settings file Blush writes.
import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/t'

function world(on: any, features: Record<string, unknown>) {
  mock.env(on, { HOME })
  mock.store(on)
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  const seen = { toasts: [] as string[], notes: [] as string[], status: [] as (string | undefined)[], commands: [] as string[] }
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/alerts.json')

  on('fs.stat', (_: any, e: any) => {
    if (isLive(e.path)) return { value: { kind: 'file', mtimeMs: 1, size: 100 } }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.read', (_: any, e: any) => {
    if (isLive(e.path)) return { value: JSON.stringify({ features }) }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', (_: any, e: any) => {
    seen.notes.push(e.text)
    return { value: { isSent: true, channel: 'terminal' } }
  })
  on('ui.status', (_: any, e: any) => {
    seen.status.push(e.text)
    return { value: undefined }
  })
  on('command.register', (_: any, e: any) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('audio.play', () => ({ value: undefined }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))

  return { clock, seen }
}

const turn = (ms: number, model = 'claude-opus') => ({ answer: 'Done.', durationMs: ms, isAborted: false, turnId: 't' + ms, reason: 'answer' as const, usage: { model } as any })

test('all off: nothing shows and no command is added', async ($, on) => {
  const { seen } = world(on, {})

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.turn.complete(turn(90_000) as any)

  expect(seen.toasts).toEqual([])
  expect(seen.notes).toEqual([])
  expect(seen.commands).toEqual([])
  expect(seen.status.filter(s => s !== undefined)).toEqual([])
})

test('needs-you: a long turn notifies once, a short one does not', async ($, on) => {
  const { clock, seen } = world(on, { needsYou: { on: true, after: 20, permission: true, notify: true, sound: false } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.turn.complete(turn(5_000) as any)
  expect(seen.notes.length).toBe(0)

  await $.turn.complete(turn(45_000) as any)
  await clock.settle()
  expect(seen.notes.length).toBe(1)
})

test('model switch: a different model is announced', async ($, on) => {
  const { clock, seen } = world(on, { modelSwitch: { on: true } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.turn.complete(turn(1_000, 'claude-opus-5-5') as any)
  await $.turn.complete(turn(1_000, 'claude-sonnet-5-5') as any)
  await clock.settle()

  expect(seen.toasts.some(t => /opus-5-5.*sonnet-5-5/i.test(t))).toBe(true)
})

test('focus: the command is added only when focus mode is on', async ($, on) => {
  const { seen } = world(on, { focus: { on: true, minutes: 25 } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })

  expect(seen.commands).toContain('focus-timer')
})
