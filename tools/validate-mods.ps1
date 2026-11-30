# Validates every bundled mod with every Claude Code on this machine: the `claude` on PATH and
# the desktop app's engines. Versions differ in what their mod checker accepts (2.1.281 refused
# a helper imported from another file that 2.1.330 took), so one version passing isn't enough.
# build.ps1 runs this and stops when any version refuses a mod.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

$engines = @()
$onPath = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1
if ($onPath) { $engines += $onPath.Source }
$appDir = Join-Path $env:APPDATA 'Claude\claude-code'
if (Test-Path $appDir) {
  $engines += Get-ChildItem $appDir -Recurse -Filter claude.exe -ErrorAction SilentlyContinue | ForEach-Object FullName
}
$engines = $engines | Sort-Object -Unique

if ($engines.Count -eq 0) {
  'no Claude Code found: mod validation skipped'
  exit 0
}

$bad = 0
foreach ($engine in $engines) {
  $version = (& $engine --version 2>&1 | Select-Object -First 1)
  foreach ($mod in (Get-ChildItem (Join-Path $root 'mods') -Directory | Where-Object { Test-Path (Join-Path $_.FullName '.claude-plugin\plugin.json') } | ForEach-Object Name)) {
    $out = (& $engine plugin validate (Join-Path $root "mods\$mod") 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $out -match 'Validation failed') {
      $bad++
      "Claude Code $version refuses ${mod}:"
      $out
    }
  }
  "mods OK with Claude Code $version"
}

if ($bad -gt 0) { exit 1 }
