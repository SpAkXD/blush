# Wave bump for the Claude desktop app (paste-in)

This is the same effect as `../wave-bump-extension`, as a script you paste into the desktop app's Developer Tools console. It is not permanent: it lasts until that window reloads or the app restarts, so you paste it again after each launch.

## Steps

1. In the Claude app, turn on Developer Mode: open the app menu, then Help, then Troubleshooting, then "Enable Developer Mode". (Menu wording can differ by version.)
2. A Developer menu appears. Choose "Open Main Window Developer Tools".
3. Open the Console tab. If the console asks you to type "allow pasting", type it and press Enter.
4. Paste the entire contents of `wave-bump-paste.js` and press Enter.
5. Move the cursor over the left session list.

## Check it ran

Run `document.documentElement.dataset.waveBump` in the same console. It should print `3.0.1`.

## If nothing moves

Run this and include the number in a GitHub issue:

`document.querySelectorAll('a[href^="/code"]').length`

If it prints 0, the desktop sidebar's rows aren't links like the website's, and the row selector needs adjusting.

## Why it is not permanent

The app loads its interface from claude.ai and keeps its own code in a protected file. Making this load by itself on every launch would mean editing that protected file or opening a debug port on the app, and Blush never does either. Use the browser extension for the always-on version.
