import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

// Turns the three colours picked in the manager (accent, background, typing bar and panels) into a theme
// Claude Desktop will paint. Colours that can't work as picked (a light background, a bar darker than the
// background, text that would be unreadable) are not refused: the closest readable version is searched
// for, keeping each colour's hue and darkening or lightening it step by step, and the result says what it
// changed so the manager can show the colours it really used.

const [, , modDir, inputPath] = process.argv
const out = o => process.stdout.write(JSON.stringify(o))

const toRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const luminance = hex => {
  const [r, g, b] = toRgb(hex).map(v => {
    const c = v / 255

    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const valid = hex => typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)

try {
  const hooks = join(modDir, 'hooks')
  const { deriveCfg, buildDef, mix } = await import(pathToFileURL(join(hooks, 'theme-def.js')).href)
  const { makeColors } = await import(pathToFileURL(join(hooks, 'make-colors.js')).href)
  const input = JSON.parse(readFileSync(inputPath, 'utf8'))

  for (const k of ['accent', 'bg', 'panel']) {
    if (!valid(input[k])) throw new Error(`The ${k === 'bg' ? 'background' : k === 'panel' ? 'typing bar colour' : 'accent'} isn't a colour like #e0338a.`)
  }

  // one candidate: a theme Desktop paints, or the reason it won't (makeColors throws for colours in the wrong order)
  const attempt = colours => {
    const cfg = deriveCfg({ ...input, ...colours })

    try {
      const { problems, theme } = makeColors(buildDef(cfg))
      const blocking = problems.filter(line => line.startsWith("Desktop won't paint"))

      return { cfg, theme, problems, blocking }
    } catch (error) {
      return { cfg, problems: [], blocking: [String(error && error.message ? error.message : error)] }
    }
  }

  // darken a colour (keeping its hue) until it is at most this bright
  const darkTo = (hex, max) => {
    let c = hex

    for (let i = 0; i < 40 && luminance(c) > max; i++) c = mix(c, '#000000', 0.08)

    return c
  }

  // Candidates, closest to what was picked first: as picked; then the background and bar darkened in steps,
  // the bar kept lighter than the background; then the accent lightened as well.
  const picked = { accent: input.accent, bg: input.bg, panel: input.panel }
  const candidates = [picked]

  for (const bgMax of [0.03, 0.015, 0.008]) {
    for (const panelMax of [0.14, 0.09, 0.06, 0.04]) {
      const bg = darkTo(picked.bg, bgMax)
      let panel = darkTo(picked.panel, panelMax)

      // the bar has to stay a step lighter than the background, or the surfaces run the wrong way
      if (luminance(panel) <= luminance(bg) * 1.5 + 0.004) panel = mix(bg, mix(picked.panel, '#ffffff', 0.35), 0.3)
      for (const accentLift of [0, 0.25, 0.45]) {
        candidates.push({ bg, panel, accent: accentLift === 0 ? picked.accent : mix(picked.accent, '#ffffff', accentLift) })
      }
    }
  }

  let first

  for (const colours of candidates) {
    const r = attempt(colours)

    first ??= r
    if (r.blocking.length > 0) continue
    const changed = colours.accent !== picked.accent || colours.bg !== picked.bg || colours.panel !== picked.panel

    out({ ok: true, cfg: r.cfg, theme: r.theme, soft: r.problems.length, adjusted: changed ? colours : undefined })
    process.exit(0)
  }

  out({ ok: false, error: first.blocking[0].replace("Desktop won't paint this theme, because ", 'Contrast too low: '), cfg: first.cfg })
} catch (error) {
  out({ ok: false, error: String(error && error.message ? error.message : error).slice(0, 400) })
}
