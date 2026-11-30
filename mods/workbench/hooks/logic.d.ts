export type Settings = { snapshot: { on: boolean; every: number }; format: { on: boolean; rules: string } }
export type Rule = { exts: string[]; argv: string[] }
export type Snap = { sha: string; time: number; reason: string; ref: string }

export const DEFAULT_RULES: string
export const KEEP: number
export const RISKY: RegExp

export function readSettings(live: unknown): Settings
export function splitArgs(text: string): string[] | undefined
export function parseRules(text: string): Rule[]
export function matchRule(rules: Rule[], file: string): { rule: Rule; ext: string } | undefined
export function buildArgv(argv: string[], file: string): string[]
export function formatterName(cmd: string): string
export function cmdFallback(argv: string[]): string[] | undefined
export function isAbsolute(p: string): boolean
export function resolvePath(cwd: string, file: string): string
export function isInside(root: string, file: string): boolean
export function relativeTo(root: string, file: string): string
export function looksWindows(cwd: string): boolean
export function isRisky(command: unknown): boolean
export function isDue(list: Snap[], now: number, everyMin: number): boolean
export function prune(list: Snap[], keep?: number): { kept: Snap[]; dropped: Snap[] }
export function parseUndoArgs(args: string): { kind: 'list' } | { kind: 'restore'; n: number } | { kind: 'bad' }
export function ago(ms: number): string
export function clock(time: number, now: number): string
export function describe(snap: Snap, now: number): string
export function listText(list: Snap[], now: number, repo: string): string
export function reasonFor(tool: string, input: Record<string, unknown>, root: string): string
export function firstLine(text: string): string | undefined
