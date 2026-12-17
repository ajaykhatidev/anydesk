$ErrorActionPreference = 'SilentlyContinue'

$nefcon = Join-Path $PSScriptRoot 'nefconw.exe'
if (Test-Path $nefcon) {
  & $nefcon remove 'Root\MttVDD' | Out-Null
}
