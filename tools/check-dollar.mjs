// Every Claude Code version must be able to load the mods. Their mod checkers differ: 2.1.281
// refused a hooks module that passed `$` to a function imported from another file, which 2.1.330
// and 2.1.332 accepted. So the build holds the mods to the strictest form every version takes:
//
//   any function that receives `$` is a plain `function name(` declared in the same file.
//
// No imported helper, no `const name = ($) =>` arrow helper. Hook callbacks passed to on(...)
// and .catch(...) are fine: they are written inline. build.ps1 runs this.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const mods = fileURLToPath(new URL('../mods', import.meta.url))
const problems = []

for (const mod of readdirSync(mods)) {
  let files

  try {
    files = readdirSync(join(mods, mod, 'hooks')).filter(f => /\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts'))
  } catch {
    continue
  }

  for (const f of files) {
    const text = readFileSync(join(mods, mod, 'hooks', f), 'utf8')
    const lines = text.split(/\r?\n/)
    const declared = new Set([...text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\(/gm)].map(m => m[1]))

    lines.forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return

      // an arrow or function expression that takes $ and is stored in a name: a helper written the wrong way
      const arrow = line.match(/(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\(\s*\$\s*[:,)]/)

      if (arrow) problems.push(`${mod}/hooks/${f}:${i + 1}: "${arrow[1]}" takes $ but is an arrow function; write it as: function ${arrow[1]}($, ...)`)

      // a call that hands $ on: the callee must be a function declared in this file
      for (const m of line.matchAll(/([A-Za-z_][\w.]*)\s*\(\s*\$\s*[,)]/g)) {
        const name = m[1]

        if (name === 'async' || name === 'function') continue // ($, e, next) => hook parameters
        if (name.includes('.')) {
          problems.push(`${mod}/hooks/${f}:${i + 1}: $ is passed to "${name}", which isn't a function declared in this file`)
          continue
        }

        if (!declared.has(name)) problems.push(`${mod}/hooks/${f}:${i + 1}: $ is passed to "${name}", which isn't a plain function declared in this file`)
      }
    })
  }
}

if (problems.length > 0) {
  console.log('Some Claude Code versions would refuse these mods:\n  ' + problems.join('\n  '))
  process.exit(1)
}

console.log('mods use $ the way every Claude Code version accepts')
