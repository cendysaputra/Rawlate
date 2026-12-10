import { useEffect } from 'react';
import { router } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import { useIncomingShare } from 'expo-sharing';

import { guessMime } from '@/lib/api';
import { setPendingUpload } from '@/lib/pending';
import type { UploadFile } from '@/lib/types';

/** Salin file share ke cache app, karena clearSharedPayloads() menghapus salinan milik expo-sharing. */
function keepCopy(uri: string, i: number, name: string): string {
  try {
    const dir = new Directory(Paths.cache, 'shared');
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const target = new File(dir, `${Date.now()}-${i}-${name.replace(/[^\w.-]+/g, '_')}`);
    new File(uri).copySync(target);
    return target.uri;
  } catch {
    return uri;
  }
}

/**
 * Terima gambar/CBZ/URL dari menu "Bagikan" HP.
 * Gambar & arsip → layar Unggah; URL → browser in-app.
 * Hanya dirender di native (expo-sharing tidak mendukung share masuk di web).
 */
export function ShareHandler() {
  const { resolvedSharedPayloads, clearSharedPayloads, isResolving } = useIncomingShare();

  useEffect(() => {
    if (isResolving || resolvedSharedPayloads.length === 0) return;

    const files: UploadFile[] = [];
    let link: string | null = null;
    for (const p of resolvedSharedPayloads) {
      if (p.contentUri && (p.contentType === 'image' || p.contentType === 'file')) {
        const name = p.originalName ?? `halaman-${files.length + 1}.jpg`;
        files.push({ uri: keepCopy(p.contentUri, files.length, name), name, type: p.contentMimeType ?? guessMime(name) });
      } else if (p.shareType === 'url' || p.contentType === 'website') {
        link = p.value;
      } else if (p.shareType === 'text') {
        const match = p.value.match(/https?:\/\/\S+/);
        if (match) link = match[0];
      }
    }

    if (files.length > 0) {
      setPendingUpload({ files, source: 'share' });
      router.navigate('/upload');
      clearSharedPayloads();
    } else if (link) {
      router.navigate({ pathname: '/browser', params: { url: link } });
      clearSharedPayloads();
    }
  }, [resolvedSharedPayloads, isResolving, clearSharedPayloads]);

  return null;
}
