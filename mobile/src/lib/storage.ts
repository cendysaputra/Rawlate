import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// Secure settings store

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
      // storage unavailable
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}
