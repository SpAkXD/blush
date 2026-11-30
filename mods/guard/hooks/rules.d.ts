export type Extra = { pattern: RegExp; why: string }

export function check(command: string, options?: { powershell?: boolean; disabled?: Set<string>; cwd?: string }): { key: string; why: string } | undefined
export function compileExtra(list: unknown): Extra[]
export function checkExtra(extra: Extra[], command: string): Extra | undefined
export const KEYS: string[]
export function touchesGuard(command: unknown, powershell?: boolean, depth?: number, startCwd?: string, dialect?: 'sh' | 'ps' | 'cmd'): boolean
export function guardFileChange(path: unknown, before: string | undefined, after: string | undefined): boolean
export const SELF_WHY: string
