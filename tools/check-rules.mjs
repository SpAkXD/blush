// The guard's rule names live in mods/guard/hooks/rules.js (KEYS). The manager (Live.cs GuardRules)
// the window (index.html: labels and preview data) and the terminal app (terminal/Program.cs
// GuardLabels) must list exactly the same ones.
// build.ps1 runs this and stops the build when they drift apart.
import { readFileSync } from 'node:fs'
import { KEYS } from '../mods/guard/hooks/rules.js'

const want = [...KEYS].sort().join(',')
const live = readFileSync(new URL('../Live.cs', import.meta.url), 'utf8')
const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8')
const term = readFileSync(new URL('../terminal/Program.cs', import.meta.url), 'utf8')
// object keys written as  name:'…'  or  name:true
const keysOf = text => [...text.matchAll(/(?:^|[{,])\s*([a-zA-Z]+)\s*:/g)].map(m => m[1])

const found = {
  'Live.cs GuardRules': (live.match(/GuardRules\s*=\s*\{([^}]*)\}/) ?? [])[1]?.match(/"([a-zA-Z]+)"/g)?.map(x => x.slice(1, -1)),
  'index.html labels': keysOf((html.match(/const R\s*=\s*\{([^}]*)\}/) ?? [])[1] ?? ''),
  'index.html preview rules': keysOf((html.match(/rules:\s*\{([^}]*)\}/) ?? [])[1] ?? ''),
  'terminal/Program.cs GuardLabels': [...((term.match(/GuardLabels\s*=\s*new\(\)\s*\{([^}]*)\}/) ?? [])[1] ?? '').matchAll(/\["([a-zA-Z]+)"\]/g)].map(m => m[1]),
}

let bad = 0

for (const [where, keys] of Object.entries(found)) {
  const got = [...new Set((keys ?? []).filter(k => k !== 'true' && k !== 'false'))].sort().join(',')

  if (got !== want) {
    bad++
    console.log(`Guard rules differ in ${where}:\n  rules.js: ${want}\n  there:    ${got}`)
  }
}

console.log(bad === 0 ? `guard rule list OK (${KEYS.length} rules in all places)` : `${bad} place(s) out of step`)
process.exit(bad === 0 ? 0 : 1)
