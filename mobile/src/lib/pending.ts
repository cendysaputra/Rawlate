import type { UploadFile } from './types';

// Antrean kecil di memori untuk file yang masuk lewat menu "Bagikan" atau dari browser in-app,
// lalu diambil layar Unggah. Tidak perlu persisten.

export interface PendingUpload {
  files: UploadFile[];
  source: 'share' | 'browser';
  sourceUrl?: string;
  name?: string;
}

let pending: PendingUpload | null = null;
const listeners = new Set<() => void>();

export function setPendingUpload(value: PendingUpload): void {
  pending = value;
  listeners.forEach((l) => l());
}

export function takePendingUpload(): PendingUpload | null {
  const value = pending;
  pending = null;
  return value;
}

export function onPendingUpload(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
