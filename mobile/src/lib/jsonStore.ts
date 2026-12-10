import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';

// Penyimpanan JSON kecil-menengah (riwayat, bookmark). Native: file di folder dokumen app.
// Web (uji di browser): localStorage. Gagal baca → nilai default.

export async function loadJson<T>(name: string, fallback: T): Promise<T> {
  try {
    if (Platform.OS === 'web') {
      const raw = globalThis.localStorage?.getItem(`panelingo.${name}`);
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
      globalThis.localStorage?.setItem(`panelingo.${name}`, raw);
      return;
    }
    new File(Paths.document, `${name}.json`).write(raw);
  } catch {
    // penyimpanan penuh / diblokir: abaikan, data hanya hilang saat app ditutup
  }
}
