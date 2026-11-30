import type { Register, SessionRateLimit } from 'claude-code'

import { liveState, pollLive } from './live.js'

type Opts = { enabled: boolean; show: 'both' | 'five' | 'week'; separator: string; resets: boolean }

const DEFAULTS: Opts = { enabled: true, show: 'both', separator: ' - ', resets: false }

let opts: Opts = DEFAULTS
let limits: SessionRateLimit[] = []
let isStale = false

const left = (iso: string | undefined) => {
  if (iso === undefined) return ''
  const ms = Date.parse(iso) - Date.now()

  if (!(ms > 0)) return ''
  const minutes = Math.round(ms / 60000)

  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)

  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

const render = (): string | undefined => {
  if (!opts.enabled) return undefined
  const five = limits.find(l => l.kind === 'five_hour')
  const week = limits.find(l => l.kind === 'seven_day')

  if (five === undefined && week === undefined) return undefined

  const pct = (l: SessionRateLimit | undefined) => {
    if (l === undefined) return '–'
    const reset = opts.resets ? left(l.resetsAt) : ''

    return `${Math.round(l.percentUsed)}%${reset === '' ? '' : ` (${reset})`}`
  }

  const parts = opts.show === 'five' ? [pct(five)] : opts.show === 'week' ? [pct(week)] : [pct(five), pct(week)]

  return (isStale ? '~' : '') + parts.join(opts.separator)
}

const applyOpts = (live: Record<string, unknown>) => {
  opts = {
    enabled: live.enabled !== false,
    show: live.show === 'five' || live.show === 'week' ? live.show : 'both',
    separator: typeof live.separator === 'string' ? live.separator.slice(0, 8) : DEFAULTS.separator,
    resets: live.resets === true,
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const state = await liveState($)
    const live = await pollLive($, state)

    if (live !== undefined) applyOpts(live)

    // Show the last known numbers at once, marked with ~ until fresh ones arrive.
    try {
      const saved = await $.store.get('limits')

      if (typeof saved === 'string') {
        limits = JSON.parse(saved)
        isStale = true
      }
    } catch {
      limits = []
    }

    $.ui.status(render())

    $.clock.every(2000, async () => {
      const changed = await pollLive($, state)

      if (changed !== undefined) {
        applyOpts(changed)
        $.ui.status(render())
      }
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (Array.isArray(e.rateLimits) && e.rateLimits.length > 0) {
      limits = e.rateLimits
      isStale = false

      try {
        await $.store.set('limits', JSON.stringify(limits))
      } catch {
        // the numbers still show; only the copy for the next session is lost
      }
    }

    $.ui.status(render())

    return next(e)
  })
}
