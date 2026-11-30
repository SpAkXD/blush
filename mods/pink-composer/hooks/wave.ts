import {
  abs,
  buffer,
  clamp,
  dt,
  exp,
  fract,
  length,
  max,
  picture,
  pointer,
  pointerCount,
  shader,
  shapes,
  sin,
  size,
  smoothstep,
  step,
  time,
  values,
  vec2,
  vec3,
  vec4,
} from 'claude-code/shader'
import type { Buffer } from 'claude-code/shader'

const v = values({
  strength: [0, 1],
  panel: [120, 600],
  r: [0, 1],
  g: [0, 1],
  b: [0, 1],
  count: [0, 14],
  speed: [0.3, 3],
  opacity: [0.2, 3],
})

const ease: Buffer = buffer({ size: [1, 1], float: 16 }, () => {
  const m = pointer(0)
  const old = ease.at(vec2(0, 0))
  const gap = max(m.at.x - v.panel, 0)
  const near = (1 - smoothstep(0, 340, gap)) * step(0.5, pointerCount)
  const follow = 1 - exp(-dt * 5)
  const tracked = step(0.5, pointerCount)
  const y = old.y + (m.at.y / size.y - old.y) * (1 - exp(-dt * 8)) * tracked

  return vec4(old.x + (near - old.x) * follow, y, 0, 1)
})

const layer: Buffer = buffer({ scale: 0.5 })

const bubbles = shapes(
  { count: 1, instances: 14, cover: 1, draw: 'points', into: layer, clear: true },
  (_vertex, instance) => {
    const x = fract(instance * 0.618 + 0.13) * 2 - 1 + 0.05 * sin(time * 0.4 * v.speed + instance * 1.7)
    const y = 0.85 * sin(time * 0.16 * v.speed + instance * 1.9)

    return { at: vec4(x, y, 0, 1), size: 22 + 40 * fract(instance * 0.382), hide: instance >= v.count }
  },
  spot => {
    const d = length(spot.coord - 0.5)
    const a = (1 - smoothstep(0.36, 0.5, d)) * 0.1 * v.opacity

    return vec4(vec3(v.r, v.g, v.b) * a, a)
  },
)

const sparks = shapes(
  { count: 1, instances: 5, cover: 1, draw: 'points', into: layer },
  (_vertex, instance) => {
    const x = fract(instance * 0.7236 + 0.21) * 2 - 1
    const y = fract(instance * 0.4142 + 0.55) * 1.6 - 0.8
    const tw = 0.5 + 0.5 * sin(time * 0.9 * v.speed + instance * 2.3)

    return { at: vec4(x, y, 0, 1), size: 24, a: tw, hide: v.count < 0.5 }
  },
  spot => {
    const c = vec2(spot.coord - 0.5)
    const arm = max(exp(-abs(c.x) * 34) * (1 - abs(c.y) * 2), exp(-abs(c.y) * 34) * (1 - abs(c.x) * 2))
    const a = clamp(arm, 0, 1) * spot.a.x * 0.45 * v.opacity

    return vec4(vec3(v.r, v.g, v.b) * a, a)
  },
)

export default shader({
  fps: 60,
  passes: [
    ease,
    layer,
    bubbles,
    sparks,
    picture(p => {
      const e = ease.at(vec2(0, 0))
      const k = e.x * v.strength
      const x = p.point.x
      const y = p.point.y
      const dy = y / size.y - e.y
      const focus = exp(-dy * dy * 60)
      const amp = 70 * k * focus
      const front = v.panel + amp * (0.85 + 0.15 * sin(y * 0.06 - time * 3))
      const dist = x - front
      const glow = exp(-abs(dist) * 0.05) * k * (0.04 + 0.96 * focus)
      const fill = (1 - smoothstep(-8, 8, dist)) * 0.12 * k * focus
      const a = clamp(glow * 0.6 + fill, 0, 0.75)
      const wave = vec4(vec3(v.r, v.g, v.b) * a, a)
      const art = layer.sample(p.uv)

      return vec4(art.rgb + wave.rgb, max(art.a, wave.a))
    }),
  ],
})
