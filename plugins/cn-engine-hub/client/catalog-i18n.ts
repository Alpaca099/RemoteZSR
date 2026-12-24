export const ENGINE_TEXT_KEYS: Record<string, { tagline: string; authHint: string }> = {
  dsh: { tagline: "catalog.engines.dsh.tagline", authHint: "catalog.engines.dsh.authHint" },
  opencode: {
    tagline: "catalog.engines.opencode.tagline",
    authHint: "catalog.engines.opencode.authHint",
  },
  claude: {
    tagline: "catalog.engines.claude.tagline",
    authHint: "catalog.engines.claude.authHint",
  },
  antigravity: {
    tagline: "catalog.engines.antigravity.tagline",
    authHint: "catalog.engines.antigravity.authHint",
  },
  codex: { tagline: "catalog.engines.codex.tagline", authHint: "catalog.engines.codex.authHint" },
  "qwen-code": {
    tagline: "catalog.engines.qwen-code.tagline",
    authHint: "catalog.engines.qwen-code.authHint",
  },
  gemini: {
    tagline: "catalog.engines.gemini.tagline",
    authHint: "catalog.engines.gemini.authHint",
  },
};

export const PRESET_TEXT_KEYS: Record<string, { name: string; description: string }> = {
  "deepseek-openai": {
    name: "catalog.presets.deepseek-openai.name",
    description: "catalog.presets.deepseek-openai.description",
  },
  "deepseek-anthropic": {
    name: "catalog.presets.deepseek-anthropic.name",
    description: "catalog.presets.deepseek-anthropic.description",
  },
  "zhipu-glm": {
    name: "catalog.presets.zhipu-glm.name",
    description: "catalog.presets.zhipu-glm.description",
  },
  "zhipu-anthropic": {
    name: "catalog.presets.zhipu-anthropic.name",
    description: "catalog.presets.zhipu-anthropic.description",
  },
  "moonshot-kimi": {
    name: "catalog.presets.moonshot-kimi.name",
    description: "catalog.presets.moonshot-kimi.description",
  },
  "dashscope-qwen": {
    name: "catalog.presets.dashscope-qwen.name",
    description: "catalog.presets.dashscope-qwen.description",
  },
  "minimax-cn": {
    name: "catalog.presets.minimax-cn.name",
    description: "catalog.presets.minimax-cn.description",
  },
  siliconflow: {
    name: "catalog.presets.siliconflow.name",
    description: "catalog.presets.siliconflow.description",
  },
  openrouter: {
    name: "catalog.presets.openrouter.name",
    description: "catalog.presets.openrouter.description",
  },
  "custom-openai": {
    name: "catalog.presets.custom-openai.name",
    description: "catalog.presets.custom-openai.description",
  },
  "custom-anthropic": {
    name: "catalog.presets.custom-anthropic.name",
    description: "catalog.presets.custom-anthropic.description",
  },
};
