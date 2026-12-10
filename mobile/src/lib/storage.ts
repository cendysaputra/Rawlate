import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// Pengaturan kecil (URL server, API key, preferensi). Native: SecureStore (terenkripsi).
// Web (hanya untuk uji di browser): localStorage.

export async function readValue(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

export async function writeValue(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // mode privat / storage diblokir: abaikan, pengaturan berlaku sampai app ditutup
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}
