# Builds Blush.exe (single file) into this folder.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# One shared settings reader for every mod: tools/live.ts is the source.
foreach ($m in 'pink-composer', 'u', 'guard', 'turn-timer') { Copy-Item tools\live.ts "mods\$m\hooks\live.ts" -Force }
node mods/guard/tests/rules.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'guard tests failed' }
node mods/guard/tests/fuzz.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'the guard crashed on a fuzzed command' }
node tools/check-rules.mjs
if ($LASTEXITCODE -ne 0) { throw 'guard rule lists are out of step' }
node tools/check-versions.mjs
if ($LASTEXITCODE -ne 0) { throw 'a mod changed without a version bump' }

dotnet publish -c Release -r win-x64 --self-contained false `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o dist
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

Remove-Item dist\*.xml -ErrorAction SilentlyContinue

# The terminal version shares the backend: make sure it still builds.
dotnet build terminal\BlushTerm.csproj -c Release -v q -o terminal\bin\check
if ($LASTEXITCODE -ne 0) { throw 'the terminal version (blush-term) failed to build' }
Remove-Item terminal\bin, terminal\obj -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item dist\Blush.exe .\Blush.exe -Force
Remove-Item dist, bin, obj -Recurse -Force -ErrorAction SilentlyContinue
"Built Blush.exe ($([math]::Round((Get-Item .\Blush.exe).Length / 1KB)) KB)"
