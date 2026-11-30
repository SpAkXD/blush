import type { makeColors } from './make-colors.js'

export type Palette = { s0: string; s1: string; s2: string; tp: string; ts: string; tm: string }

export type Cfg = {
  label: string
  accent: string
  dark: Palette
  light: Palette
  animation: boolean
  bubbles: number
  speed: number
  opacity: number
  wave: Wave
}

export type Wave = { enabled: boolean; strength: number; panel: number }

export type ThemeInput = {
  label?: string
  accent: string
  bg: string
  panel: string
  animation?: boolean
  bubbles?: number
  speed?: number
  opacity?: number
  wave?: Partial<Wave>
}

export function mix(a: string, b: string, t: number): string
export function deriveCfg(input: ThemeInput): Cfg
export function buildDef(cfg: Cfg): Parameters<typeof makeColors>[0]
