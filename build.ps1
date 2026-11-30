# Builds Blush.exe (single file) into this folder.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# One shared settings reader for every mod: tools/live.ts is the source, pasted into each
# mod's own hooks file (older Claude Code refuses it as an import).
node tools/inline-live.mjs
if ($LASTEXITCODE -ne 0) { throw 'could not put the live settings reader into the mods' }
node tools/check-dollar.mjs
if ($LASTEXITCODE -ne 0) { throw 'a mod uses $ in a way some Claude Code versions refuse' }
node mods/guard/tests/rules.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'guard tests failed' }
node mods/guard/tests/fuzz.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'the guard crashed on a fuzzed command' }
# every other mod's own tests (tests/*.test.mjs; the guard's two run above)
foreach ($t in Get-ChildItem mods\*\tests\*.test.mjs | Where-Object { $_.Name -notin 'rules.test.mjs', 'fuzz.test.mjs' }) {
  node $t.FullName
  if ($LASTEXITCODE -ne 0) { throw "tests failed: $($t.FullName)" }
}
node tools/check-rules.mjs
if ($LASTEXITCODE -ne 0) { throw 'guard rule lists are out of step' }
node tools/check-versions.mjs
if ($LASTEXITCODE -ne 0) { throw 'a mod changed without a version bump' }
# the repository is a plugin marketplace too: /plugin marketplace add SpAkXD/blush
node tools/make-marketplace.mjs
if ($LASTEXITCODE -ne 0) { throw 'could not write the marketplace file' }
powershell -NoProfile -ExecutionPolicy Bypass -File tools\validate-mods.ps1
if ($LASTEXITCODE -ne 0) { throw 'a Claude Code version on this machine refuses a mod' }

# Each mod's runtime tests (tests/*.test.ts) run its hooks in Claude Code's own test kit.
if (Get-Command claude -ErrorAction SilentlyContinue) {
  foreach ($m in Get-ChildItem mods -Directory | Where-Object { Test-Path "$($_.FullName)\tests\*.test.ts" }) {
    $out = (claude plugin test $m.FullName 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $out -notmatch '\b0 fail') { $out; throw "runtime tests failed: $($m.Name)" }
    "runtime tests OK: $($m.Name)"
  }
}

dotnet publish -c Release -r win-x64 --self-contained false `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o dist
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

Remove-Item dist\*.xml -ErrorAction SilentlyContinue

# The terminal version shares the backend: make sure it still builds.
dotnet build terminal\BlushTerm.csproj -c Release -v q -o terminal\bin\check
if ($LASTEXITCODE -ne 0) { throw 'the terminal version (blush-term) failed to build' }
Remove-Item terminal\bin, terminal\obj -Recurse -Force -ErrorAction SilentlyContinue
# The fresh build is kept as Blush.built.exe too (release.ps1 uses it), so a Blush window left open
# never makes a release ship the old file; the copy in place is skipped while that window runs.
Copy-Item dist\Blush.exe .\Blush.built.exe -Force

try {
  Copy-Item dist\Blush.exe .\Blush.exe -Force -ErrorAction Stop
  "Built Blush.exe ($([math]::Round((Get-Item .\Blush.exe).Length / 1KB)) KB)"
} catch {
  "Built Blush.built.exe (Blush.exe is open, so it was left as it is until you close it)"
}

Remove-Item dist, bin, obj -Recurse -Force -ErrorAction SilentlyContinue
