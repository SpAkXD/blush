# Builds the release files into release/:
#   Blush.exe        standalone (includes .NET, about 60 MB)
#   Blush-small.exe  needs the .NET 8 Desktop Runtime (about 2 MB)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

./build.ps1
Remove-Item release -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory release | Out-Null
Copy-Item .\Blush.exe release\Blush-small.exe

dotnet publish -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true `
  -p:DebugType=none -o dist
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

Copy-Item dist\Blush.exe release\Blush.exe
Remove-Item dist, bin, obj -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem release | ForEach-Object { '{0}  {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }
