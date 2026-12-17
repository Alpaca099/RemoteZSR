import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// Pin the entire LMP outline for both the standalone mark and the lockup.
function expectLmpMark(svg: string) {
  const outline = svg.match(/<path d="([^"]+)"/)?.[1];
  expect(outline).toBeTruthy();
  expect(
    createHash("sha256")
      .update(outline ?? "")
      .digest("hex"),
  ).toBe("58aa2d8531f6365b6a91b2e4c23f55f286bbd0e41e82648802afff8e68bdb792");
  expect(svg).toContain('fill-rule="evenodd"');
}

async function renderWebProbe(contents: string) {
  const { outputFiles } = await build({
    stdin: {
      contents,
      resolveDir: path.resolve(import.meta.dirname, "../../.."),
      loader: "jsx",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".json"],
    alias: { "react-native": "react-native-web", "@": path.resolve(import.meta.dirname, "../..") },
    jsx: "automatic",
    define: { __DEV__: "true", "process.env.NODE_ENV": '"development"' },
  });
  return spawnSync(process.execPath, ["-"], {
    input: outputFiles[0].text,
    encoding: "utf8",
  });
}

describe("PaseoLogo", () => {
  it("renders the LMP mark and tracks theme foreground color", async () => {
    const result = await renderWebProbe(`
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
      import { PaseoLogo } from "./src/components/icons/paseo-logo";

      StyleSheet.configure({
        themes: {
          light: { colors: { foreground: "#111111" } },
          dark: { colors: { foreground: "#eeeeee" } },
        },
        settings: { initialTheme: "light" },
      });

      const explicit = renderToStaticMarkup(<PaseoLogo size={24} color="#123456" />);
      const light = renderToStaticMarkup(<PaseoLogo size={32} />);
      UnistylesRuntime.setTheme("dark");
      const dark = renderToStaticMarkup(<PaseoLogo size={32} />);
      console.log(JSON.stringify({ explicit, light, dark }));
    `);

    expect(result.status, result.stderr).toBe(0);
    const rendered = JSON.parse(result.stdout) as {
      explicit: string;
      light: string;
      dark: string;
    };

    expectLmpMark(rendered.explicit);
    expect(rendered.explicit).toContain('width="24"');
    expect(rendered.explicit).toContain('height="24"');
    expect(rendered.explicit).toContain('viewBox="0 0 700 700"');
    expect(rendered.explicit).toContain('fill="#123456"');
    expect(rendered.light).toContain('width="32"');
    expect(rendered.light).toContain('fill="#111111"');
    expect(rendered.dark).toContain('fill="#eeeeee"');
  });

  it("renders the Let Me Play lockup and tracks theme foreground color", async () => {
    const result = await renderWebProbe(`
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
      import { PaseoLockup } from "./src/components/icons/paseo-logo";

      StyleSheet.configure({
        themes: {
          light: { colors: { foreground: "#111111" } },
          dark: { colors: { foreground: "#eeeeee" } },
        },
        settings: { initialTheme: "light" },
      });

      const explicit = renderToStaticMarkup(<PaseoLockup height={22} color="#123456" />);
      const light = renderToStaticMarkup(<PaseoLockup height={22} />);
      UnistylesRuntime.setTheme("dark");
      const dark = renderToStaticMarkup(<PaseoLockup height={22} />);
      console.log(JSON.stringify({ explicit, light, dark }));
    `);

    expect(result.status, result.stderr).toBe(0);
    const rendered = JSON.parse(result.stdout) as {
      explicit: string;
      light: string;
      dark: string;
    };

    expectLmpMark(rendered.explicit);
    expect(rendered.explicit).toContain('height="22"');
    expect(rendered.explicit).toContain('viewBox="0 0 620 144"');
    expect(rendered.explicit).toContain(">Let Me Play</text>");
    expect(rendered.explicit.match(/fill="#123456"/g)).toHaveLength(2);
    expect(rendered.light.match(/fill="#111111"/g)).toHaveLength(2);
    expect(rendered.dark.match(/fill="#eeeeee"/g)).toHaveLength(2);
  });
});
