function getWebStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export async function getAccountStorageItem(storageKey: string): Promise<string | null> {
  try {
    return getWebStorage()?.getItem(storageKey) ?? null;
  } catch {
    return null;
  }
}

export async function setAccountStorageItem(storageKey: string, value: string): Promise<void> {
  try {
    getWebStorage()?.setItem(storageKey, value);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export async function deleteAccountStorageItem(storageKey: string): Promise<void> {
  try {
    getWebStorage()?.removeItem(storageKey);
  } catch {
    // Ignore private-mode restrictions.
  }
}

export async function createRandomProofHex(): Promise<string> {
  const bytes = new Uint8Array(32);
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  const encoded = new TextEncoder().encode(value);
  const digest = await subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
