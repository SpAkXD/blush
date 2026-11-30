<p align="center">
  <img src="assets/logo.png" width="120" alt="Blush logo">
</p>

<h1 align="center">Blush</h1>

<p align="center">
  <b>Themes, animations and handy mods for Claude Code and the Claude desktop app.</b><br>
  Pick your colours, add a floating animated background, see your usage limits at a glance,<br>
  and stop dangerous shell commands before they run. Changes show up in about 2 seconds.
</p>

<p align="center">
  <a href="https://github.com/SpAkXD/blush/releases/latest"><b>Download for Windows</b></a> ·
  <a href="https://spakxd.github.io/blush/">Website</a> ·
  <a href="docs/TECHNICAL.md">How it works</a>
</p>

<p align="center">
  <img src="assets/demo-themes.gif" width="680" alt="Switching Blush's colour presets: Pink, Lavender, Mint, Sky, Amber and Mono">
</p>

<p align="center">
  <img src="assets/demo-terminal.gif" width="680" alt="blush-term turning on a theme, the secrets guard and the status line; the guard then blocks reading a .env file">
</p>

## What you get

| Mod | What it does |
| --- | --- |
| **pink-composer** | Your own colour theme (6 presets or any colours you like) and a soft animated background with floating shapes and an edge wave. Colours that would make text hard to read are adjusted to the closest readable ones automatically. |
| **u** | Shows your 5-hour and weekly usage percentages under the typing bar, with the time until they reset. |
| **guard** | Blocks dangerous shell commands before Claude runs them: `rm -rf` on your home or system folders, force pushes, `git reset --hard`, disk wipes and more. You can add your own patterns. |
| **turn-timer** | Pops up a note when Claude has been working on one turn for more than two minutes. |

### 21 extras, all off until you want them

Switch them on one by one on the **Features** tab (or `blush-term feature`). A feature's mod is only installed the first time you switch one of its features on.

| Group | Features |
| --- | --- |
| **Alerts** | Needs-you alert (notification and sound when Claude finishes or waits for permission) · model-switch alert · prompt-cache timer · sound packs (chime, retro, calm) · spoken summary · focus mode (`/focus-timer` holds alerts, then sums up) |
| **Context** | Context warning band with Compact and Hand off buttons, `/handoff` writes `HANDOFF.md` that the next session loads · pinned rules that survive compaction |
| **Ledger** | Spend ledger with daily and weekly budgets (`/ledger`) · time tracker with break nudges and a CSV timesheet (`/timesheet`) · session diary (`/diary`) · a "you're absolutely right" counter |
| **Workbench** | Git snapshot before risky edits, `/undo-last` to put files back · auto-format after each edit (prettier, black, rustfmt, gofmt or your own) |
| **Guard extras** | Secrets guard (.env, keys, `env` dumps) · branch guard (main/master, `--no-verify`) · token-waste guard (lockfiles, node_modules, huge files) · scope fence (`/fence src/ui`) · diff budget per turn |
| **Theme** | Colour per project (each folder its own look) · Calm preset (no motion, no tips; switching it off restores your settings) |

And the app itself:

- **Live settings**: change a colour or option and every running session updates in about 2 seconds, no restart.
- **Health check and Repair**: one click checks every step (engine, mod files, settings, a real test session) and fixes what's wrong. It also checks that the mods load in every Claude Code on your computer: the desktop app's and the one in your terminal are often different versions.
- **Servers**: use Claude Code over SSH? Blush installs the mods on your servers and keeps their settings in sync.
- **Browse**: find and install plugins from the marketplaces you have added.
- **Add your own**: install a mod from a folder, or make a simple text line that shows under the typing bar.

<p align="center">
  <img src="assets/screenshot-mods.png" width="720" alt="The Mods tab in Blush">
</p>

## Install

### Quickest: straight from Claude Code (any OS)

No download. In Claude Code, run:

```text
/plugin marketplace add SpAkXD/blush
/plugin install guard@blush
```

Swap `guard` for any mod: `pink-composer` (theme), `u` (usage), `turn-timer`, `alerts`, `context`, `ledger`, `workbench`. Start a new session to load it. The mods start with their default settings; to change settings or switch features on, use the Blush app or `blush-term` below.

### With Scoop (Windows)

```powershell
scoop bucket add blush https://github.com/SpAkXD/blush
scoop install blush        # the app
scoop install blush-term   # the terminal version
```

(`winget install SpAkXD.Blush` once it's accepted into the winget catalog.)

### The Blush app (Windows)

1. Download **`Blush.exe`** from the [latest release](https://github.com/SpAkXD/blush/releases/latest). It's one file and doesn't need installing.
2. Run it. Windows SmartScreen may warn you because the app isn't signed: click **More info**, then **Run anyway**.
3. Click **Mod this client**.
4. Start a new Claude Code session (in the desktop app or the terminal). Your mods are on.

From then on, use the **Theme** tab to change the look; running sessions follow within about 2 seconds.

### You need

- Windows 10 or 11.
- The [Claude desktop app](https://claude.ai/download) (Blush uses its built-in Claude Code) or [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) on your PATH.
- [Node.js](https://nodejs.org) if you want to change theme colours (it checks that text stays readable). Everything else works without it.
- WebView2, which comes with Windows 11 and current Windows 10.

`Blush-small.exe` in the release is the same app at 2 MB. It needs the [.NET 8 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0).

## Terminal version: `blush-term`

Everything Blush does, from a terminal, with arrow-key menus. It also works over SSH and on Linux.

1. Download yours from the [latest release](https://github.com/SpAkXD/blush/releases/latest) and rename it to `blush-term`:
   - Windows: `blush-term-windows-x64.exe` (or `scoop install blush-term`, see below)
   - Linux: `blush-term-linux-x64` or `blush-term-linux-arm64`, then `chmod +x blush-term`
   - macOS: `blush-term-osx-arm64` (Apple silicon) or `blush-term-osx-x64` (Intel), then `chmod +x blush-term && xattr -d com.apple.quarantine blush-term && codesign --sign - blush-term` (the build isn't signed; this marks it as yours). Not tested on a Mac yet: reports welcome.
2. Run `blush-term` for the menus, or use one-line commands:

```text
blush-term                        open the menus (arrow keys and Enter)
blush-term install                install every bundled mod
blush-term status                 your mods, versions and theme
blush-term on guard               turn a mod on (or: off)
blush-term theme Mint             desktop theme preset (Pink, Lavender, Mint, Sky, Amber, Mono)
blush-term theme accent=#e0338a shapes=on wave=off
blush-term terminal follow        colour terminal Claude Code with your Blush colours
blush-term terminal statusline on add the Blush status line to terminal Claude Code
blush-term doctor --deep          check everything
blush-term help                   all commands
```

### Customise Claude Code in the terminal

Terminal Claude Code can't draw backgrounds or animations (your terminal app owns the background), but Blush sets the three things it does read, through Claude Code's official settings:

- **Colours**: a "Blush" theme file in `~/.claude/themes/` that tints Claude's colour, the prompt border, suggestions, highlights and your message background. Pick a preset, your own colours, or **follow** your desktop theme so both always match. Open sessions update by themselves.
- **Status line**: one line under the prompt with the model, folder, git branch, context use and your 5-hour and weekly usage, coloured by how full they are, in your accent colour.
- **Spinner**: fun spinner words (Blushing, Sparkling, Doodling…), tips on or off, and reduced motion.

Switching any of them off puts back exactly what you had before (your own status line included).

## Is it safe?

Blush only uses Claude Code's official mod (plugin) system and documented settings. It never edits or patches the Claude app's own files, never opens debug ports and never changes your permission settings. Everything it installs lives in `~/.claude/my-mods` and can be removed with one command (see below).

The guard is a seatbelt, not a sandbox: it stops common accidents, but a program Claude writes and runs can still do anything you can. Read [what it covers](docs/TECHNICAL.md#the-guard-what-it-covers).

## Extras

- **Sidebar wave for claude.ai**: a browser extension that makes the chat list ripple around your cursor. See [`wave-bump-extension/`](wave-bump-extension/README.md).
- **Sidebar wave for the desktop app**: a script you paste into the app's Developer Tools console (Theme tab, **Copy script**). It lasts until the app restarts. See [`desktop-paste/`](desktop-paste/README.md).

## Make your own mods

Mods are ordinary Claude Code plugins. Look at the ones in [`mods/`](mods) for working examples of themes, status lines, toasts and tool-call hooks. Then add yours with the **Add your own** tab, or ask Claude Code to "make a mod" and it will walk you through it.

Pull requests with new mods or presets are welcome.

## Uninstall

- Turn single mods off on the Mods tab, or run `claude plugin uninstall <name>@pinkmods --scope user`.
- Remove everything: `claude plugin marketplace remove pinkmods`, then delete `~/.claude/my-mods`.
- Reset all settings to defaults: delete `~/.claude/my-mods/live`.

## Build from source

Requires the .NET 8 SDK and Node.js.

```powershell
./build.ps1      # runs all tests, then builds Blush.exe (needs .NET 8 runtime)
./release.ps1    # also builds the standalone release files (window app and blush-term) into release/
python tools/make-logo.py   # redraws the logo (needs Pillow)
```

The build runs the guard's tests (over 600 cases plus a 48,000-command crash test) and refuses to build when a mod changed without a version bump.

## License

[MIT](LICENSE). Blush is a fan project and is not made by, affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic.
