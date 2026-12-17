import { test, expect } from "vitest";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowed, grantDigest } from "./lmp-access.js";
test("desktop grants expire and are removed when sharing stops", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lmp-check-"));
  try {
    const path = join(dir, "lmp-access.json");
    const digest = grantDigest("lmp1_" + "a".repeat(43))!;
    expect(await allowed(dir, digest)).toBe(false);
    await writeFile(path, JSON.stringify([{ verifier: digest, until: 16000 }]));
    expect(await allowed(dir, digest, 1000)).toBe(true);
    expect(await allowed(dir, digest, 16000)).toBe(false);
    expect(await allowed(dir, "other", 1000)).toBe(false);
    await writeFile(path, "[]");
    expect(await allowed(dir, digest, 1000)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
