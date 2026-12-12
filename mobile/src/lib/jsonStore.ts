import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';

// Small JSON store

export async function loadJson<T>(name: string, fallback: T): Promise<T> {
  try {
    if (Platform.OS === 'web') {
      const storage = globalThis.localStorage;
      // Fall back to the key used before the rename to Rawlate.
      const raw = storage?.getItem(`rawlate.${name}`) ?? storage?.getItem(`panelingo.${name}`);
      return raw ? (JSON.parse(raw) as T) : fallback;
    }
    const file = new File(Paths.document, `${name}.json`);
    return file.exists ? (JSON.parse(await file.text()) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function saveJson(name: string, value: unknown): Promise<void> {
  try {
    const raw = JSON.stringify(value);
    if (Platform.OS === 'web') {
      globalThis.localStorage?.setItem(`rawlate.${name}`, raw);
      return;
    }
    new File(Paths.document, `${name}.json`).write(raw);
  } catch {
    // storage unavailable
  }
}
