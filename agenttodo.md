# Let Me Play (LMP) — 服务端后端开发任务清单 (`agenttodo.md`)

> **适用对象**：服务端开发同事 & 服务端 Coding Agent（Claude Code / Codex / Cursor / Antigravity 等）
> **仓库定位**：客户端（Windows 桌面端 + 原生 Android/iOS App + 微信小程序）的 **统一 6 位数字配对码 UI 与通信接口已经全部开发完成并通过测试**，本文件列出服务端需要实现的全部模块、精确接口契约、安全护栏、验收方式以及客户端上线切入点。
> **搜索定位标记**：在仓库内全局搜索 `[COWORKER-PAIR-CODE-HANDOFF]` 与 `[COWORKER-RELAY-HANDOFF]` 可直接跳到全部对接代码位置。

---

## 0. 架构背景与职责边界（先读 30 秒）

LMP 是多 AI CLI（Claude Code / OpenAI Codex / OpenCode / Antigravity / DSH 等）的跨端遥控台：

- **桌面端（PC）** 跑本地守护进程（`:6788`）与移动桥接服务（`:18766`），负责实际调度 CLI 与本地模型网关。
- **原生 Android / iOS App** 走 Paseo 原生端到端加密（E2EE Noise NK）通道。
- **微信小程序** 走标准 HTTPS JSON REST + WSS 通道。
- **三端统一入口**：桌面端生成 **6 位数字短配对码**（如 `482 917`），手机端（原生 App 或微信小程序）输入 6 位数字即可自动完成连接。

> **服务端原则**：
>
> 1. 服务端 **不需要理解 AI 聊天业务逻辑**，也不存储任何聊天记录。
> 2. 6 位配对码服务只是 5 分钟有效、单次消费的“凭证交换站”；原生通道全程端到端加密，服务端无法解密聊天内容。
> 3. 微信小程序公网中继只做受鉴权的 HTTP / WebSocket 透明转发。

---

## 1. 服务端总任务清单（按交付优先级排序）

### P0 — 必须优先交付：统一 6 位数字短配对码服务（`v1`）

- [ ] **P0.1** 实现 `GET /health` 健康检查接口
- [ ] **P0.2** 实现 `POST /v1/pair-codes`（桌面端上传配对载荷，生成 6 位 CSPRNG 随机码并写入 Redis，TTL 默认 300s）
- [ ] **P0.3** 实现 `GET /v1/pair-codes/:code`（手机端/小程序兑码并**单次原子消费**，返回载荷；重复兑换返回 `410 CODE_CONSUMED`，过期/不存在返回 `404 CODE_NOT_FOUND`）
- [ ] **P0.4** 实现 `DELETE /v1/pair-codes/:code`（校验 `X-LMP-Revoke-Secret` 主动撤销配对码）
- [ ] **P0.5** 实现**安全护栏**：单 IP 兑换限流（5~8 次/分钟，超限返回 `429 RATE_LIMITED` + `retryAfterSeconds`）、请求体上限（64 KB）、标准 CORS 响应头
- [ ] **P0.6** 部署至中国大陆 ICP 备案域名 + 有效 HTTPS 证书（例：`https://api.your-domain.cn`），并跑通第 6 节验收脚本

> **可运行参考实现已就绪**：直接查看仓库内 `docs/pair-code-server-reference.mjs`（零依赖 Node.js 完整实现，约 200 行；生产环境将内存 `Map` 替换为 Redis 即可，或按同等契约用 Go / Java / Python / Rust 重写）。

### P1 — 微信小程序外网可用必须：微信小程序公网穿透中继

- [ ] **P1.1（内测最简路线 B1，5 分钟）**：用 Nginx / Caddy / Frp 将备案 HTTPS/WSS 域名反代至桌面端 `:18766`（支持 WebSocket Upgrade），桌面端填写 `mobilePublicUrl` 即可直接上线测试
- [ ] **P1.2（商业多用户路线 B2，推荐）**：实现 PC 主动出站 WSS 反向隧道服务端（`WSS /lmp-host` + 公网转发入口 `https://<domain>/h/<hostId>/*` & `wss://<domain>/h/<hostId>/ws`），实现用户电脑无公网 IP 零配置穿透，并补全客户端 `plugins/cn-engine-hub/server/mobile-relay-adapter.ts` 中的 `OutboundWssRelayAdapter`
- [ ] **P1.3（微信后台配置）**：将正式域名加入微信小程序后台 `request 合法域名`（`https://...`）与 `socket 合法域名`（`wss://...`）

### P2 — 原生 App 国内低延迟加速（可选，当前可暂复用官方免费中继）

- [ ] **P2.1** 使用仓库内置开源中继源码 `packages/relay/` 部署国内自建节点（Docker / Node / Edge 均可），提供 `wss://relay.your-domain.cn:443`
- [ ] **P2.2** 替换客户端默认中继地址（`packages/server/src/server/config.ts` 的 `DEFAULT_RELAY_ENDPOINT` 或注入 `PASEO_RELAY_ENDPOINT`）

---

## 2. P0 接口详细契约：6 位数字短配对码服务 (`v1`)

> 基准路径示例：`https://api.your-domain.cn`
> 编码规范：全部 JSON UTF-8；必须处理 `OPTIONS` 预检请求，CORS 必须允许以下请求头：
> `authorization, content-type, x-lmp-token, x-lmp-revoke-secret`

### 2.1 `GET /health`

健康探针（供监控与负载均衡使用，不暴露任何业务数据）。

- **Response `200 OK`**:

```json
{
  "ok": true,
  "service": "lmp-pair-code-v1"
}
```

---

### 2.2 `POST /v1/pair-codes`（桌面端申请 6 位配对码）

桌面端点击「手机连接」或「换一个新码」时调用。

- **Request Headers**:
  - `Content-Type: application/json`
  - （可选生产增强）`Authorization` 或设备签名头（如后续加防滥用校验）
- **Request Body**:

```json
{
  "version": 1,
  "hostName": "DESKTOP-XXXX",
  "serverId": "srv_AcdbOFTIr3qS",
  "nativeOfferUrl": "https://app.paseo.sh/#offer=eyJ2IjoyLCJzZXJ2ZXJJZCI6InNydl8uLi4ifQ",
  "nativeDirectEndpoints": ["192.168.1.8:6788", "127.0.0.1:6788"],
  "miniProgram": {
    "url": "https://relay.your-domain.cn/h/h_9f8a7c6b",
    "token": "lmp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  },
  "ttlSeconds": 300
}
```

- **字段说明**:

| 字段                    | 类型             | 必填 | 说明                                                                                 |
| ----------------------- | ---------------- | ---- | ------------------------------------------------------------------------------------ |
| `version`               | `number`         | 是   | 固定 `1`                                                                             |
| `hostName`              | `string`         | 是   | 电脑名称（用于手机端展示）                                                           |
| `serverId`              | `string \| null` | 否   | 原生守护进程稳定 ID                                                                  |
| `nativeOfferUrl`        | `string \| null` | 否   | 原生 E2EE 配对链接（桌面端开启中继时有值；未开启时为 `null`）                        |
| `nativeDirectEndpoints` | `string[]`       | 否   | 直连候选地址数组（局域网 / 模拟器兜底，如 `["192.168.1.8:6788", "127.0.0.1:6788"]`） |
| `miniProgram.url`       | `string`         | 否   | 微信小程序访问的桥接基地址（局域网 IP 或公网中继 URL）                               |
| `miniProgram.token`     | `string`         | 否   | 微信小程序 Bearer 鉴权密钥                                                           |
| `ttlSeconds`            | `number`         | 否   | 有效期（秒），服务端需限制在 `[30, 900]` 之间，默认 `300`                            |

- **Response `201 Created`**:

```json
{
  "ok": true,
  "code": "482917",
  "expiresAt": 1797449200000,
  "ttlSeconds": 300,
  "revokeSecret": "rev_a1b2c3d4e5f60718293a4b5c6d7e8f90"
}
```

- `code`：必须使用密码学安全随机数（CSPRNG）生成 6 位纯数字字符串（前导零保留，如 `"004812"`），并保证在当前活跃键中不冲突。
- `expiresAt`：毫秒级 Unix 时间戳。
- `revokeSecret`：桌面端缓存，用于后续 `DELETE` 撤销鉴权。

---

### 2.3 `GET /v1/pair-codes/:code`（手机端 / 小程序兑换配对码）

原生 Android/iOS 与微信小程序输入 6 位数字后调用。

- **Path Param**: `:code` — 6 位数字（服务端应兼容剔除空格和短横线，如 `482 917` / `482-917` → `482917`）。
- **Query Param（可选）**: `?client=native` 或 `?client=miniprogram`（可用于服务端日志统计，不影响响应结构）。
- **安全要求（必须实现）**:
  1. **单 IP 滑动窗口限流**：每 IP 每 60 秒最多尝试 **5~8 次**，超限立即返回 `429`（防暴力枚举 6 位数字）。
  2. **原子单次消费**：第一次成功兑换后立刻标记/置为已消费，第二次再用同一 6 位码必须返回 `410 CODE_CONSUMED`（建议在 Redis 中将已消费态短暂保留 60 秒以区分 `410` 与 `404`）。
- **Response `200 OK`**:

```json
{
  "ok": true,
  "code": "482917",
  "version": 1,
  "hostName": "DESKTOP-XXXX",
  "serverId": "srv_AcdbOFTIr3qS",
  "nativeOfferUrl": "https://app.paseo.sh/#offer=eyJ2IjoyLCJzZXJ2ZXJJZCI6InNydl8uLi4ifQ",
  "nativeDirectEndpoints": ["192.168.1.8:6788", "127.0.0.1:6788"],
  "miniProgram": {
    "url": "https://relay.your-domain.cn/h/h_9f8a7c6b",
    "token": "lmp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  },
  "expiresAt": 1797449200000
}
```

- **错误响应（客户端已按下列 HTTP 状态码与 `error` 枚举做精确中文提示）**:

| HTTP  | `error` 枚举     | 响应示例                                                                                                       |
| ----- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `400` | `INVALID_CODE`   | `{ "ok": false, "error": "INVALID_CODE", "message": "请输入 6 位数字配对码" }`                                 |
| `404` | `CODE_NOT_FOUND` | `{ "ok": false, "error": "CODE_NOT_FOUND", "message": "配对码不存在或已过期，请在电脑端刷新" }`                |
| `410` | `CODE_CONSUMED`  | `{ "ok": false, "error": "CODE_CONSUMED", "message": "该配对码已被使用，请在电脑端点击「换一个新码」" }`       |
| `429` | `RATE_LIMITED`   | `{ "ok": false, "error": "RATE_LIMITED", "message": "尝试次数过多，请 60 秒后再试", "retryAfterSeconds": 60 }` |

---

### 2.4 `DELETE /v1/pair-codes/:code`（桌面端主动撤销配对码）

桌面端点击「换一个新码」「立即作废」「重置密钥」或退出程序时调用。

- **Request Header**: `X-LMP-Revoke-Secret: rev_...`（必须常量时间比对 `timingSafeEqual`）
- **Response `200 OK`**: `{ "ok": true }`（密钥不匹配返回 `401 { "ok": false, "error": "UNAUTHORIZED" }`）

### 2.5 推荐 Redis 存储设计（供后端参考）

- 活跃配对码：`SET lmp:pair:<code> <json> EX <ttlSeconds> NX`
- 原子兑换（Lua 脚本）：读取键 → 若不存在返回 `NOT_FOUND` → 若已标记 `consumed=true` 返回 `CONSUMED` → 否则标记 `consumed=true` 并将 TTL 缩短为 `min(剩余TTL, 60s)`，返回原载荷。
- IP 限流：`INCR lmp:rl:pair:<ip>` + 首次 `EXPIRE 60`（或 Redis Sorted Set 滑动窗口）。

---

## 3. P1 接口契约：微信小程序公网穿透中继（商业化多用户版）

微信小程序不能直连用户家庭 NAT 后的局域网 IP，服务端需提供公网 HTTPS/WSS 入口，将请求透明转发至用户电脑的 `MobileBridgeServer`（本地 `127.0.0.1:18766`）。

### 3.1 电脑端出站隧道接口：`WSS wss://relay.your-domain.cn/lmp-host`

客户端预留适配器位置：`plugins/cn-engine-hub/server/mobile-relay-adapter.ts`（类 `OutboundWssRelayAdapter`）。

1. **PC 注册上线**（PC → 服务端）：

```json
{
  "type": "host_register",
  "hostName": "Alice-PC",
  "tokenHash": "<sha256(pairingToken)>"
}
```

2. **服务端分配公网路由前缀**（服务端 → PC）：

```json
{
  "type": "registered",
  "hostId": "h_9f8a7c6b",
  "publicUrl": "https://relay.your-domain.cn/h/h_9f8a7c6b"
}
```

> PC 收到 `publicUrl` 后会自动将其填入 P0 的 `miniProgram.url`（包含在 6 位配对码与二维码里），**微信小程序端零改动**。

3. **公网 HTTP 透传**：
   - 小程序请求：`ANY https://relay.your-domain.cn/h/<hostId>/<path>`（原样携带 `Authorization: Bearer <token>`）
   - 服务端通过隧道下发给对应 `<hostId>`：
     ```json
     {
       "type": "http_request",
       "reqId": "r_1",
       "method": "POST",
       "path": "/api/agents",
       "headers": { "authorization": "Bearer lmp_...", "content-type": "application/json" },
       "bodyBase64": "..."
     }
     ```
   - PC 转发到本机 `127.0.0.1:18766` 后回传：
     ```json
     {
       "type": "http_response",
       "reqId": "r_1",
       "status": 200,
       "headers": { "content-type": "application/json" },
       "bodyBase64": "..."
     }
     ```
   - 注意：CLI 安装接口 `/api/hub/engines/:id/install` 最长耗时 180s，代理超时请设为 `>= 180s`。

4. **公网 WebSocket 透传**：
   - 小程序连接：`wss://relay.your-domain.cn/h/<hostId>/ws?token=<lmp_token>`
   - 隧道消息：
     - 服务端 → PC：`{ "type": "ws_open", "connId": "c_1", "query": "?token=..." }`
     - 双向帧：`{ "type": "ws_frame", "connId": "c_1", "data": "<json string>" }`
     - 断开：`{ "type": "ws_close", "connId": "c_1", "code": 1000 }`

### 3.2 透传覆盖的桌面端桥接接口全清单（服务端只透传，无需解析）

以下全部由桌面端 `plugins/cn-engine-hub/server/mobile-bridge.ts` 提供，鉴权头为 `Authorization: Bearer <token>`（WebSocket 用 `?token=<token>`）：

- **基础探针与实时流**：
  - `GET /health`（无鉴权）
  - `GET /api/ping`
  - `WS /ws?token=<token>`（事件流：`hello` / `ping`↔`pong` / `subscribe_agent` / `unsubscribe_agent` / `agent_update` / `timeline_event` / `login_event` / `install_log`）
- **会话与聊天控制**：
  - `GET /api/workspaces`
  - `GET /api/agents?workspaceId=...`
  - `POST /api/agents`
  - `GET /api/agents/:id` / `DELETE /api/agents/:id`
  - `GET /api/agents/:id/timeline?limit=120`
  - `POST /api/agents/:id/prompt`
  - `POST /api/agents/:id/stop`
  - `POST /api/agents/:id/model`
  - `POST /api/agents/:id/recover`（智能报错一键换线路重试）
  - `POST /api/agents/:id/permissions/:requestId`（审批放行/拒绝）
- **CLI 引擎与 API 路由管理**：
  - `GET /api/hub/snapshot` / `GET /api/hub/composer-options` / `GET /api/hub/presets` / `GET /api/hub/catalog`
  - `POST /api/hub/routes` / `POST /api/hub/routes/:id/activate` / `POST /api/hub/routes/:id/test` / `DELETE /api/hub/routes/:id`
  - `POST /api/hub/engines/:id/install` / `POST /api/hub/engines/:id/bind` / `POST /api/hub/engines/:id/login`
  - `POST /api/hub/login-input` / `POST /api/hub/login-cancel`
  - `POST /api/hub/sync` / `POST /api/hub/prompt`

---

## 4. P2 任务：自建原生 E2EE 中继（替代 `relay.paseo.sh:443`）

- 仓库内置完整中继源码：`packages/relay/`（支持 Node / Docker / Cloudflare Workers）。
- 原生 App 与桌面端之间使用 Noise NK 端到端加密二进制帧，服务端仅按 `serverId` 撮合转发。
- 部署后开放 `wss://relay.your-domain.cn:443`，无需编写业务代码。

---

## 5. 服务端上线后：客户端一键切换清单

服务端部署拿到公网域名后，按此表修改即可全线切公网（**零业务代码重构**）：

| 端                               | 配置位置 / 文件                                                                | 修改项                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **桌面端（配对码）**             | 设置 → 引擎与模型中枢 / `plugins/cn-engine-hub/server/pair-code-service.ts`    | 填 `pairCodeServiceUrl` 或设环境变量 `LMP_PAIR_CODE_SERVICE_URL=https://api.your-domain.cn`                                                       |
| **原生 Android / iOS（配对码）** | `packages/app/src/hosts/pair-code-client.ts`                                   | 改 `DEFAULT_PRODUCTION_PAIR_CODE_URL = "https://api.your-domain.cn"`，或编译 APK 时设 `EXPO_PUBLIC_LMP_PAIR_SERVICE_URL`                          |
| **微信小程序（配对码 & 中继）**  | `packages/miniprogram/utils/lmp-client.js` & `project.config.json`             | 改 `DEFAULT_PAIR_CODE_SERVICE_URL = "https://api.your-domain.cn"`；`project.config.json` 填正式 `appid` 并置 `urlCheck: true`；微信后台加合法域名 |
| **桌面端（小程序中继）**         | 设置 → 引擎与模型中枢 / `plugins/cn-engine-hub/server/mobile-relay-adapter.ts` | 选「公网反代域名」填 `mobilePublicUrl`，或选「自建出站中继」填 `mobileRelayServerUrl` 并补全 `OutboundWssRelayAdapter`                            |
| **桌面端（原生 E2EE 中继）**     | `packages/server/src/server/config.ts`                                         | 改 `DEFAULT_RELAY_ENDPOINT` 或注入 `PASEO_RELAY_ENDPOINT=relay.your-domain.cn:443`                                                                |

---

## 6. 服务端自测与验收脚本（上线前必跑）

以部署地址 `BASE=https://api.your-domain.cn`（本地参考服务可用 `node docs/pair-code-server-reference.mjs`，`BASE=http://127.0.0.1:8787`）为例：

```bash
BASE="http://127.0.0.1:8787"

# 1. 健康检查（期望 200）
curl -i "$BASE/health"

# 2. 桌面端发码（期望 201，返回 6 位 code + revokeSecret）
RESP=$(curl -s -X POST "$BASE/v1/pair-codes" \
  -H "Content-Type: application/json" \
  -d '{
    "version": 1,
    "hostName": "Test-PC",
    "serverId": "srv_demo",
    "nativeOfferUrl": "https://app.paseo.sh/#offer=eyJ2IjoyfQ",
    "nativeDirectEndpoints": ["127.0.0.1:6788"],
    "miniProgram": { "url": "https://relay.your-domain.cn/h/demo", "token": "lmp_demo" },
    "ttlSeconds": 300
  }')
echo "$RESP"

# 3. 手机端首次兑换（期望 200，返回完整载荷）
CODE="<替换上面返回的6位code>"
curl -i "$BASE/v1/pair-codes/$CODE?client=native"

# 4. 二次重复兑换同一码（期望 410 CODE_CONSUMED）
curl -i "$BASE/v1/pair-codes/$CODE"

# 5. 非法格式（期望 400 INVALID_CODE）与不存在码（期望 404 CODE_NOT_FOUND）
curl -i "$BASE/v1/pair-codes/abc"
curl -i "$BASE/v1/pair-codes/999999"

# 6. 连续请求 10 次错误码（期望触发 429 RATE_LIMITED）
for i in $(seq 1 10); do
  curl -s -o /dev/null -w "%{http_code}\n" "$BASE/v1/pair-codes/000000"
done

# 7. 发新码并校验 DELETE 撤销（期望 200，随后 GET 返回 404）
```

> 更多中继部署细节、Nginx 反代模板与背景说明请配套查阅 `docs/SERVER_RELAY_HANDOFF.md` 与 `docs/pair-code-server-reference.mjs`。
