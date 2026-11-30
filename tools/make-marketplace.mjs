// Writes .claude-plugin/marketplace.json at the repository root, so anyone can install the mods
// straight from GitHub, on any OS, without the Blush app:
//   /plugin marketplace add SpAkXD/blush
//   /plugin install guard@blush
// Generated from each mod's own plugin.json; build.ps1 runs this.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const order = ['pink-composer', 'u', 'guard', 'turn-timer', 'alerts', 'context', 'ledger', 'workbench']
const mods = readdirSync(new URL('mods/', root)).filter(m => existsSync(new URL(`mods/${m}/.claude-plugin/plugin.json`, root)))
const sorted = [...order.filter(m => mods.includes(m)), ...mods.filter(m => !order.includes(m)).sort()]

const plugins = sorted.map(m => {
  const pj = JSON.parse(readFileSync(new URL(`mods/${m}/.claude-plugin/plugin.json`, root), 'utf8'))

  return { name: pj.name, source: `./mods/${m}`, description: pj.description, version: pj.version, author: pj.author, homepage: pj.homepage }
})

const doc = {
  name: 'blush',
  owner: { name: 'SpAkXD', url: 'https://github.com/SpAkXD/blush' },
  description: 'Themes, alerts, a safety guard and more for Claude Code and the Claude desktop app',
  plugins,
}

mkdirSync(new URL('.claude-plugin/', root), { recursive: true })
const file = new URL('.claude-plugin/marketplace.json', root)
const text = JSON.stringify(doc, null, 2) + '\n'
const before = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : ''

if (before !== text) writeFileSync(file, text)
console.log(`marketplace OK (${plugins.length} mods)`)
