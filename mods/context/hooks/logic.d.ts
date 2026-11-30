export type Settings = { warnOn: boolean; levels: number[]; loadHandoff: boolean; pinOn: boolean; rules: string }
export type Section = { id: string; text: string; scope: 'session' }

export const DEFAULT_LEVELS: number[]
export const MAX_RULES: number
export const HANDOFF_FILE: string
export const HANDOFF_MAX_AGE_MS: number
export const HANDOFF_MAX_CHARS: number
export const PROMPTS_KEPT: number
export const PROMPT_CHARS: number
export const FILES_KEPT: number

export function parseLevels(text: unknown): number[]
export function readSettings(live: unknown): Settings
export function levelFor(percent: number | undefined, levels: number[]): number
export function keepHidden(hidden: number, level: number): number
export function shouldWarn(level: number, hidden: number): boolean
export function colorFor(level: number, levels: number[]): 'suggestion' | 'claude' | 'warning' | 'error'
export function bandText(percent: number): string
export function oneLine(text: unknown, max: number): string
export function userPrompts(messages: unknown, count?: number, max?: number): string[]
export function relPath(root: string, path: string): string
export function changedPath(tool: string, input: unknown): string | undefined
export function addChanged(list: string[], path: string): string[]
export function stamp(date: Date): string
export function buildHandoff(args: { date: Date; prompts: string[]; files: string[] }): string
export function isFresh(mtimeMs: unknown, now: number): boolean
export function handoffSection(text: string): Section
export function rulesSection(rules: string): Section
export function extraSections(settings: Settings, handoffText: string | undefined): Section[]
export function joinPath(root: string, name: string): string
