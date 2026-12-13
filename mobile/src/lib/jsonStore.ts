import { File, Paths } from 'expo-file-system';

// Small JSON store

export async function loadJson<T>(name: string, fallback: T): Promise<T> {
  try {
    const file = new File(Paths.document, `${name}.json`);
    return file.exists ? (JSON.parse(await file.text()) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function saveJson(name: string, value: unknown): Promise<void> {
  try {
    const raw = JSON.stringify(value);
    new File(Paths.document, `${name}.json`).write(raw);
  } catch {
    // storage unavailable
  }
}
