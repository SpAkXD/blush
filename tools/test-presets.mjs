import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const presets = {
  Pink: ['#e0338a', '#140910', '#5a3049'],
  Lavender: ['#8b6cf0', '#0f0b18', '#3d3260'],
  Mint: ['#2fbf8f', '#08140f', '#1f3d33'],
  Sky: ['#3b9cf0', '#080f18', '#203a52'],
  Amber: ['#e0932f', '#140e07', '#4a3720'],
  Mono: ['#9aa0a6', '#0e0e10', '#35353b'],
}
for (const [label, [accent, bg, panel]] of Object.entries(presets)) {
  writeFileSync('/tmp/in.json', JSON.stringify({ label, accent, bg, panel }))
  const r = JSON.parse(execFileSync('node', ['tools/derive.mjs', 'mods/pink-composer', '/tmp/in.json']).toString())
  console.log(label, r.ok ? 'OK' : 'FAIL ' + r.error)
}
