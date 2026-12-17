import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
export async function allowed(home: string, digest: string, now = Date.now()) {
  try {
    const grants: unknown = JSON.parse(await readFile(join(home, "lmp-access.json"), "utf8"));
    return (
      Array.isArray(grants) &&
      grants.some(
        (g) =>
          g?.verifier === digest &&
          Number.isSafeInteger(g.until) &&
          g.until > now &&
          g.until <= now + 15000,
      )
    );
  } catch {
    return false;
  }
}
export function grantDigest(value: string) {
  return /^lmp1_[A-Za-z0-9_-]{43}$/.test(value)
    ? createHash("sha256").update(value).digest("hex")
    : null;
}
