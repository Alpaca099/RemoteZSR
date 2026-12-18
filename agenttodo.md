# Let Me Play (LMP) — 服务端交接与变更同步清单 (`agenttodo.md`)

> **适用对象**：服务端开发同事 & 服务端 Coding Agent（Claude Code / Codex / Cursor / Antigravity 等）
> **最后更新**：2026-12-18（基于 `main` 最新提交，已完整合入 `lmp/0.23.0` 账号与远控体系并补齐客户端全部新特性）

---

## 0. 本次 `main` 合并与升级摘要（服务端 Agent 必读）

我们在 `origin/lmp/0.23.0`（`c302521d1`）基础上完成了以下重要升级，**请先拉取最新 `main`**：

### 一、架构与产品方向变更（已废除旧方案）

1. **全面废除「6 位数字短配对码」与「免登录仅本地直连」**
   - 桌面端（Windows）、网页版（Web Edition）、Android App 现**统一只走账号体系**（`https://api.letmeplay.cn:8446`，邮箱验证码登录 + 账号名下设备自动绑定与发现）。
   - 旧的「6 位配对码服务」（原本文档 P0）**不再需要后端开发**，相关内容已归档至文末附录。
   - 左上角原「手机连接」（二维码/6 位码入口）已替换为统一的 **「设备连接」**（`/devices`）控制中心。
2. **所有现有账号/设备 HTTP 协议保持 100% 向前兼容**
   - 客户端继续调用既有接口：`/v1/email/send`、`/v1/email/verify`、`/v1/me`、`/v1/logout`、`/v1/hosts`、`/v1/hosts/bind`、`/v1/hosts/:id/offer`、`/v1/hosts/:id`、`/v1/devices` 等，**数据库 Schema 与核心鉴权协议零破坏性变更**。

---

### 二、需要服务端同步部署 / 执行的事项（Action Items）

#### ✅ S1（优先）：更新并重启 `packages/accounts` 服务（支持网页版 CORS + 黑橙主题）

- **改动文件**：
  - `packages/accounts/accounts.mjs`：为 `/v1/*` 与 `/updates/*` 增加严格的 CORS 白名单与 `OPTIONS` 预检响应：
    - 默认放行：`https://app.letmeplay.cn`、`https://letmeplay.cn`、`https://www.letmeplay.cn`、`http://localhost:*`、`http://127.0.0.1:*`
    - 可通过环境变量 `LMP_CORS_ORIGINS`（逗号分隔）追加自定义前端域名
    - 安全约束：`/internal/*` **永远不返回 CORS 头**
  - `packages/accounts/index.html`：账号中心页面已统一升级为 Claude Code 黑橙视觉风格（`#0c0b0a` / `#d97757`）
  - `packages/accounts/test.mjs`：新增 CORS 与预检单测（全部 `19/19` 通过）
- **服务端操作**：
  1. 同步 `packages/accounts/` 到服务器部署目录并跑 `node --test packages/accounts/test.mjs`
  2. 如前端使用其他域名，在 `/etc/lmp/accounts.env` 增加 `LMP_CORS_ORIGINS=https://your-web-domain.cn`
  3. 重启 `lmp-accounts` 服务

#### 🌐 S2（新能力上线）：部署 LMP 网页版（Web Edition）

- 客户端已新增完整 **纯账号制网页版**：浏览器打开 → 邮箱验证码登录 → 自动发现并连接账号下在线电脑（也可在 `/devices` 点击「进入电脑工作区」切换设备）→ 走既有中继 + 端到端加密通道直接远控电脑聊天。
- **构建产物**：
  ```bash
  npm run build:web --workspace=@getpaseo/app
  # 静态文件输出在 packages/app/dist/
  ```
- **生产部署参考**：已新增 `packages/accounts/web.caddy.example`（托管 `https://app.letmeplay.cn`，同源反代 `/v1/*` 和 `/updates/*` 至 `127.0.0.1:3103`，不暴露 `/internal/*`）。
- **本地开发联调脚本**：`scripts/web-cn.ps1` / `scripts/web-cn.mjs`（默认监听 `http://127.0.0.1:8088`，自动反代 `/lmp-api/*` 到 `https://api.letmeplay.cn:8446/*`）。

#### 📱 S3（可选 / 按需）：微信小程序公网穿透中继

- 若后续仍计划上线微信小程序版本，请查阅文末「附录 B：微信小程序公网穿透中继」；当前 Web 版与 Android App 均直接走账号 + 原生 E2EE 中继，不依赖小程序桥接。

---

### 三、客户端 & 服务端引擎本次全部更新内容（供另一侧 Agent 同步上下文）

以下改动已合并进 `main` 并全部通过 `oxlint`、`typecheck` 与单元测试，打包新版桌面端或排错时请知晓：

1. **单窗口登录 + 本地登录态持久化 + 一步自动绑定**
   - 改动：`packages/desktop/src/features/lmp-login.ts`、`main.ts`、`preload.ts`、`features/menu.ts`、`packages/app/src/lmp-account/*`
   - 取消桌面端原先独立的 `510×750` 登录小窗口，改为应用内同窗口左右分栏的极简科幻黑橙登录/注册界面（桌面端、网页版、Android 一致）。
   - 桌面端使用 Electron `safeStorage` 持久化登录 Token 与主机绑定凭证（`lmp-device-proofs.bin`），重启客户端自动恢复登录，无需反复收验证码。
   - 新增 `verifyAndBind` 一步流程：验证邮箱后自动绑定本机主机；桌面端与服务端统一通过 `resolvePaseoHome(process.env)` 对齐数据目录，新增 `scripts/dev-cn.ps1 -CloudLogin` 供本地开发联调云账号。
2. **统一「设备连接」页面（`/devices`）与网页端直达工作区**
   - 改动：`packages/app/src/app/devices.tsx`、`packages/app/src/lmp-account/devices-screen.tsx`、`packages/app/src/components/left-sidebar.tsx`、`plugins/cn-engine-hub/index.client.tsx`
   - 移除旧版「手机连接」菜单项与 6 位码入口；左上角统一改为「设备连接」。
   - 修复网页端登录后停留在设备页无法进入聊天的问题：有在线设备时支持自动进入，且每台在线电脑卡片提供明确的「进入电脑工作区」按钮。
3. **打包版 `cn-engine-hub` 内置插件修复（关键回归修复）**
   - 改动：`packages/plugin/src/server/{contracts.ts,index.ts}`、`plugins/cn-engine-hub/{index.server.ts,server/engine-manager.ts,server/mobile-bridge.ts}`、`packages/server/src/server/plugins/cn-engine-hub-packaged.test.ts`
   - 修复打包进 `LMP.exe` 后 `cn-engine-hub` 因直接引用 `@getpaseo/client` 导致编译失败、`CLI 引擎 / API 路由 / CC-SWITCH` 功能消失的问题；现改为从 `@getpaseo/plugin/server` 引入类型，并在 `mobile-bridge.ts` 增加 `process.resourcesPath/app.asar/package.json` 路径回退。
   - **重要提醒**：构建 `LMP.exe` 前需确保先执行 `npm run build --workspace=@getpaseo/server` 以刷新 `packages/server/dist/server/builtin-plugins/cn-engine-hub`。
4. **品牌去残留 + 交互式黑橙点阵背景**
   - 改动：`packages/app/src/screens/startup-splash-screen.tsx`、`packages/app/src/components/icons/paseo-logo.tsx`、`packages/app/public/{index.html,manifest.json}`、`packages/app/src/lmp-account/sci-fi-backdrop{.web.tsx,.tsx}`、`packages/app/src/panels/agent-panel.tsx`、`packages/app/src/agent-stream/view.tsx`、`packages/app/src/screens/new-workspace-screen.tsx`
   - 替换启动页与 HTML 残留的 Paseo 蝴蝶动画为 LMP 黑橙标识。
   - 新增零空闲 CPU 占用的交互式橙色点阵点击涟漪背景（点击位置橙点放大扩散动画），应用于登录页、设备连接页、聊天会话页与新建会话页。
5. **Codex `no rollout found for thread id` 双层自愈修复**
   - 改动：`plugins/cn-engine-hub/server/config-sync.ts`、`packages/server/src/server/agent/{stale-provider-session-error.ts,providers/codex-app-server-agent.ts,agent-manager.ts,agent-prompt.ts,provider-switch/handoff-context.ts}`、`packages/server/src/server/agent/missing-rollout-recovery.test.ts`
   - **第一层（预防）**：在 `~/.codex` 与隔离 `CODEX_HOME` 间双向增量同步最近 `.jsonl` / `.jsonl.zst` 会话 rollout 文件（保留 `mtime`，严格隔离 `auth.json`、`config.toml` 与 SQLite 文件），官方直连 ↔ 第三方路由切换优先原生续聊。
   - **第二层（自愈）**：当 `thread/resume` 依然报 `no rollout found for thread id ...` 时抛出 `MissingProviderRolloutError`，`AgentManager` 与 `agent-prompt` 静默重置失效线程 ID 并创建新会话，100% 保留界面 `AgentTimeline` 历史，同时把历史对话压缩为 `<chat-history-summary>` 一次性注入新会话上下文，用户无感续聊。
6. **内置编排技能去 Paseo 化与老用户自动迁移**
   - 改动：`skills/{lmp,lmp-advisor,lmp-committee,lmp-handoff}/SKILL.md`、`packages/server/src/server/orchestration-skills/{index.ts,internal/operations.ts}`、`packages/app/src/agent-skills/index.tsx`
   - 删除暴露原厂官网的 `paseo-help` 与 `paseo-plugin`，其余 4 个技能重构更名为 `lmp` / `lmp-advisor` / `lmp-committee` / `lmp-handoff`；守护进程启动时自动安全迁移并清理未被用户修改过的旧 `paseo*` 技能目录。
7. **Codex 第三方路由插件完整继承 + CLI 国内镜像自动更新**
   - 改动：`plugins/cn-engine-hub/{shared/contracts.ts,server/config-sync.ts,server/engine-manager.ts,index.server.ts,client/engines-screen.tsx,client/settings-screen.tsx}`
   - Codex 隔离 `CODEX_HOME` 新增软链 `mcp/`、`vendor_imports/`，并自动从 `~/.codex/config.toml` 安全提取继承 `[plugins.*]`、`[marketplaces.*]`、`[mcp_servers.*]`、`[features]`、`[[skills.config]]`、`[apps.*]`、`[projects.*]`、`[memories]`（严格屏蔽 `[model_providers.*]`、`[profiles.*]` 与 `auth.json`）。
   - CLI 引擎中心新增国内 npm 镜像源（`registry.npmmirror.com`）版本检测、「检查更新 / 一键更新」按钮，以及默认开启的「空闲时自动更新托管 CLI 引擎」后台任务（存在运行中会话或已打开 TUI 面板时自动跳过，绝不中断任务）。

---

## 1. 当前服务端待办清单（Checklist）

- [ ] **S1**：拉取 `main`，部署更新后的 `packages/accounts/`（CORS 白名单 + 黑橙账号页），运行 `node --test packages/accounts/test.mjs` 并重启 `lmp-accounts`
- [ ] **S2**：执行 `npm run build:web --workspace=@getpaseo/app`，参照 `packages/accounts/web.caddy.example` 发布 LMP 网页版至 `https://app.letmeplay.cn`
- [ ] **S3（如重新打包发布桌面端）**：基于最新 `main` 依次构建 `@getpaseo/plugin`、`@getpaseo/server`、`@getpaseo/app`、`@getpaseo/desktop`，验证安装包内「CLI 引擎 / API 路由 / 设备连接」均可正常加载
- [ ] **S4（可选，仅微信小程序需要时）**：部署微信小程序公网穿透中继（见附录 B）

---

## 附录 A：已废除的历史方案归档（6 位数字短配对码）

> ⚠️ **状态：已废弃**。自 `2026-12-18` 起，桌面端、网页版与 Android App 全部切换为「邮箱账号登录 + 账号名下设备绑定」模式，客户端已移除 6 位配对码 UI 与免登录本地连接入口。**服务端无需再开发 `POST/GET/DELETE /v1/pair-codes` 接口。**

---

## 附录 B：微信小程序公网穿透中继（可选，仅后续启用小程序时参考）

若后续需要支持微信小程序外网直连用户家庭 NAT 后的电脑（`MobileBridgeServer` 本地 `127.0.0.1:18766`），服务端可按以下契约提供公网 HTTPS/WSS 透传入口（客户端预留适配器位于 `plugins/cn-engine-hub/server/mobile-relay-adapter.ts` 的 `OutboundWssRelayAdapter`）：

1. **PC 出站隧道**：`WSS wss://relay.your-domain.cn/lmp-host`
   - PC 上线发送 `{ "type": "host_register", "hostName": "Alice-PC", "tokenHash": "<sha256(pairingToken)>" }`
   - 服务端返回 `{ "type": "registered", "hostId": "h_9f8a7c6b", "publicUrl": "https://relay.your-domain.cn/h/h_9f8a7c6b" }`
2. **HTTP / WS 透明转发**：
   - 将 `https://relay.your-domain.cn/h/<hostId>/<path>` 与 `wss://relay.your-domain.cn/h/<hostId>/ws?token=<lmp_token>` 透传至对应 PC 的 `127.0.0.1:18766`（代理超时需 `>= 180s` 以兼容 CLI 安装接口 `/api/hub/engines/:id/install`）。
3. **微信后台**：将正式域名加入小程序 `request 合法域名` 与 `socket 合法域名`。
4. **自建原生 E2EE 中继参考**：仓库内已包含 `packages/relay/` 源码，客户端默认中继地址在 `packages/server/src/server/config.ts` 的 `DEFAULT_RELAY_ENDPOINT`（或通过 `PASEO_RELAY_ENDPOINT` 覆盖）。

> 更多背景资料可参考 `packages/accounts/README.md` 与 `docs/SERVER_RELAY_HANDOFF.md`。
