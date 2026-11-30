// Types for logic.js (the ledger's pure helpers).

export type Settings = {
  spend: { on: boolean; daily: number; weekly: number }
  time: { on: boolean; breakAfter: number }
  diary: { on: boolean }
  apologies: { on: boolean }
}
export type Totals = { usd: number; ms: number }
export type Day = Totals & { apol: number; corr: number; p: Record<string, Totals> }
export type Sum = { usd: number; ms: number; apol: number; corr: number }
export type Summary = { today: Sum; week: Sum; top: (Totals & { project: string })[] }
export type Streak = { start: number; last: number }
export type DiaryEntry = { t: number; d: string; p: string; q: string; f: string[] }

export const MINUTE: number
export const THINK_MS: number
export const BREAK_GAP_MS: number
export const KEEP_DAYS: number
export const DIARY_CAP: number
export const MILESTONES: number[]
export const DAY_PREFIX: string

export function readSettings(live: unknown): Settings
export function anyOn(s: Settings): boolean
export function dateKey(ms: number): string
export function addDays(key: string, n: number): string
export function weekStart(key: string): string
export function weekDays(key: string): string[]
export function isDateKey(s: string): boolean
export function hhmm(ms: number): string
export function asDay(v: unknown): Day
export function addToDay(day: unknown, project: string, add: { usd?: number; ms?: number; apol?: number; corr?: number }): Day
export function costDelta(last: number | undefined, usd: number): number
export function thinkGap(lastEnd: number, now: number): number
export function noteActivity(streak: unknown, from: number, to: number, breakMs: number): { streak: Streak; nudge: number | undefined }
export function isApology(answer: unknown): boolean
export function isCorrection(text: unknown): boolean
export function crossed(before: number, after: number, marks?: number[]): number | undefined
export function budgetDue(sent: string | undefined, period: string, budget: number, total: number): boolean
export function budgetMark(period: string, budget: number): string
export function fmtUsd(usd: number): string
export function fmtDuration(ms: number): string
export function projectName(root: string): string
export function relPath(root: string, file: string): string
export function summarize(days: Record<string, unknown>, today: string, top?: number): Summary
export function ledgerLines(s: Summary, show: { spend: boolean; time: boolean; apologies: boolean }): string[]
export function timesheetCsv(days: Record<string, unknown>, today: string, n?: number): string
export function diaryDate(args: string, today: string): string | undefined
export function diaryEntry(at: number, project: string, prompt: string, files: string[]): DiaryEntry
export function asDiary(v: unknown): DiaryEntry[]
export function trimDiary(list: unknown, today: string): DiaryEntry[]
export function diaryText(list: unknown, date: string): string
export function staleDayKeys(keys: string[], today: string): string[]
export function trimSessions(map: unknown, now: number): Record<string, { usd: number; at: number }>
