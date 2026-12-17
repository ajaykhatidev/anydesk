$ErrorActionPreference = 'Stop'

$vddDir = $PSScriptRoot
$nefcon = Join-Path $vddDir 'nefconw.exe'
$inf = Join-Path $vddDir 'MttVDD.inf'

if (-not (Test-Path $nefcon) -or -not (Test-Path $inf)) {
  Write-Host 'Virtual Display Driver files not bundled; skipping VDD setup.'
  exit 0
}

# Import embedded SignPath / publisher certificates from driver .cat files into TrustedPublisher
Get-ChildItem -Path $vddDir -Filter '*.cat' | ForEach-Object {
  try {
    $catBytes = [System.IO.File]::ReadAllBytes($_.FullName)
    $certs = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
    $certs.Import($catBytes)
    foreach ($cert in $certs) {
      $tempCer = Join-Path $env:TEMP ("vdd-" + $cert.Thumbprint + ".cer")
      [System.IO.File]::WriteAllBytes($tempCer, $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
      Import-Certificate -FilePath $tempCer -CertStoreLocation 'Cert:\LocalMachine\TrustedPublisher' | Out-Null
      Remove-Item $tempCer -Force -ErrorAction SilentlyContinue
    }
  } catch {
    Write-Warning "Failed importing certificate from $($_.Name): $_"
  }
}

# Ensure default vdd_settings.xml exists with 1 virtual monitor configured
$configDir = 'C:\VirtualDisplayDriver'
$configFile = Join-Path $configDir 'vdd_settings.xml'
if (-not (Test-Path $configFile)) {
  New-Item -ItemType Directory -Path $configDir -Force | Out-Null
  @'
<?xml version="1.0" encoding="utf-8"?>
<vdd_settings>
  <settings>
    <count>1</count>
  </settings>
  <resolutions>
    <resolution width="1920" height="1080" refreshRate="60" />
    <resolution width="1600" height="900" refreshRate="60" />
    <resolution width="1366" height="768" refreshRate="60" />
    <resolution width="2560" height="1440" refreshRate="60" />
  </resolutions>
</vdd_settings>
'@ | Set-Content -Path $configFile -Encoding UTF8
}

# Avoid creating duplicate Root\MttVDD nodes if already installed
$existing = Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {
  $_.InstanceId -like 'ROOT\MTTVDD*' -or ($_.HardwareID -contains 'Root\MttVDD')
}

if (-not $existing) {
  Push-Location $vddDir
  try {
    & $nefcon install $inf 'Root\MttVDD' | Out-Null
    Start-Sleep -Seconds 4
  } finally {
    Pop-Location
  }
}

# Detach virtual monitor from active desktop until Focus Mode turns it on
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class VddDetacher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICEW {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern bool EnumDisplayDevicesW(string lpDevice, uint iDevNum, ref DISPLAY_DEVICEW lpDisplayDevice, uint dwFlags);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int ChangeDisplaySettingsExW(string lpszDeviceName, byte[] lpDevMode, IntPtr hwnd, uint dwflags, IntPtr lParam);

  public static void DetachVirtualMonitors() {
    bool changed = false;
    uint idx = 0;
    while (true) {
      DISPLAY_DEVICEW dd = new DISPLAY_DEVICEW();
      dd.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICEW));
      if (!EnumDisplayDevicesW(null, idx, ref dd, 0)) break;
      idx++;
      bool attached = (dd.StateFlags & 0x1) != 0;
      bool primary = (dd.StateFlags & 0x4) != 0;
      string text = ((dd.DeviceString ?? "") + " " + (dd.DeviceID ?? "")).ToLowerInvariant();
      if (attached && !primary && (text.Contains("mttvdd") || text.Contains("virtual display") || text.Contains("iddsample"))) {
        byte[] dm = new byte[220];
        BitConverter.GetBytes((ushort)220).CopyTo(dm, 68);
        BitConverter.GetBytes((uint)0x00180020).CopyTo(dm, 72);
        ChangeDisplaySettingsExW(dd.DeviceName, dm, IntPtr.Zero, 0x10000001u, IntPtr.Zero);
        changed = true;
      }
    }
    if (changed) {
      ChangeDisplaySettingsExW(null, null, IntPtr.Zero, 0u, IntPtr.Zero);
    }
  }
}
'@
  [VddDetacher]::DetachVirtualMonitors()
} catch {
  Write-Warning "Could not detach initial VDD monitor cleanly: $_"
}
