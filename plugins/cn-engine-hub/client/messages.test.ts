import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hubMessageResources } from "./messages.js";

type Resource = Record<string, unknown>;

function flatten(resource: Resource, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(resource)) {
    const pathKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out[pathKey] = value;
    else if (value && typeof value === "object") Object.assign(out, flatten(value as Resource, pathKey));
  }
  return out;
}

function placeholders(text: string): string {
  return [...text.matchAll(/\{\{\s*([^}\s]+)[^}]*\}\}/g)]
    .map((match) => match[1])
    .sort()
    .join(",");
}

const clientDir = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(clientDir, "..");

function collectClientSources(): { name: string; text: string }[] {
  const files: { name: string; text: string }[] = [];
  for (const name of readdirSync(clientDir)) {
    if (!name.endsWith(".ts") && !name.endsWith(".tsx")) continue;
    if (name.endsWith(".test.ts") || name.endsWith(".test.tsx")) continue;
    files.push({ name, text: readFileSync(path.join(clientDir, name), "utf8") });
  }
  const entry = path.join(pluginDir, "index.client.tsx");
  files.push({ name: "index.client.tsx", text: readFileSync(entry, "utf8") });
  return files;
}

describe("cn-engine-hub client translations", () => {
  const en = flatten(hubMessageResources.en as Resource);
  const zh = flatten(hubMessageResources["zh-CN"] as Resource);

  it("keeps en and zh-CN key sets identical with matching placeholders", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    const drift = Object.keys(en)
      .filter((key) => key in zh && placeholders(en[key]!) !== placeholders(zh[key]!))
      .sort();
    expect(drift).toEqual([]);
  });

  it("references only known translation keys and leaves no unused keys", () => {
    const used = new Set<string>();
    for (const { text } of collectClientSources()) {
      for (const match of text.matchAll(/\bt\("([a-zA-Z0-9_.-]+)"/g)) used.add(match[1]!);
      for (const match of text.matchAll(/hubMessages\.message\("([^"]+)"\)/g)) used.add(match[1]!);
      for (const match of text.matchAll(
        /"((?:engines|mobile|routes|settings|catalog|manifest)\.[A-Za-z0-9_.-]+)"/g,
      )) {
        used.add(match[1]!);
      }
    }
    expect([...used].filter((key) => !(key in en)).sort()).toEqual([]);
    expect(Object.keys(en).filter((key) => !used.has(key)).sort()).toEqual([]);
  });
});
