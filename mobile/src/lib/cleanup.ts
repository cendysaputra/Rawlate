import { Image } from 'expo-image';
import { Directory, File, Paths } from 'expo-file-system';

// Temp file cleanup

const TEMP_DIRS = ['browser', 'browser-result', 'shared'];
/** Safe to drop while the app is in use: the others hold files waiting to be uploaded. */
const IDLE_DIRS = ['browser-result'];

/** Remove leftover temp files. At startup: all of them; later, only what nothing is using. */
export function cleanTempFiles(dirs: string[] = TEMP_DIRS): void {
  try {
    for (const name of dirs) {
      const dir = new Directory(Paths.cache, name);
      if (dir.exists) dir.delete();
    }
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof File && entry.name.endsWith('.cbz')) entry.delete();
    }
  } catch {
    // best effort
  }
}

/** Clear cached images. */
export async function clearImageCache(): Promise<void> {
  // Shared files and a chapter being downloaded stay: an upload may still need them
  cleanTempFiles(IDLE_DIRS);
  await Image.clearDiskCache();
  await Image.clearMemoryCache();
}
