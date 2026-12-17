import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

export async function getAccountStorageItem(storageKey: string): Promise<string | null> {
  return SecureStore.getItemAsync(storageKey);
}

export async function setAccountStorageItem(storageKey: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(storageKey, value);
}

export async function deleteAccountStorageItem(storageKey: string): Promise<void> {
  await SecureStore.deleteItemAsync(storageKey);
}

export async function createRandomProofHex(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(32);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value);
}
