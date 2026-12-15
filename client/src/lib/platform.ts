export type VisitorOs = 'mac' | 'windows' | 'other';

export function detectVisitorOs(platformStr?: string, userAgentStr?: string): VisitorOs {
  const p = (platformStr ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();
  const ua = (userAgentStr ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  const combined = `${p} ${ua}`;

  if (/mac|iphone|ipad|ipod/.test(combined)) return 'mac';
  if (/win/.test(combined)) return 'windows';
  return 'other';
}

export async function detectMacArch(): Promise<'arm64' | 'x64'> {
  try {
    const nav = navigator as Navigator & {
      userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }> };
    };
    const info = await nav.userAgentData?.getHighEntropyValues?.(['architecture']);
    if (info?.architecture === 'x86') return 'x64';
  } catch {
    // Fallback to arm64 (default for modern Macs)
  }
  return 'arm64';
}
