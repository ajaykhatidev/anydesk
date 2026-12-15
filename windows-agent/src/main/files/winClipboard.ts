import { execFile } from 'node:child_process';

/**
 * Places a local file path onto the OS File Drop clipboard (Windows `CF_HDROP` or macOS `POSIX file`)
 * so the user can press Ctrl+V / Cmd+V in Explorer, Finder, Desktop, or chat apps to paste it.
 */
export function setOsFileClipboard(filePath: string): Promise<boolean> {
  if (process.platform === 'win32') {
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

  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        'osascript',
        ['-e', 'set the clipboard to (POSIX file (system attribute "ANYDESK_CLIP_FILE"))'],
        {
          env: { ...process.env, ANYDESK_CLIP_FILE: filePath },
          timeout: 5000,
        },
        (err) => {
          resolve(!err);
        },
      );
    });
  }

  return Promise.resolve(false);
}

export const setWindowsFileClipboard = setOsFileClipboard;
