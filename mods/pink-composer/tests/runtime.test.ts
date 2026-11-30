// Runs the theme mod's hooks in Claude Code's test kit (claude plugin test mods/pink-composer):
// a project folder with its own colours gets them, any other folder the main look.
import { expect, mock, test } from 'claude-code/testing'

const look = (label: string) => ({ v: 1, id: 'mod-theme', label, inputs: { dark: { 'gray-0': '#000000' } } })

function world(on: any, root: string) {
  mock.env(on, { HOME: '/home/t' })
  mock.store(on)
  mock.clock(on, { now: 1_700_000_000_000 })
  const sets: any[] = []
  const isLive = (path: string) => String(path).split('\\').join('/').endsWith('/my-mods/live/pink-composer.json')
  const live = {
    cfg: { accent: '#e0338a', animation: false, wave: { enabled: false } },
    theme: look('Main'),
    projects: [
      { path: 'C:/code/shop', theme: look('Shop') },
      { path: 'C:/code/shop/admin', theme: look('Admin') },
    ],
  }

  on('fs.stat', (_: any, e: any) => {
    if (isLive(e.path)) return { value: { kind: 'file', mtimeMs: 1, size: 100 } }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('fs.read', (_: any, e: any) => {
    if (isLive(e.path)) return { value: JSON.stringify(live) }
    throw Object.assign(new Error('ENOENT: ' + e.path), { code: 'ENOENT' })
  })
  on('theme.set', (_: any, e: any) => {
    sets.push(e)
    return { value: { isDrawn: true, requestId: 'r' } }
  })
  on('ui.status', () => ({ value: undefined }))
  on('session.root', () => ({ value: root }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))

  return sets
}

const labelOf = (sets: any[]) => JSON.stringify(sets.at(-1)).match(/"label":"(\w+)"/)?.[1]

test('a project folder gets its own colours', async ($, on) => {
  const sets = world(on, 'C:\\code\\shop\\web')
  await $.session.start({ cwd: 'C:\\code\\shop\\web', surface: 'desktop', isInteractive: true })
  expect(labelOf(sets)).toBe('Shop')
})

test('the deepest matching project wins', async ($, on) => {
  const sets = world(on, 'C:/code/shop/admin')
  await $.session.start({ cwd: 'C:/code/shop/admin', surface: 'desktop', isInteractive: true })
  expect(labelOf(sets)).toBe('Admin')
})

test('any other folder gets the main look', async ($, on) => {
  const sets = world(on, 'C:/code/shopping')
  await $.session.start({ cwd: 'C:/code/shopping', surface: 'desktop', isInteractive: true })
  expect(labelOf(sets)).toBe('Main')
})
