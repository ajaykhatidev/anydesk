$ErrorActionPreference = 'Continue'

$logDir = Join-Path $env:ProgramData 'AnyDeskAgent'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$logFile = Join-Path $logDir 'vdd-uninstall.log'
Start-Transcript -Path $logFile -Force | Out-Null

try {
  # 1. Remove any PnP device nodes for Virtual Display Driver (e.g. ROOT\DISPLAY\0000 / Root\MttVDD)
  $devices = @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {
    $_.InstanceId -like 'ROOT\MTTVDD*' -or
    ($_.HardwareID -contains 'Root\MttVDD') -or
    ($_.Class -eq 'Display' -and $_.FriendlyName -like '*Virtual Display Driver*')
  })

  foreach ($dev in $devices) {
    Write-Host "Removing PnP device $($dev.InstanceId) ($($dev.FriendlyName))..."
    pnputil /remove-device "$($dev.InstanceId)" | Out-Null
  }

  # 2. Also invoke nefconw if available
  $nefcon = Join-Path $PSScriptRoot 'nefconw.exe'
  if (Test-Path $nefcon) {
    & $nefcon --remove-device-node --hardware-id 'Root\MttVDD' --class-guid '4d36e968-e325-11ce-bfc1-08002be10318' | Out-Null
    & $nefcon remove 'Root\MttVDD' | Out-Null
  }

  # 3. Remove MttVDD driver packages from Windows Driver Store
  $driverLines = pnputil /enum-drivers
  $currentPublished = $null
  $isMttVdd = $false
  $toDelete = @()

  foreach ($line in $driverLines) {
    if ($line -match 'Published Name\s*:\s*(oem\d+\.inf)') {
      if ($currentPublished -and $isMttVdd) {
        $toDelete += $currentPublished
      }
      $currentPublished = $matches[1]
      $isMttVdd = $false
    } elseif ($line -match 'Original Name\s*:\s*(.+)$') {
      if ($matches[1].Trim().ToLowerInvariant() -eq 'mttvdd.inf') {
        $isMttVdd = $true
      }
    } elseif ($line -match 'Provider Name\s*:\s*(.+)$') {
      if ($matches[1].Trim() -match 'MikeTheTech') {
        $isMttVdd = $true
      }
    }
  }
  if ($currentPublished -and $isMttVdd) {
    $toDelete += $currentPublished
  }

  foreach ($oemInf in ($toDelete | Select-Object -Unique)) {
    Write-Host "Deleting driver package $oemInf from Driver Store..."
    pnputil /delete-driver $oemInf /uninstall /force | Out-Null
  }

  # 4. Remove configuration directory created by VDD & P2P firewall rule
  netsh advfirewall firewall delete rule name="AnyDesk Desktop Agent P2P" 2>$null | Out-Null
  if (Test-Path 'C:\VirtualDisplayDriver') {
    Remove-Item -Path 'C:\VirtualDisplayDriver' -Recurse -Force -ErrorAction SilentlyContinue
  }
} finally {
  Stop-Transcript | Out-Null
}
