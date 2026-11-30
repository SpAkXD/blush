import type { Register } from 'claude-code'

import { liveState, pollLive } from './live.js'

let enabled = true
let seconds = 120

const applyLive = (live: Record<string, unknown>) => {
  enabled = live.enabled !== false
  seconds = Math.max(5, Math.min(7200, Number(live.seconds) || 120))
}

export const register: Register = on => {
  let startedAt = 0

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

  on('prompt.submit', async ($, e, next) => {
    startedAt = await $.clock.now()

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (enabled && startedAt > 0) {
      const took = Math.round(((await $.clock.now()) - startedAt) / 1000)

      if (took > seconds) {
        $.ui.toast(`That turn took ${Math.floor(took / 60)}m ${took % 60}s`)
      }
    }

    return next(e)
  })
}
