// Puts the shared settings reader (tools/live.ts) inside each mod's own hooks file.
//
// Why not an import: older Claude Code versions (2.1.281, still common as the `claude` on PATH)
// only follow `$` into functions declared in the same file, and refuse the whole hooks module
// otherwise ("$ is followed only into a function declared in this same file, never across an
// import"). Pasting the reader in works on every version. build.ps1 runs this; edit tools/live.ts.
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'

const START = '// ----- live settings reader: generated from tools/live.ts by build.ps1, edit it there -----'
const END = '// ----- end of the live settings reader -----'
const IMPORT = /^import \{ liveState, pollLive \} from '\.\/live\.js'\r?\n/m

const src = readFileSync(new URL('./live.ts', import.meta.url), 'utf8')
  .replace(/^import type \{ EngineInterface \} from 'claude-code'\r?\n/m, '')
  .replace(/\bEngineInterface\b/g, 'LiveEngine')
  .replace(/^export /gm, '')
  .trim()

const block = `${START}\nimport type { EngineInterface as LiveEngine } from 'claude-code'\n\n${src}\n${END}\n`
let changed = 0

// every mod whose hooks module asks for the reader (its import line) or already holds it
import { readdirSync } from 'node:fs'

const targets = []

for (const mod of readdirSync(new URL('../mods/', import.meta.url))) {
  for (const file of ['register.ts', 'register.tsx']) {
    const p = new URL(`../mods/${mod}/hooks/${file}`, import.meta.url)

    if (!existsSync(p)) continue
    const t = readFileSync(p, 'utf8')

    if (t.includes(START) || IMPORT.test(t)) targets.push([mod, file])
  }
}

for (const [mod, file] of targets) {
  const path = new URL(`../mods/${mod}/hooks/${file}`, import.meta.url)
  const text = readFileSync(path, 'utf8')
  // the block takes the file's own line endings, so an unchanged reader leaves the file untouched
  const own = text.includes('\r\n') ? block.replace(/\r?\n/g, '\r\n') : block
  let next

  if (text.includes(START)) {
    const a = text.indexOf(START)
    const b = text.indexOf(END, a)

    if (b < 0) throw new Error(`${mod}: the live reader block has no end marker`)
    next = text.slice(0, a) + own + text.slice(b + END.length).replace(/^\r?\n/, '')
  } else if (IMPORT.test(text)) {
    next = text.replace(IMPORT, own)
  } else {
    throw new Error(`${mod}: neither the live reader block nor its import was found in ${file}`)
  }

  if (next !== text) {
    writeFileSync(path, next)
    changed++
  }

  // the old shared copy is no longer used
  const old = new URL(`../mods/${mod}/hooks/live.ts`, import.meta.url)

  if (existsSync(old)) rmSync(old)
}

console.log(`live reader inlined (${changed} file(s) updated)`)
