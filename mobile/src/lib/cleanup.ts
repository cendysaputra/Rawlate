import { Platform } from 'react-native';
import { Image } from 'expo-image';
import { Directory, File, Paths } from 'expo-file-system';

// Temp file cleanup

const TEMP_DIRS = ['browser', 'browser-result', 'shared'];

/** Remove leftover temp files. */
export function cleanTempFiles(): void {
  if (Platform.OS === 'web') return;
  try {
    for (const name of TEMP_DIRS) {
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
  cleanTempFiles();
  await Image.clearDiskCache();
  await Image.clearMemoryCache();
}
