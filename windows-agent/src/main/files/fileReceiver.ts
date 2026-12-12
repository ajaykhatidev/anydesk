import fs from 'node:fs';
import path from 'node:path';
import { MAX_FILE_TRANSFER_BYTES, sanitizeFileName } from '@anydesk/shared';
import type { ControlGuard } from '../security/controlGuard';

interface ActiveTransfer {
  transferId: string;
  senderId: string;
  name: string;
  expectedSize: number;
  receivedBytes: number;
  targetPath: string;
  handle: fs.promises.FileHandle;
}

export interface FileSavedResult {
  transferId: string;
  name: string;
  savedPath: string;
  clipboardReady: boolean;
}

export type FileClipboardSetter = (filePath: string) => Promise<boolean>;

export class FileReceiver {
  private readonly transfers = new Map<string, ActiveTransfer>();

  constructor(
    private readonly baseDir: string,
    private readonly controlGuard: ControlGuard,
    private readonly setFileClipboard: FileClipboardSetter,
  ) {}

  private assertAuthorized(senderId: string): void {
    const info = this.controlGuard.getSessionInfo();
    if (info.state !== 'granted' || info.activeControllerId !== senderId) {
      throw new Error('Remote control must be granted before transferring files.');
    }
  }

  private async resolveUniquePath(cleanName: string): Promise<string> {
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    const parsed = path.parse(cleanName);
    let candidate = path.join(this.baseDir, cleanName);
    let counter = 1;

    while (true) {
      try {
        await fs.promises.access(candidate);
        candidate = path.join(this.baseDir, `${parsed.name} (${counter})${parsed.ext}`);
        counter += 1;
      } catch {
        return candidate;
      }
    }
  }

  async startTransfer(params: {
    senderId: string;
    transferId: string;
    name: string;
    size: number;
  }): Promise<void> {
    this.assertAuthorized(params.senderId);

    if (!params.transferId || typeof params.transferId !== 'string') {
      throw new Error('Invalid transferId.');
    }
    if (!Number.isFinite(params.size) || params.size < 0 || params.size > MAX_FILE_TRANSFER_BYTES) {
      throw new Error(`File exceeds max allowed size (${MAX_FILE_TRANSFER_BYTES} bytes).`);
    }

    const existing = this.transfers.get(params.transferId);
    if (existing) {
      await this.abortTransfer(params.transferId);
    }

    const cleanName = sanitizeFileName(params.name);
    const targetPath = await this.resolveUniquePath(cleanName);
    const handle = await fs.promises.open(targetPath, 'w');

    this.transfers.set(params.transferId, {
      transferId: params.transferId,
      senderId: params.senderId,
      name: path.basename(targetPath),
      expectedSize: params.size,
      receivedBytes: 0,
      targetPath,
      handle,
    });
  }

  async appendChunk(senderId: string, transferId: string, chunk: Uint8Array): Promise<void> {
    this.assertAuthorized(senderId);
    const transfer = this.transfers.get(transferId);
    if (!transfer || transfer.senderId !== senderId) {
      throw new Error('Unknown or unauthorized file transfer.');
    }

    const nextTotal = transfer.receivedBytes + chunk.byteLength;
    if (nextTotal > MAX_FILE_TRANSFER_BYTES || (transfer.expectedSize > 0 && nextTotal > transfer.expectedSize + 65536)) {
      await this.abortTransfer(transferId);
      throw new Error('File transfer exceeded declared size.');
    }

    await transfer.handle.write(chunk);
    transfer.receivedBytes = nextTotal;
  }

  async finishTransfer(senderId: string, transferId: string): Promise<FileSavedResult> {
    this.assertAuthorized(senderId);
    const transfer = this.transfers.get(transferId);
    if (!transfer || transfer.senderId !== senderId) {
      throw new Error('Unknown or unauthorized file transfer.');
    }

    this.transfers.delete(transferId);
    await transfer.handle.close();

    const clipboardReady = await this.setFileClipboard(transfer.targetPath);
    return {
      transferId,
      name: transfer.name,
      savedPath: transfer.targetPath,
      clipboardReady,
    };
  }

  async abortTransfer(transferId: string): Promise<void> {
    const transfer = this.transfers.get(transferId);
    if (!transfer) return;
    this.transfers.delete(transferId);
    try {
      await transfer.handle.close();
    } catch {
      // ignore close error
    }
    try {
      await fs.promises.unlink(transfer.targetPath);
    } catch {
      // ignore unlink error
    }
  }

  async abortAll(): Promise<void> {
    const ids = Array.from(this.transfers.keys());
    for (const id of ids) {
      await this.abortTransfer(id);
    }
  }
}
