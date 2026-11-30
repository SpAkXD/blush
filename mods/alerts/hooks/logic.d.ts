export type Pack = 'chime' | 'retro' | 'calm'
export type SoundEvent = 'done' | 'needs' | 'focus'
export type Platform = 'windows' | 'macos' | 'linux' | 'wsl' | 'unknown'

export type Settings = {
  needsYou: { on: boolean; after: number; permission: boolean; notify: boolean; sound: boolean }
  modelSwitch: { on: boolean }
  cacheTimer: { on: boolean; ttl: '5m' | '1h'; warn: number }
  sounds: { on: boolean; pack: Pack }
  speak: { on: boolean; maxChars: number; after: number }
  focus: { on: boolean; minutes: number }
}

export type Held = { turns: number; needs: number; models: number; cache: number }

export type FocusArgs = { kind: 'show' } | { kind: 'off' } | { kind: 'bad' } | { kind: 'start'; minutes: number }

export const DEFAULTS: Settings
export const PACKS: Pack[]
export const COLD_SHOW_MS: number
export const ALERT_GAP_MS: number
export const PS_SPEAK_COMMAND: string

export function readSettings(live: unknown): Settings
export function fmtDuration(ms: number): string
export function fmtClock(seconds: number): string
export function ttlSeconds(ttl: string): number
export function canAlert(now: number, lastAt: number): boolean
export function statusText(now: number, timers?: { focusUntil?: number; cacheUntil?: number }): string | undefined
export function cacheWarnDue(now: number, cacheUntil: number, warnSeconds: number, ttl: string, isWarned: boolean): boolean
export function cacheWarnText(leftMs: number): string
export function soundAsset(pack: string, event: SoundEvent): string
export function packOf(settings: Settings): Pack
export function parseFocusArgs(args: unknown): FocusArgs
export function meanwhile(held?: Partial<Held>): string
export function focusSummary(held?: Partial<Held>): string
export function describeAsk(tool: unknown, input: unknown): string
export function cleanForSpeech(answer: unknown, maxChars: number): string
export function psQuote(path: string): string
export function psPlayCommand(path: string): string
export function platformOf(platform: unknown, sysname: unknown): Platform
