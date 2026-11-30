# Builds the release files into release/:
#   Blush.exe        standalone (includes .NET, about 60 MB)
#   Blush-small.exe  needs the .NET 8 Desktop Runtime (about 2 MB)
#   blush-term-windows-x64.exe, blush-term-linux-x64, blush-term-linux-arm64, blush-term-osx-arm64, blush-term-osx-x64
#                    the terminal version, standalone (about 35 MB each)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

./build.ps1
Remove-Item release -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory release | Out-Null
Copy-Item .\Blush.built.exe release\Blush-small.exe

dotnet publish -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true `
  -p:DebugType=none -o dist
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

Copy-Item dist\Blush.exe release\Blush.exe
Remove-Item dist, bin, obj -Recurse -Force -ErrorAction SilentlyContinue

foreach ($rid in 'win-x64', 'linux-x64', 'linux-arm64', 'osx-arm64', 'osx-x64') {
  dotnet publish terminal\BlushTerm.csproj -c Release -r $rid --self-contained true `
    -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true `
    -p:DebugType=none -o "terminal\dist-$rid"
  if ($LASTEXITCODE -ne 0) { throw "blush-term $rid failed to build" }
  $name = if ($rid -eq 'win-x64') { 'blush-term-windows-x64.exe' } else { "blush-term-$rid" }
  $src = if ($rid -eq 'win-x64') { 'blush-term.exe' } else { 'blush-term' }
  Copy-Item "terminal\dist-$rid\$src" "release\$name"
  Remove-Item "terminal\dist-$rid" -Recurse -Force
}
Remove-Item terminal\bin, terminal\obj -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem release | ForEach-Object { '{0}  {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }
