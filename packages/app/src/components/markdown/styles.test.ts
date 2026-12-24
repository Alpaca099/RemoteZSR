import { describe, expect, it } from "vitest";
import { createMarkdownStyles } from "./styles";
import { REGISTERED_THEMES, type Theme } from "@/styles/theme";

const theme = Object.values(REGISTERED_THEMES)[0] as Theme;

describe("createMarkdownStyles", () => {
  const { markdownStyle } = createMarkdownStyles(theme, { blockGap: 8 });

  it("keeps the relaxed paragraph line height", () => {
    expect(markdownStyle.paragraph?.lineHeight).toBe(Math.round(theme.fontSize.content * 1.65));
  });

  it("uses a tighter line height for tables", () => {
    expect(markdownStyle.table?.lineHeight).toBe(Math.round(theme.fontSize.content * 1.45));
  });

  it("keeps code blocks on their own line rhythm", () => {
    expect(markdownStyle.codeBlock?.fontSize).toBe(theme.fontSize.code);
    expect(markdownStyle.codeBlock?.lineHeight).toBe(Math.round(theme.fontSize.code * 1.55));
  });
});
