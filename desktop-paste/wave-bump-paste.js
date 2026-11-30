// Claude wave bump v3, paste-in version for the Claude desktop app.
// Paste this whole file into the app's Developer Tools console. It lasts until the window reloads.
;(function () {
  var sh = new CSSStyleSheet()
  sh.replaceSync("/* Pink Wave Bump v3: only rows near the cursor are styled; everything else costs nothing. */\n\n.wb-row {\n  transform-origin: left center;\n}\n\n.wb-row.wb-live {\n  position: relative;\n  isolation: isolate;\n  will-change: transform;\n  color: color-mix(in srgb, currentcolor calc((1 - var(--wb-p, 0)) * 100%), #ff94c8);\n  text-shadow: 0 0 12px rgba(255, 61, 154, calc(0.28 * var(--wb-p, 0)));\n}\n\n/* Soft pink aura, drawn only while a row is moving. */\n.wb-row.wb-live::before {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  z-index: -1;\n  border-radius: inherit;\n  pointer-events: none;\n  opacity: calc(var(--wb-p, 0) * var(--wb-aura, 0.5775));\n  background: linear-gradient(\n    90deg,\n    rgba(255, 46, 147, 0.14) 0%,\n    rgba(255, 110, 199, 0.06) 45%,\n    rgba(255, 110, 199, 0.01) 82%,\n    transparent 100%\n  );\n  box-shadow:\n    inset 0 0 0 1px rgba(255, 61, 154, 0.34),\n    inset 1px 0 0 rgba(255, 117, 181, 0.32);\n}\n\nhtml[data-wave-bump-side=\"left\"] .wb-row.wb-live::before {\n  background: linear-gradient(\n    270deg,\n    rgba(255, 46, 147, 0.14) 0%,\n    rgba(255, 110, 199, 0.06) 45%,\n    rgba(255, 110, 199, 0.01) 82%,\n    transparent 100%\n  );\n}\n\n#wb-wave {\n  position: fixed;\n  left: 0;\n  top: 0;\n  pointer-events: none;\n  z-index: 2147483000;\n  display: none;\n  will-change: transform;\n}\n")
  document.adoptedStyleSheets = [].concat(Array.prototype.slice.call(document.adoptedStyleSheets), [sh])
})()

;(function () {
  'use strict'

  var VERSION = '3.0.1'

  // One copy only.
  if (document.documentElement.dataset.waveBump) return
  document.documentElement.dataset.waveBump = VERSION

  // ---- settings (the spec's tuned defaults, with the background wave kept small) --------------
  var RANGE = 135 // px: vertical distance from the cursor within which rows react
  var BUMP = 14 // px: maximum sideways push at the wave peak
  var PEAK_SCALE = 1.02 // slight lift at the peak (origin: left center)
  var GLOW = 0.35 // glow factor for the row aura
  var Y_RATE = 16 // exponential speed of cursor Y tracking
  var ENTER_RATE = 10 // wave strength 0 -> 1 on pointer enter
  var LEAVE_RATE = 7 // wave strength 1 -> 0 on pointer leave
  var SIDE = 'right' // edge of the sidebar the background wave sits on: 'right' or 'left'
  var WAVE = true // draw the background wave
  var WAVE_BULGE = 0.22 // how far the wave swells out, in button heights
  var WAVE_HEIGHT = 0.9 // half-height of the wave in button heights
  var WAVE_GLOW = 0.22 // visibility of the wave
  // ----------------------------------------------------------------------------------------------

  var MAX_LEFT = 560
  var STEP = 0.05 // style variables change in steps of this size, so text and auras repaint less often
  var ROWS =
    'a[href^="/chat/"],a[href^="/code"],a[href^="/project/"],a[href^="/projects"],a[href^="/recents"],' +
    'a[href^="/artifacts"],a[href^="/new"],a[href^="/customize"],a[href^="/cowork"],a[href^="/scheduled"],a[href^="/plugins"]'

  var motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  var reduced = !!(motionQuery && motionQuery.matches)

  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', function (e) {
      reduced = e.matches
    })
  }
  var root = document.documentElement

  root.dataset.waveBumpSide = SIDE
  root.style.setProperty('--wb-aura', String((0.35 + 0.65 * GLOW).toFixed(4)))

  var sb = null // { el, left, right, top, bottom }
  var items = []
  var dirty = true
  var lastMeasure = 0
  var hovering = false
  var targetY = 0
  var currentY = 0
  var strength = 0
  var running = false
  var lastTime = 0
  var rowH = 32
  var isDark = true
  var lastDark = 0
  var observed = null
  var mo = null
  var ro = null

  var wave = null
  var wctx = null
  var W = 0
  var H = 0
  var dpr = 1
  var waveShown = false

  // Smooth cosine bell curve: zero slope at the peak and at the edges.
  function bell(distance, range) {
    if (distance >= range) return 0

    return 0.5 * (1 + Math.cos(Math.PI * (distance / range)))
  }

  function resetItem(it) {
    if (it.p !== 0 || it.live) {
      it.el.style.transform = ''
      it.el.style.removeProperty('--wb-p')
      it.el.classList.remove('wb-live')
      it.p = 0
      it.live = false
      it.q = -1
    }
  }

  // ---- finding the sidebar and its rows (selector first, then geometry) -------------------------

  function isRowSize(r) {
    return r.height >= 22 && r.height <= 64 && r.width > 90
  }

  function findSidebarFrom(el) {
    var hops = 0

    while (el && el !== document.body && hops < 16) {
      var r = el.getBoundingClientRect()

      if (r.left <= 2 && r.height >= innerHeight * 0.8 && r.width >= 150 && r.width <= MAX_LEFT) return el
      el = el.parentElement
      hops++
    }

    return null
  }

  function locateSidebar() {
    var guess = null
    var list = document.querySelectorAll(ROWS)

    for (var i = 0; i < list.length && !guess; i++) {
      var r = list[i].getBoundingClientRect()

      if (r.left < MAX_LEFT && isRowSize(r)) guess = findSidebarFrom(list[i])
    }

    if (!guess) guess = findSidebarFrom(document.elementFromPoint(40, Math.round(innerHeight * 0.55)))

    return guess
  }

  function rowOf(el, limit) {
    var best = null
    var hops = 0

    while (el && el !== limit && hops < 8) {
      var r = el.getBoundingClientRect()

      if (r.height > 64) break
      if (isRowSize(r)) best = el
      el = el.parentElement
      hops++
    }

    return best
  }

  function isHeader(el) {
    return el.hasAttribute('aria-expanded') || !!el.querySelector('[aria-expanded]')
  }

  function measure() {
    dirty = false
    lastMeasure = performance.now()

    // Rows that are mid-bump are shifted: read the layout with their transforms cleared, then put them back.
    var saved = []

    for (var s0 = 0; s0 < items.length; s0++) {
      if (items[s0].live) {
        saved.push([items[s0].el, items[s0].el.style.transform])
        items[s0].el.style.transform = ''
      }
    }

    var el = sb && sb.el.isConnected ? sb.el : locateSidebar()

    if (!el) {
      for (var s1 = 0; s1 < saved.length; s1++) saved[s1][0].style.transform = saved[s1][1]
      sb = null

      return
    }

    var box = el.getBoundingClientRect()

    sb = { el: el, left: box.left, right: box.right, top: Math.max(0, box.top), bottom: Math.min(innerHeight, box.bottom) }

    // Selector matches inside the sidebar, plus rows found by geometry (works for any markup).
    var set = new Set()
    var cands = []
    var matched = el.querySelectorAll(ROWS)

    for (var i = 0; i < matched.length; i++) set.add(matched[i])

    var x = Math.min(box.left + 60, box.right - 20)

    for (var y = sb.top + 6; y < sb.bottom; y += 10) {
      var hit = document.elementFromPoint(x, y)

      if (!hit || !el.contains(hit)) continue
      var row = rowOf(hit, el)

      if (row) set.add(row)
    }

    set.forEach(function (node) {
      if (isHeader(node)) return
      var r = node.getBoundingClientRect()

      if (isRowSize(r) && r.left < MAX_LEFT) cands.push({ el: node, r: r })
    })

    var minLeft = Infinity

    for (var c = 0; c < cands.length; c++) if (cands[c].r.left < minLeft) minLeft = cands[c].r.left

    var found = []
    var hs = []

    for (var k = 0; k < cands.length; k++) {
      var rr = cands[k].r

      // Only the sidebar's own column counts.
      if (rr.left > minLeft + 70) continue
      var it = cands[k].el.__wb || (cands[k].el.__wb = { el: cands[k].el, y: 0, p: 0, q: -1, live: false })

      it.y = rr.top + rr.height * 0.5
      found.push(it)
      hs.push(rr.height)
      cands[k].el.classList.add('wb-row')
    }

    for (var j = 0; j < items.length; j++) {
      if (found.indexOf(items[j]) === -1) resetItem(items[j])
    }

    items = found

    if (hs.length) {
      hs.sort(function (a, b) {
        return a - b
      })
      rowH = hs[Math.floor(hs.length / 2)]
    }

    for (var s2 = 0; s2 < saved.length; s2++) saved[s2][0].style.transform = saved[s2][1]

    if (performance.now() - lastDark > 5000) {
      lastDark = performance.now()
      var bg = getComputedStyle(document.body).backgroundColor.match(/[0-9.]+/g)

      if (bg && bg.length >= 3) isDark = (0.299 * +bg[0] + 0.587 * +bg[1] + 0.114 * +bg[2]) / 255 < 0.5
    }

    watchSidebar(el)
    sizeWave()
  }

  // Watch only the sidebar (never the whole page) and re-measure at most a few times a second.
  function watchSidebar(el) {
    if (observed === el) return
    observed = el
    if (mo) mo.disconnect()
    if (ro) ro.disconnect()
    mo = new MutationObserver(markDirty)
    mo.observe(el, { childList: true, subtree: true })

    if (window.ResizeObserver) {
      ro = new ResizeObserver(markDirty)
      ro.observe(el)
    }
  }

  function markDirty() {
    dirty = true
  }

  // ---- the background wave: a small canvas that follows the cursor -----------------------------

  function ensureWave() {
    if (wave || !WAVE) return
    wave = document.createElement('canvas')
    wave.id = 'wb-wave'
    wave.setAttribute('aria-hidden', 'true')
    root.appendChild(wave)
    wctx = wave.getContext('2d')
  }

  function sizeWave() {
    if (!WAVE || !sb) return
    ensureWave()

    var nw = 72
    var nh = Math.ceil(rowH * WAVE_HEIGHT * 2.7 + 24)
    var nd = Math.min(window.devicePixelRatio || 1, 2)

    if (nw !== W || nh !== H || nd !== dpr) {
      W = nw
      H = nh
      dpr = nd
      wave.width = Math.round(W * dpr)
      wave.height = Math.round(H * dpr)
      wave.style.width = W + 'px'
      wave.style.height = H + 'px'
    }
  }

  function drawWave() {
    if (!WAVE || !wave || !sb) return false
    wctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    wctx.clearRect(0, 0, W, H)
    if (strength <= 0.004 || WAVE_GLOW <= 0.004) return false

    var dir = SIDE === 'right' ? 1 : -1
    var anchorX = SIDE === 'right' ? W - 1 : 1
    var cy = H / 2
    var range = rowH * WAVE_HEIGHT
    var peak = rowH * WAVE_BULGE * strength
    var top = Math.max(0, cy - range * 1.3)
    var bottom = Math.min(H, cy + range * 1.3)

    // soft radial bloom
    var bR = Math.max(30, rowH * 1.2)
    var bX = SIDE === 'right' ? W - BUMP * 0.6 : BUMP * 0.6
    var ba = (isDark ? 0.28 : 0.16) * strength * WAVE_GLOW * 1.4
    var bloom = wctx.createRadialGradient(bX, cy, 4, bX, cy, bR)

    bloom.addColorStop(0, 'rgba(255,46,147,' + ba.toFixed(4) + ')')
    bloom.addColorStop(0.42, 'rgba(255,110,199,' + (ba * 0.45).toFixed(4) + ')')
    bloom.addColorStop(0.75, 'rgba(255,159,209,' + (ba * 0.12).toFixed(4) + ')')
    bloom.addColorStop(1, 'rgba(255,46,147,0)')
    wctx.fillStyle = bloom
    wctx.beginPath()
    wctx.arc(bX, cy, bR, 0, Math.PI * 2)
    wctx.fill()

    // continuous wave bulge
    var steps = 40
    var pts = []

    for (var i = 0; i <= steps; i++) {
      var y = top + (bottom - top) * (i / steps)

      pts.push([anchorX - dir * bell(Math.abs(y - cy), range) * peak, y])
    }

    var fo = (isDark ? 0.34 : 0.2) * strength * WAVE_GLOW * 1.4
    var fill = wctx.createLinearGradient(anchorX + dir * 24, cy, anchorX - dir * (peak + 26), cy)

    fill.addColorStop(0, 'rgba(255,46,147,0)')
    fill.addColorStop(0.28, 'rgba(255,46,147,' + (fo * 0.55).toFixed(4) + ')')
    fill.addColorStop(0.65, 'rgba(255,110,199,' + (fo * 0.85).toFixed(4) + ')')
    fill.addColorStop(1, 'rgba(255,159,209,0)')
    wctx.beginPath()
    wctx.moveTo(anchorX + dir * 24, top)
    for (var a = 0; a < pts.length; a++) wctx.lineTo(pts[a][0], pts[a][1])
    wctx.lineTo(anchorX + dir * 24, bottom)
    wctx.closePath()
    wctx.fillStyle = fill
    wctx.fill()

    // delicate crest stroke
    var sg = strength * WAVE_GLOW * 1.4
    var stroke = wctx.createLinearGradient(0, cy - range * 1.03, 0, cy + range * 1.03)

    stroke.addColorStop(0, 'rgba(255,46,147,0)')
    stroke.addColorStop(0.28, 'rgba(255,46,147,' + (0.35 * sg).toFixed(4) + ')')
    stroke.addColorStop(0.5, 'rgba(255,133,200,' + (0.85 * sg).toFixed(4) + ')')
    stroke.addColorStop(0.72, 'rgba(255,46,147,' + (0.35 * sg).toFixed(4) + ')')
    stroke.addColorStop(1, 'rgba(255,46,147,0)')
    wctx.beginPath()
    for (var b = 0; b < pts.length; b++) {
      if (b === 0) wctx.moveTo(pts[b][0], pts[b][1])
      else wctx.lineTo(pts[b][0], pts[b][1])
    }
    wctx.strokeStyle = stroke
    wctx.lineCap = 'round'
    wctx.lineWidth = 6
    wctx.globalAlpha = 0.16 * strength
    wctx.stroke()
    wctx.lineWidth = 1.25
    wctx.globalAlpha = 0.34 * strength
    wctx.stroke()
    wctx.globalAlpha = 1

    return true
  }

  function placeWave() {
    var left = SIDE === 'right' ? sb.right - W : sb.left
    var topPx = currentY - H / 2

    wave.style.transform = 'translate3d(' + Math.round(left) + 'px,' + Math.round(topPx) + 'px,0)'
  }

  // ---- animation loop (runs only while something is moving) -------------------------------------

  function frame(now) {
    var dt = Math.min((now - lastTime) / 1000 || 0.016, 0.05)

    lastTime = now

    if (dirty && now - lastMeasure > 250) measure()

    if (!sb) {
      running = false

      return
    }

    strength += ((hovering ? 1 : 0) - strength) * (1 - Math.exp(-dt * (hovering ? ENTER_RATE : LEAVE_RATE)))
    if (hovering && strength < 0.02) currentY = targetY
    currentY += (targetY - currentY) * (1 - Math.exp(-dt * Y_RATE))

    var active = false

    for (var i = 0; i < items.length; i++) {
      var it = items[i]
      var p = bell(Math.abs(currentY - it.y), RANGE) * strength

      if (p <= 0.001) {
        resetItem(it)
        continue
      }

      active = true

      if (!it.live) {
        it.el.classList.add('wb-live')
        it.live = true
      }

      if (Math.abs(p - it.p) > 0.002) {
        it.p = p
        it.el.style.transform = reduced
          ? ''
          : 'translate3d(' + (p * BUMP).toFixed(2) + 'px,0,0) scale(' + (1 + (PEAK_SCALE - 1) * p).toFixed(4) + ')'

        var q = Math.round(p / STEP)

        if (q !== it.q) {
          it.q = q
          it.el.style.setProperty('--wb-p', (q * STEP).toFixed(2))
        }
      }
    }

    if (WAVE && wave) {
      var drew = drawWave()

      if (drew) {
        placeWave()
        if (!waveShown) {
          wave.style.display = 'block'
          waveShown = true
        }
      } else if (waveShown) {
        wave.style.display = 'none'
        waveShown = false
      }
    }

    if (hovering || strength > 0.004 || active) requestAnimationFrame(frame)
    else running = false
  }

  function start() {
    if (running) return
    running = true
    lastTime = performance.now()
    requestAnimationFrame(frame)
  }

  function onMove(e) {
    if (!sb || dirty) {
      if (performance.now() - lastMeasure > 250 || !sb) measure()
    }

    if (!sb) {
      hovering = false

      return
    }

    hovering =
      e.clientX >= sb.left - 4 && e.clientX <= sb.right + 4 && e.clientY >= sb.top && e.clientY <= sb.bottom

    if (hovering) {
      targetY = e.clientY
      start()
    }
  }

  document.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', function () {
    hovering = false
    start()
  })
  // Only scrolling inside the sidebar matters; page scrolling and chat streaming are ignored.
  document.addEventListener(
    'scroll',
    function (e) {
      if (sb && e.target && e.target.nodeType === 1 && (sb.el.contains(e.target) || e.target.contains(sb.el))) dirty = true
    },
    { capture: true, passive: true },
  )
  window.addEventListener('resize', markDirty)
})()
