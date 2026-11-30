const toRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

const toHex = rgb =>
  '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')

export function mix(a, b, t) {
  const x = toRgb(a)
  const y = toRgb(b)

  return toHex(x.map((v, i) => v + (y[i] - v) * t))
}

export function deriveCfg(input) {
  const { accent, bg, panel } = input

  return {
    label: input.label || 'Custom',
    accent,
    dark: {
      s0: bg,
      s1: mix(bg, panel, 0.4),
      s2: panel,
      tp: mix('#ffffff', accent, 0.1),
      ts: mix('#ffffff', accent, 0.3),
      tm: mix('#ffffff', accent, 0.4),
    },
    light: {
      s0: mix(accent, '#ffffff', 0.8),
      s1: mix(accent, '#ffffff', 0.84),
      s2: mix(accent, '#ffffff', 0.89),
      tp: mix(accent, '#000000', 0.85),
      ts: mix(accent, '#000000', 0.7),
      tm: mix(accent, '#000000', 0.62),
    },
    animation: input.animation !== false,
    bubbles: Math.max(0, Math.min(14, Math.round(input.bubbles ?? 8))),
    speed: Math.max(0.3, Math.min(3, input.speed ?? 1)),
    opacity: Math.max(0.2, Math.min(3, input.opacity ?? 1)),
    wave: {
      enabled: !!(input.wave && input.wave.enabled === true),
      strength: Math.max(0.1, Math.min(1, input.wave?.strength ?? 1)),
      panel: Math.max(120, Math.min(600, Math.round(input.wave?.panel ?? 300))),
    },
  }
}

export function buildDef(cfg) {
  const d = cfg.dark
  const l = cfg.light

  return {
    label: cfg.label,
    roles: { accent: cfg.accent, danger: '#c0392b', success: '#3f8a52', warning: '#a86f14', pro: '#8a4fb0' },
    light: {
      gray: {
        anchors: {
          'surface-0': l.s0,
          'surface-1': l.s1,
          'surface-2': l.s2,
          'text-primary': l.tp,
          'text-secondary': l.ts,
          'text-muted': l.tm,
        },
      },
    },
    dark: {
      gray: {
        anchors: {
          'surface-0': d.s0,
          'surface-1': d.s1,
          'surface-2': d.s2,
          'surface-3': d.s2,
          'text-primary': d.tp,
          'text-secondary': d.ts,
          'text-muted': d.tm,
        },
      },
    },
  }
}
