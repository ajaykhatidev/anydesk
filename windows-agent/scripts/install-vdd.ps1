$ErrorActionPreference = 'Stop'

$logDir = Join-Path $env:ProgramData 'AnyDeskAgent'
$uninstallDir = Join-Path $logDir 'vdd-uninstall'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
New-Item -ItemType Directory -Path $uninstallDir -Force | Out-Null
$logFile = Join-Path $logDir 'vdd-install.log'
Start-Transcript -Path $logFile -Force | Out-Null

try {
  $vddDir = $PSScriptRoot
  $nefcon = Join-Path $vddDir 'nefconw.exe'
  $inf = Join-Path $vddDir 'MttVDD.inf'
  $uninstallScript = Join-Path $vddDir 'uninstall-vdd.ps1'

  # Persist uninstaller assets in ProgramData because NSIS deletes $INSTDIR before customUnInstall runs
  if (Test-Path $uninstallScript) {
    Copy-Item -Path $uninstallScript -Destination (Join-Path $uninstallDir 'uninstall-vdd.ps1') -Force
  }
  if (Test-Path $nefcon) {
    Copy-Item -Path $nefcon -Destination (Join-Path $uninstallDir 'nefconw.exe') -Force
  }

  if (-not (Test-Path $nefcon) -or -not (Test-Path $inf)) {
    Write-Host 'Virtual Display Driver files not bundled; skipping VDD setup.'
    exit 0
  }

  # Import embedded SignPath / publisher certificates from driver .cat files
  Get-ChildItem -Path $vddDir -Filter '*.cat' | ForEach-Object {
    try {
      $catBytes = [System.IO.File]::ReadAllBytes($_.FullName)
      $certs = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
      $certs.Import($catBytes)
      foreach ($cert in $certs) {
        $tempCer = Join-Path $env:TEMP ("vdd-" + $cert.Thumbprint + ".cer")
        [System.IO.File]::WriteAllBytes($tempCer, $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
        Import-Certificate -FilePath $tempCer -CertStoreLocation 'Cert:\LocalMachine\TrustedPublisher' | Out-Null
        if ($cert.Subject -eq $cert.Issuer) {
          Import-Certificate -FilePath $tempCer -CertStoreLocation 'Cert:\LocalMachine\Root' | Out-Null
        }
        Remove-Item $tempCer -Force -ErrorAction SilentlyContinue
      }
    } catch {
      Write-Warning "Failed importing certificate from $($_.Name): $_"
    }
  }

  # Always write a clean, compatible vdd_settings.xml (DX11 swapchain + native laptop & FHD resolutions)
  $configDir = 'C:\VirtualDisplayDriver'
  $configFile = Join-Path $configDir 'vdd_settings.xml'
  $bundledXml = Join-Path $vddDir 'vdd_settings.xml'
  New-Item -ItemType Directory -Path $configDir -Force | Out-Null

  if (Test-Path $bundledXml) {
    Copy-Item -Path $bundledXml -Destination $configFile -Force
  } else {
    @'
<?xml version='1.0' encoding='utf-8'?>
<vdd_settings>
  <monitors>
    <count>1</count>
  </monitors>
  <gpu>
    <friendlyname>default</friendlyname>
  </gpu>
  <global>
    <g_refresh_rate>60</g_refresh_rate>
  </global>
  <resolutions>
    <resolution>
      <width>1366</width>
      <height>768</height>
      <refresh_rate>60</refresh_rate>
    </resolution>
    <resolution>
      <width>1920</width>
      <height>1080</height>
      <refresh_rate>60</refresh_rate>
    </resolution>
  </resolutions>
  <iddcx>
    <D3D12SwapChain>false</D3D12SwapChain>
  </iddcx>
</vdd_settings>
'@ | Set-Content -Path $configFile -Encoding UTF8
  }

  try {
    [xml]$xml = Get-Content -Path $configFile -Raw -Encoding UTF8
    $root = $xml.vdd_settings
    if ($root) {
      if (-not $root.monitors) {
        $m = $xml.CreateElement('monitors')
        $c = $xml.CreateElement('count')
        $c.InnerText = '1'
        $m.AppendChild($c) | Out-Null
        $root.AppendChild($m) | Out-Null
      } else {
        $root.monitors.count = '1'
      }

      if (-not $root.iddcx) {
        $iddcx = $xml.CreateElement('iddcx')
        $d3d12 = $xml.CreateElement('D3D12SwapChain')
        $d3d12.InnerText = 'false'
        $iddcx.AppendChild($d3d12) | Out-Null
        $root.AppendChild($iddcx) | Out-Null
      } elseif ($root.iddcx.SelectSingleNode('D3D12SwapChain')) {
        $root.iddcx.D3D12SwapChain = 'false'
      } else {
        $d3d12 = $xml.CreateElement('D3D12SwapChain')
        $d3d12.InnerText = 'false'
        $root.iddcx.AppendChild($d3d12) | Out-Null
      }

      if (-not $root.resolutions) {
        $resRoot = $xml.CreateElement('resolutions')
        $root.AppendChild($resRoot) | Out-Null
      }
      $existingModes = @{}
      foreach ($node in $root.resolutions.resolution) {
        $key = "$($node.width)x$($node.height)"
        $existingModes[$key] = $true
      }
      foreach ($mode in @(
        @{ w = '1366'; h = '768' },
        @{ w = '1280'; h = '720' },
        @{ w = '1600'; h = '900' },
        @{ w = '1920'; h = '1080' }
      )) {
        $k = "$($mode.w)x$($mode.h)"
        if (-not $existingModes.ContainsKey($k)) {
          $resNode = $xml.CreateElement('resolution')
          $wNode = $xml.CreateElement('width'); $wNode.InnerText = $mode.w
          $hNode = $xml.CreateElement('height'); $hNode.InnerText = $mode.h
          $rNode = $xml.CreateElement('refresh_rate'); $rNode.InnerText = '60'
          $resNode.AppendChild($wNode) | Out-Null
          $resNode.AppendChild($hNode) | Out-Null
          $resNode.AppendChild($rNode) | Out-Null
          $root.resolutions.AppendChild($resNode) | Out-Null
        }
      }
      $xml.Save($configFile)
      Write-Host "Updated vdd_settings.xml cleanly (D3D12SwapChain=false, 1366x768..1920x1080)."
    }
  } catch {
    Write-Warning "Failed patching vdd_settings.xml cleanly: $_"
  }

  # Install or restart Root\MttVDD so it reloads updated settings immediately
  $existing = @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {
    $_.InstanceId -like 'ROOT\MTTVDD*' -or
    ($_.HardwareID -contains 'Root\MttVDD') -or
    ($_.Class -eq 'Display' -and $_.FriendlyName -like '*Virtual Display Driver*')
  })

  if (-not $existing -or $existing.Count -eq 0) {
    Push-Location $vddDir
    try {
      Write-Host 'Installing MttVDD via nefconw...'
      & $nefcon install $inf 'Root\MttVDD'
      Start-Sleep -Seconds 3
      $existingAfter = @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {
        $_.InstanceId -like 'ROOT\MTTVDD*' -or
        ($_.HardwareID -contains 'Root\MttVDD') -or
        ($_.Class -eq 'Display' -and $_.FriendlyName -like '*Virtual Display Driver*')
      })
      if (-not $existingAfter -or $existingAfter.Count -eq 0) {
        Write-Host 'nefconw check did not find device yet; ensuring driver staged with pnputil...'
        pnputil /add-driver $inf /install | Out-Null
        Start-Sleep -Seconds 2
      }
    } finally {
      Pop-Location
    }
  } else {
    Write-Host "MttVDD device already present ($($existing.InstanceId -join ', ')); updating & restarting driver..."
    pnputil /add-driver $inf /install | Out-Null
    foreach ($dev in $existing) {
      if ($dev.Status -ne 'OK') {
        pnputil /enable-device "$($dev.InstanceId)" | Out-Null
      }
      pnputil /restart-device "$($dev.InstanceId)" | Out-Null
    }
    Start-Sleep -Seconds 3
  }

  # Wait briefly so Windows CCD database registers the virtual monitor cleanly, then detach via CCD (no dmPelsWidth=0 corruption)
  Start-Sleep -Seconds 2
  try {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class VddCcdDetacher {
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

  [DllImport("user32.dll")]
  public static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPathArrayElements, out uint numModeInfoArrayElements);

  [DllImport("user32.dll")]
  public static extern int QueryDisplayConfig(uint flags, ref uint numPathArrayElements, byte[] pathArray, ref uint numModeInfoArrayElements, byte[] modeInfoArray, IntPtr currentTopologyId);

  [DllImport("user32.dll")]
  public static extern int SetDisplayConfig(uint numPathArrayElements, byte[] pathArray, uint numModeInfoArrayElements, byte[] modeInfoArray, uint flags);

  [DllImport("user32.dll")]
  public static extern int DisplayConfigGetDeviceInfo(byte[] requestPacket);

  private static string ReadUtf16Z(byte[] buf, int offset, int maxChars) {
    string s = System.Text.Encoding.Unicode.GetString(buf, offset, maxChars * 2);
    int nul = s.IndexOf('\0');
    return nul >= 0 ? s.Substring(0, nul) : s;
  }

  private static string GetAdapterDevicePath(byte[] luidBytes) {
    byte[] req = new byte[276];
    BitConverter.GetBytes(4).CopyTo(req, 0); // DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME
    BitConverter.GetBytes(276u).CopyTo(req, 4);
    Array.Copy(luidBytes, 0, req, 8, 8);
    if (DisplayConfigGetDeviceInfo(req) != 0) return "";
    return ReadUtf16Z(req, 20, 128).ToLowerInvariant();
  }

  private static string GetSourceGdiName(byte[] luidBytes, uint sourceId) {
    byte[] req = new byte[84];
    BitConverter.GetBytes(1).CopyTo(req, 0); // DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME
    BitConverter.GetBytes(84u).CopyTo(req, 4);
    Array.Copy(luidBytes, 0, req, 8, 8);
    BitConverter.GetBytes(sourceId).CopyTo(req, 16);
    if (DisplayConfigGetDeviceInfo(req) != 0) return "";
    return ReadUtf16Z(req, 20, 32);
  }

  public static void DetachVirtualMonitorsCleanly() {
    var virtualNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    uint idx = 0;
    while (true) {
      DISPLAY_DEVICEW dd = new DISPLAY_DEVICEW();
      dd.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICEW));
      if (!EnumDisplayDevicesW(null, idx, ref dd, 0)) break;
      idx++;
      string text = ((dd.DeviceString ?? "") + " " + (dd.DeviceID ?? "")).ToLowerInvariant();
      if ((dd.StateFlags & 0x1) != 0 && (dd.StateFlags & 0x4) == 0 && (text.Contains("mttvdd") || text.Contains("virtual display") || text.Contains("iddsample"))) {
        virtualNames.Add(dd.DeviceName);
      }
    }

    uint pCount = 0, mCount = 0;
    if (GetDisplayConfigBufferSizes(0x2u /* QDC_ONLY_ACTIVE_PATHS */, out pCount, out mCount) != 0 || pCount == 0) return;

    byte[] pathBuf = new byte[pCount * 72];
    byte[] modeBuf = new byte[Math.Max(1u, mCount) * 64];
    if (QueryDisplayConfig(0x2u, ref pCount, pathBuf, ref mCount, modeBuf, IntPtr.Zero) != 0) return;

    var keptPaths = new List<byte[]>();
    bool droppedVirtual = false;

    for (uint i = 0; i < pCount; i++) {
      byte[] one = new byte[72];
      Array.Copy(pathBuf, i * 72, one, 0, 72);
      byte[] luid = new byte[8];
      Array.Copy(one, 0, luid, 0, 8);
      uint sourceId = BitConverter.ToUInt32(one, 8);
      string gdiName = GetSourceGdiName(luid, sourceId);
      string adapterPath = GetAdapterDevicePath(luid);

      bool isVirtual = virtualNames.Contains(gdiName) || adapterPath.Contains("mttvdd") || adapterPath.Contains("root#display");
      if (isVirtual && keptPaths.Count + (pCount - i - 1) > 0) {
        droppedVirtual = true;
        continue;
      }

      // Clear explicit mode indexes so CCD re-resolves safely with SDC_ALLOW_CHANGES
      BitConverter.GetBytes(0xFFFFFFFFu).CopyTo(one, 12);
      BitConverter.GetBytes(0xFFFFFFFFu).CopyTo(one, 32);
      keptPaths.Add(one);
    }

    if (!droppedVirtual || keptPaths.Count == 0) return;

    byte[] outBuf = new byte[keptPaths.Count * 72];
    for (int i = 0; i < keptPaths.Count; i++) {
      Array.Copy(keptPaths[i], 0, outBuf, i * 72, 72);
    }

    // SDC_APPLY (0x80) | SDC_USE_SUPPLIED_DISPLAY_CONFIG (0x20) | SDC_ALLOW_CHANGES (0x400)
    int res = SetDisplayConfig((uint)keptPaths.Count, outBuf, 0, null, 0x4A0u);
    if (res != 0) {
      // Fallback: built-in PC Screen Only (SDC_APPLY | SDC_TOPOLOGY_INTERNAL = 0x81)
      SetDisplayConfig(0, null, 0, null, 0x81u);
    }
  }
}
'@
    [VddCcdDetacher]::DetachVirtualMonitorsCleanly()
    Write-Host 'Completed clean CCD check/detach for Virtual Display Driver.'
  } catch {
    Write-Warning "Could not detach initial VDD monitor cleanly: $_"
  }

  # Allow Windows Defender Firewall inbound UDP/TCP for direct LAN WebRTC P2P connections
  try {
    $appRoot = Split-Path (Split-Path $vddDir -Parent) -Parent
    $agentExe = Join-Path $appRoot 'AnyDesk Desktop Agent.exe'
    if (Test-Path $agentExe) {
      netsh advfirewall firewall delete rule name="AnyDesk Desktop Agent P2P" 2>$null | Out-Null
      netsh advfirewall firewall add rule name="AnyDesk Desktop Agent P2P" dir=in action=allow program="$agentExe" enable=yes profile=any | Out-Null
      Write-Host "Registered Windows Firewall P2P rule for $agentExe."
    }
  } catch {
    Write-Warning "Could not register Windows Firewall P2P rule: $_"
  }
} finally {
  Stop-Transcript | Out-Null
}
