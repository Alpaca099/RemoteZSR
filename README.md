<p align="center">
  <img src="packages/app/assets/images/favicon-dark.svg" width="88" height="88" alt="Let Me Play (LMP) Logo">
</p>

<h1 align="center">Let Me Play (LMP)</h1>

<p align="center">
  <strong>零命令行门槛的多 CLI 统一桌面与移动远控工作台 · v1.0</strong><br>
  One unified desktop &amp; mobile control deck for Claude Code, OpenAI Codex, Antigravity (agy), OpenCode, Qwen Code, Gemini CLI &amp; DSH — powered by a built-in local multi-protocol model gateway.
</p>

---

## 核心特性（v1）

- **零黑框 CLI 引擎中心**：保留各厂商原版官方 CLI（Claude Code / Codex / Antigravity / OpenCode / Qwen Code / Gemini CLI / DSH），支持国内镜像隔离一键安装、状态检测与自动绑定。
- **原生「先选 CLI、再选模型」统一选择器**：在新建对话与对话内原生分组展示 **官方订阅（直连）**、**其他厂商 API（DeepSeek / 智谱 / Kimi / 百炼 / MiniMax 等）**、**第三方中转站**；创建对话后自动锁定 CLI 引擎，同时支持对话内无缝热切换模型。
- **内置本地 cc-switch 协议转换网关**：
  - 双向支持 Anthropic Messages (`/v1/messages`) ↔ OpenAI Chat Completions (`/v1/chat/completions`) 与 OpenAI Responses API (`/v1/responses`) 流式 SSE 翻译与工具调用转换；
  - 独立每会话动态路径 `/s/<agentId>/...` 与隔离 `CODEX_HOME`（自动通过目录联接继承 `~/.codex/skills`、`plugins`、`AGENTS.md`，严格隔离 `auth.json` 官方登录）；
  - 内置三级模型映射（Opus / Sonnet / Haiku）、通配符重写、多线路故障转移与熔断器、全局 MCP 与全局系统提示词。
- **应用内官方 OAuth 浏览器登录**：点击「登录官方账号」或在对话中输入 `/login`，直接在应用内无头捕获官方授权链接，支持系统浏览器 / 内置浏览器打开与授权码回传，无需外部命令行窗口。
- **应用内无壳包装 TUI 兜底**：输入 `/tui`、`/permissions`、`/hooks`、`/plugin`、`/doctor`、`/agents` 等原生 TUI 命令，直接通过嵌入式 PTY 无 Shell 拉起应用内分屏交互面板（桌面与手机端均可用，带闲置自动回收）。
- **跨端远程控制**：桌面端、Web 端与原生移动端统一体验，支持端到端加密远程连接与多工作区并行协作。

---

## 快速启动（Windows 开发模式）

```powershell
# 自动注入便携 Node、继承系统代理并启动 Metro + Electron 桌面端 + 隔离本地 Daemon
powershell -ExecutionPolicy Bypass -File .\scripts\dev-cn.ps1
```

默认本地端口：

- Metro Dev Server: `http://localhost:8081`
- Isolated Daemon: `http://127.0.0.1:6788`
- Built-in Model Router Gateway: `http://127.0.0.1:18765`

---

## 开源协议与致谢

本项目基于 [Apache-2.0](LICENSE) 协议开源，底层架构衍生自开源项目 [getpaseo/paseo](https://github.com/getpaseo/paseo)（保留上游协议与核心运行时兼容性）。
