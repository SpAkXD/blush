// The manager and `claude plugin update` tell a mod's code changed only by its version number.
// This keeps a fingerprint of each mod's code (hooks and manifest, version left out) in
// tools/mod-hashes.json and stops the build when the code changed but the version didn't.
// build.ps1 runs it after pasting tools/live.ts into the mods (tools/inline-live.mjs).
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// a real path even when the folder has spaces or other characters a URL escapes
const root = fileURLToPath(new URL('..', import.meta.url))
const mods = join(root, 'mods')
const store = join(root, 'tools', 'mod-hashes.json')
const saved = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : {}

// every file under a folder, as sorted relative paths (tests are not shipped code)
const files = (dir, rel = '') =>
  readdirSync(join(dir, rel))
    .sort()
    .flatMap(n => {
      const r = rel === '' ? n : rel + '/' + n

      if (n === 'tests' || n === 'node_modules') return []

      return statSync(join(dir, r)).isDirectory() ? files(dir, r) : [r]
    })

let bad = 0
const next = {}

for (const mod of readdirSync(mods).sort()) {
  const manifest = join(mods, mod, '.claude-plugin', 'plugin.json')

  if (!existsSync(manifest)) continue
  const pj = JSON.parse(readFileSync(manifest, 'utf8'))
  const hash = createHash('sha256')

  for (const f of files(join(mods, mod))) {
    // line endings don't change behaviour; neither does the version itself
    let text = readFileSync(join(mods, mod, f), 'utf8').replace(/\r\n/g, '\n')

    if (f === '.claude-plugin/plugin.json') text = JSON.stringify({ ...pj, version: undefined })
    hash.update(f + '\0' + text + '\0')
  }

  const digest = hash.digest('hex').slice(0, 16)
  const before = saved[mod]

  if (before !== undefined && before.hash !== digest && before.version === pj.version) {
    bad++
    console.log(`${mod}: its code changed but its version is still ${pj.version}. Raise the version in mods/${mod}/.claude-plugin/plugin.json.`)
    next[mod] = before
  } else {
    next[mod] = { hash: digest, version: pj.version }
  }
}

if (bad === 0) writeFileSync(store, JSON.stringify(next, null, 2) + '\n')
console.log(bad === 0 ? `mod versions OK (${Object.keys(next).length} mods)` : `${bad} mod(s) need a version bump`)
process.exit(bad === 0 ? 0 : 1)
