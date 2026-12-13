import * as SecureStore from 'expo-secure-store';

// Secure settings store

export async function readValue(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key);
}

export async function writeValue(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value);
}
