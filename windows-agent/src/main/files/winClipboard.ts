import { execFile } from 'node:child_process';

/**
 * Places a local file path onto the Windows File Drop clipboard (`CF_HDROP`)
 * so the user can press Ctrl+V / Cmd+V in Explorer, Desktop, or chat apps to paste it.
 */
export function setWindowsFileClipboard(filePath: string): Promise<boolean> {
  if (process.platform !== 'win32') {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:ANYDESK_CLIP_FILE'],
      {
        env: { ...process.env, ANYDESK_CLIP_FILE: filePath },
        timeout: 5000,
        windowsHide: true,
      },
      (err) => {
        resolve(!err);
      },
    );
  });
}
