// Runs the context mod's hooks in Claude Code's test kit (claude plugin test mods/context).
import { expect, mock, test } from 'claude-code/testing'

function world(on: any, features: Record<string, unknown>) {
  mock.env(on, { HOME: '/home/t' })
  mock.store(on)
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  const seen = { commands: [] as string[], toasts: [] as string[] }
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/context.json')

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
  on('session.root', () => ({ value: '/p' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
  on('prompt.compose', () => ({ sections: [{ id: 'engine', text: 'base', scope: 'shared' }] }))

  return { clock, seen }
}

const BAND = { plugin: 'context', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80 } } as const
const COMPOSE = { model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] } as any

test('all off: no band, no command, the prompt untouched', async ($, on) => {
  const { clock, seen } = world(on, {})

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.session.measure({ context: { window: 200000, percent: 92 }, rateLimits: [], changed: ['context'] } as any)
  await clock.settle()
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)

  expect(await ui.find({ type: 'Text', text: /Context/ })).toBeUndefined()
  await ui.unmount()
  expect(seen.commands).toEqual([])
  const composed = await $.prompt.compose(COMPOSE)
  expect(composed.sections.map((s: any) => s.id)).toEqual(['engine'])
})

test('context warning: a band shows past a level, with its buttons', async ($, on) => {
  const { clock, seen } = world(on, { contextWarn: { on: true, levels: '70,85,95', loadHandoff: false } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toContain('handoff')
  await $.session.measure({ context: { window: 200000, percent: 86 }, rateLimits: [], changed: ['context'] } as any)
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as any)
    expect((await ui.find({ type: 'Text', text: /86%/ }))?.text).toMatch(/Context 86% full/)
    expect(await ui.find({ type: 'Button', text: /Compact/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: /Hand off/ })).toBeDefined()
    await ui.unmount()
  }
})

test('pinned rules: added to the system prompt as a session section', async ($, on) => {
  const { clock } = world(on, { pinRules: { on: true, rules: 'Always answer in English.' } })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const composed = await $.prompt.compose(COMPOSE)
  const pinned = composed.sections.find((s: any) => /pinned/.test(s.id))

  expect(pinned?.text).toMatch(/Always answer in English\./)
  expect(pinned?.scope).toBe('session')
})
