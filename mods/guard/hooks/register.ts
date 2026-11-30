import type { EngineInterface, Register } from 'claude-code'

import { liveState, pollLive } from './live.js'
import { check, checkExtra, compileExtra, guardFileChange, KEYS, SELF_WHY, touchesGuard } from './rules.js'
import type { Extra } from './rules.js'

let enabled = true
let disabled = new Set<string>()
let extra: Extra[] = []

const applyLive = (live: Record<string, unknown>) => {
  enabled = live.enabled !== false
  const rules = live.rules !== null && typeof live.rules === 'object' ? (live.rules as Record<string, unknown>) : {}

  disabled = new Set(KEYS.filter(k => rules[k] === false))
  extra = compileExtra(live.extra)
}

// cwd: the folder the session's shell is in, so relative targets are judged where they really are
const verdict = (command: string, powershell: boolean, cwd: string | undefined) => {
  // the guard's own files stay protected even while the guard is switched off
  if (touchesGuard(command, powershell, 0, cwd?.replace(/\\/g, '/'))) return SELF_WHY
  if (!enabled) return undefined
  const hit = check(command, { powershell, disabled, cwd })

  if (hit !== undefined) return hit.why

  return checkExtra(extra, command)?.why
}

const deny = ($: EngineInterface, why: string) => ({
  deny: `${$.plugin.name}: blocked (${why}). Ask the user to run it themselves if it is really intended.`,
})

const failClosed = ($: EngineInterface) => ({
  deny: `${$.plugin.name}: the guard failed, so this command was blocked for safety.`,
})

// The folder the session runs in, or undefined when it can't be read.
async function sessionCwd($: EngineInterface): Promise<string | undefined> {
  try {
    return await $.session.cwd()
  } catch {
    return undefined
  }
}

// A settings file as it is now, to judge an edit on the whole result. Other files are not read.
async function current($: EngineInterface, path: string): Promise<string | undefined> {
  if (!/settings(?:\.local)?\.json$/i.test(path)) return undefined

  try {
    const text = await $.fs.read(path)

    return typeof text === 'string' ? text : undefined
  } catch {
    return undefined
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) applyLive(live)

    $.clock.every(2000, async () => {
      const changed = await pollLive($, state)

      if (changed !== undefined) applyLive(changed)
    })

    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const why = verdict(e.command, false, await sessionCwd($))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const why = verdict(e.command, true, await sessionCwd($))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  // Monitor runs a shell command too.
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const cwd = await sessionCwd($)
    const why = e.command === undefined ? undefined : (verdict(e.command, false, cwd) ?? verdict(e.command, true, cwd))

    return why === undefined ? next(e) : deny($, why)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  // File tools must not switch the guard off by rewriting its settings or code. For a settings file the
  // change is judged on the whole file as it would be after the edit.
  on('tool.call', { tool: 'Write' }, async ($, e, next) =>
    guardFileChange(e.file_path, await current($, e.file_path), e.content) ? deny($, SELF_WHY) : next(e),
  ).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const before = await current($, e.file_path)
    const after =
      before === undefined ? undefined : e.replace_all === true ? before.split(e.old_string).join(e.new_string) : before.replace(e.old_string, () => e.new_string)

    return guardFileChange(e.file_path, before, after) ? deny($, SELF_WHY) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : failClosed($)))

  on('tool.call', { tool: 'NotebookEdit' }, ($, e, next) => (guardFileChange(e.notebook_path, undefined, undefined) ? deny($, SELF_WHY) : next(e)))
    .catch(($, e, next) => (next.called ? next(e) : failClosed($)))
}
