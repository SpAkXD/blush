# Writes the package-manager files for a release from the files in release/:
#   bucket/blush.json, bucket/blush-term.json     a Scoop bucket in this repository:
#                                                 scoop bucket add blush https://github.com/SpAkXD/blush
#   packaging/winget/<id>/<version>/*.yaml        winget manifests, for a pull request to microsoft/winget-pkgs
# Run after release.ps1:  ./tools/make-packages.ps1 -Version 1.3.0
param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

$base = "https://github.com/SpAkXD/blush/releases/download/v$Version"
$hash = { param($f) (Get-FileHash -Algorithm SHA256 (Join-Path 'release' $f)).Hash }
$app = & $hash 'Blush.exe'
$term = & $hash 'blush-term-windows-x64.exe'
$utf8 = New-Object System.Text.UTF8Encoding($false)

# ---------- Scoop ----------
New-Item -ItemType Directory -Force bucket | Out-Null
$scoopApp = [ordered]@{
  version     = $Version
  description = 'Themes, alerts, a safety guard and more for Claude Code and the Claude desktop app'
  homepage    = 'https://spakxd.github.io/blush/'
  license     = 'MIT'
  url         = "$base/Blush.exe"
  hash        = $app.ToLowerInvariant()
  shortcuts   = @(, @('Blush.exe', 'Blush'))
  checkver    = 'github'
  autoupdate  = [ordered]@{ url = 'https://github.com/SpAkXD/blush/releases/download/v$version/Blush.exe' }
}
$scoopTerm = [ordered]@{
  version     = $Version
  description = 'Blush in the terminal: themes, alerts and a safety guard for Claude Code'
  homepage    = 'https://spakxd.github.io/blush/'
  license     = 'MIT'
  url         = "$base/blush-term-windows-x64.exe#/blush-term.exe"
  hash        = $term.ToLowerInvariant()
  bin         = 'blush-term.exe'
  checkver    = 'github'
  autoupdate  = [ordered]@{ url = 'https://github.com/SpAkXD/blush/releases/download/v$version/blush-term-windows-x64.exe#/blush-term.exe' }
}
[IO.File]::WriteAllText((Join-Path $root 'bucket/blush.json'), ($scoopApp | ConvertTo-Json -Depth 5) + "`n", $utf8)
[IO.File]::WriteAllText((Join-Path $root 'bucket/blush-term.json'), ($scoopTerm | ConvertTo-Json -Depth 5) + "`n", $utf8)

# ---------- winget ----------
function Write-Winget($id, $name, $desc, $file, $sha, $command) {
  $dir = Join-Path $root "packaging/winget/$id/$Version"
  New-Item -ItemType Directory -Force $dir | Out-Null
  $head = '# yaml-language-server: $schema=https://aka.ms/winget-manifest.{0}.1.6.0.schema.json'
  [IO.File]::WriteAllText((Join-Path $dir "$id.yaml"), (($head -f 'version') + "`n" + @"
PackageIdentifier: $id
PackageVersion: $Version
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.6.0
"@) + "`n", $utf8)
  [IO.File]::WriteAllText((Join-Path $dir "$id.installer.yaml"), (($head -f 'installer') + "`n" + @"
PackageIdentifier: $id
PackageVersion: $Version
InstallerType: portable
Commands:
- $command
Installers:
- Architecture: x64
  InstallerUrl: $base/$file
  InstallerSha256: $sha
ManifestType: installer
ManifestVersion: 1.6.0
"@) + "`n", $utf8)
  [IO.File]::WriteAllText((Join-Path $dir "$id.locale.en-US.yaml"), (($head -f 'defaultLocale') + "`n" + @"
PackageIdentifier: $id
PackageVersion: $Version
PackageLocale: en-US
Publisher: SpAkXD
PublisherUrl: https://github.com/SpAkXD
PackageName: "$name"
PackageUrl: https://spakxd.github.io/blush/
License: MIT
LicenseUrl: https://github.com/SpAkXD/blush/blob/main/LICENSE
ShortDescription: "$desc"
Tags:
- claude
- claude-code
- theme
- mods
ReleaseNotesUrl: https://github.com/SpAkXD/blush/releases/tag/v$Version
ManifestType: defaultLocale
ManifestVersion: 1.6.0
"@) + "`n", $utf8)
  $dir
}

$d1 = Write-Winget 'SpAkXD.Blush' 'Blush' 'Themes, alerts, a safety guard and more for Claude Code and the Claude desktop app' 'Blush.exe' $app 'blush'
$d2 = Write-Winget 'SpAkXD.BlushTerm' 'Blush (terminal)' 'Blush in the terminal: themes, alerts and a safety guard for Claude Code' 'blush-term-windows-x64.exe' $term 'blush-term'
"packages written for $Version"
if (Get-Command winget -ErrorAction SilentlyContinue) {
  foreach ($d in $d1, $d2) { winget validate --manifest $d }
}
