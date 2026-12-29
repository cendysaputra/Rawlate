import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// Secure settings store

// iOS runs the chapter-done check in the background, mostly while the phone is
// locked. The default keychain setting (readable only while unlocked) makes that
// read fail, so values stay readable after the first unlock since the phone started.
// Android ignores this option.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export async function readValue(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key, OPTIONS);
}

export async function writeValue(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, OPTIONS);
}

/** Saves a value again with the current keychain setting (values saved by older versions). */
export async function resaveValue(key: string): Promise<void> {
  if (Platform.OS !== 'ios') return;
  const value = await SecureStore.getItemAsync(key, OPTIONS);
  if (value !== null) await SecureStore.setItemAsync(key, value, OPTIONS);
}
