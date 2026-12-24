import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getServerTextCatalogs, serverText, setHubLocale } from "./i18n.js";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(serverDir, "..");

function placeholders(text: string): string {
  return [...text.matchAll(/\{\{\s*([^}\s]+)[^}]*\}\}/g)]
    .map((match) => match[1])
    .sort()
    .join(",");
}

function collectServerSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    if (name.isDirectory()) {
      if (name.name !== "node_modules") collectServerSources(full, out);
    } else if (
      (name.name.endsWith(".ts") || name.name.endsWith(".tsx")) &&
      !name.name.endsWith(".test.ts") &&
      !name.name.endsWith(".test.tsx") &&
      name.name !== "i18n.ts"
    ) {
      out.push(readFileSync(full, "utf8"));
    }
  }
  return out;
}

describe("cn-engine-hub server translations", () => {
  const catalogs = getServerTextCatalogs();
  const zh = catalogs["zh-CN"];
  const en = catalogs.en;

  it("keeps en and zh-CN key sets identical with matching placeholders", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    const drift = Object.keys(zh)
      .filter((key) => key in en && placeholders(zh[key]!) !== placeholders(en[key]!))
      .sort();
    expect(drift).toEqual([]);
  });

  it("references only known keys from server sources", () => {
    const used = new Set<string>();
    const sources = collectServerSources(serverDir);
    sources.push(readFileSync(path.join(pluginDir, "index.server.ts"), "utf8"));
    for (const text of sources) {
      for (const match of text.matchAll(/serverText\("([a-zA-Z0-9_.-]+)"/g)) used.add(match[1]!);
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((key) => !(key in zh)).sort()).toEqual([]);
  });

  it("interpolates parameters and switches locale", () => {
    setHubLocale("zh-CN");
    expect(serverText("em.opDone", { name: "X", version: "1", op: "安装", message: "ok" })).toBe(
      "X 1 安装完成！ok",
    );
    setHubLocale("en");
    expect(serverText("em.opDone", { name: "X", version: "1", op: "install", message: "ok" })).toBe(
      "X 1 install done! ok",
    );
    setHubLocale("zh-CN");
  });
});
