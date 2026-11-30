# Claude wave bump

The "Pink Wave Bump" hover animation for the chat list on claude.ai in your browser. Rows near the cursor push sideways and lift slightly, each gets a soft pink aura, border and text tint, and a soft pink wave on the list's edge follows the cursor and relaxes when you leave.

## Install

1. If you installed anything called "Claude pink glow" before, remove it: delete that extension on `chrome://extensions` (Brave: `brave://extensions`), and delete any "Claude pink glow" script in the Tampermonkey dashboard.
2. On the extensions page, turn on Developer mode.
3. Click "Load unpacked" and choose this folder (`wave-bump-extension`).
4. Reload claude.ai.

To check it is running, open claude.ai, press F12, and run `document.documentElement.dataset.waveBump` in the console. It should print `3.0.1`.

## Settings

At the top of `wave-bump.js`: `RANGE` 135, `BUMP` 14, `PEAK_SCALE` 1.02, `GLOW` 0.35, `Y_RATE` 16, `ENTER_RATE` 10, `LEAVE_RATE` 7. `SIDE` is `'right'` or `'left'` for which edge of the list the background wave sits on. `WAVE_BULGE` (0.22) sets how far it swells out, in button heights (a shallow swell), `WAVE_HEIGHT` (0.9) sets how tall it is in button heights (about one button), and `WAVE_GLOW` (0.22) sets how visible it is. It is cut off at the sidebar border. Colors are in `wave-bump.css` and the drawing code. After editing, click the reload arrow on the extension's card on the extensions page, then reload claude.ai.

## Notes

- Measured on the real claude.ai sidebar: a steady 60 fps while hovering.
- Browser only. The desktop app's chat list can't be reached by mods.
- It is turned off by Windows reduced motion (the sideways push only).

## What is new in 3.0

- Much lighter: it measures the sidebar only when it changes, draws a small wave canvas next to the cursor instead of a full-height one, and only touches the few rows near the cursor. The slow first hover and the low frame rate on a busy page are gone.
- Finds sidebar rows by their geometry as well as by links, so the main chat list works too, and section headers are left alone.
- Scrolling the chat or streaming a reply no longer triggers any work.
