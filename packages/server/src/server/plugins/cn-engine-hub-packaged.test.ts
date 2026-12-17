import { cpSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveBuiltinPluginsRoot } from "./builtin/index.js";
import { compileDirectoryPlugin } from "./compiler-build.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("cn-engine-hub packaged builtin compilation", () => {
  it("compiles server and client bundles cleanly outside node_modules", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmp-cn-engine-hub-"));
    tempDirs.push(tmpRoot);

    const sourceDir = path.join(resolveBuiltinPluginsRoot(), "cn-engine-hub");
    const isolatedDir = path.join(tmpRoot, "cn-engine-hub");
    cpSync(sourceDir, isolatedDir, {
      recursive: true,
      filter: (src) => !/\.(test|spec)\.[cm]?[jt]sx?$/.test(src),
    });

    const compiled = await compileDirectoryPlugin(isolatedDir, "0.23.0", "cn-engine-hub");
    expect(compiled.manifest.id).toBe("cn-engine-hub");
    expect(compiled.serverBundle?.length ?? 0).toBeGreaterThan(1000);
    expect(compiled.clientBundle?.length ?? 0).toBeGreaterThan(1000);
  });
});
