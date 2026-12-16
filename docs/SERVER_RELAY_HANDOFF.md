# Let Me Play (LMP) — 服务端中继对接与切换指南（给服务端同事 & AI Agent）

> **致服务端同学 / 你的 Coding Agent**：
> 本文档说明 LMP 当前两条远程连接通道的架构现状、为什么先复用 Paseo 官方免费中继，以及把服务器平滑切换到你们自建中国大陆服务器的 **精确文件位置、协议格式与切入点**。
> 代码库中所有需要你改动或对接的位置都已统一标注 `// [COWORKER-RELAY-HANDOFF]`，直接全局搜索即可全部定位。

---

## 1. 当前双通道架构总览

LMP 目前同时保留两条互不干扰的远程通道：

| 通道                                 | 适用端                          | 当前默认行为（零成本可用）                                                                                       | 切换到自建服务器的难度                                                                              |
| ------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **通道 A：Paseo 原生 E2EE 中继**     | 桌面端 / Web 端 / 原生 App      | **直接蹭 Paseo 官方免费中继** `relay.paseo.sh:443`（Noise NK 端到端加密）                                        | **极简**：改 1 个环境变量或 1 行默认常量，即可切到自部署的 `packages/relay`                         |
| **通道 B：微信小程序 Mobile Bridge** | **微信小程序（iOS + Android）** | 默认同 Wi-Fi 局域网直连 `http://<LAN_IP>:18766` + `ws://<LAN_IP>:18766/ws`；预留了公网反代 & 出站 WSS 隧道双接口 | **即插即用**：支持零代码反代（Nginx/Frp）或实现 `OutboundWssRelayAdapter`（用户电脑零公网 IP 穿透） |

### 为什么微信小程序上线时必须切到你们自建的国内服务器？

1. **微信平台强约束**：小程序体验版/正式版的 `wx.request` 和 `wx.connectSocket` 必须配置**中国大陆 ICP 备案域名 + 有效 TLS 证书（HTTPS / WSS）**，无法直接配置 `relay.paseo.sh`。
2. **协议解耦**：Paseo 原生中继走的是 Noise NK 二进制帧 + 295 套私有协议；而小程序通过本项目的 `MobileBridgeServer`（`plugins/cn-engine-hub/server/mobile-bridge.ts`）只走干净的标准 **JSON REST + RFC-6455 WebSocket**，极大降低小程序包体积和服务端转发复杂度。

---

## 2. 通道 B 对接：为微信小程序提供中国大陆公网中继（重点）

桌面端插件已经内置完整 REST + WebSocket 服务在本地 `0.0.0.0:18766`（带 `Authorization: Bearer <lmp_token>` 常量时间鉴权）。

### 方案 B1：单机 / 内测最快上线（零改代码，5 分钟）

用 Nginx / Caddy / Frp / Cloudflare Tunnel 将已备案域名反向代理到电脑端 `127.0.0.1:18766`（注意开启 WebSocket Upgrade 支持）：

```nginx
server {
    listen 443 ssl http2;
    server_name lmp.your-domain.com;

    # TLS 证书配置略...

    location /ws {
        proxy_pass http://127.0.0.1:18766/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:18766;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

然后在 LMP 桌面端 **设置 → 引擎与模型中枢 → 手机与小程序远程连接** 中填写：

- 公网访问域名：`https://lmp.your-domain.com`（或设置环境变量 `LMP_MOBILE_PUBLIC_URL=https://lmp.your-domain.com`）

桌面端「手机连接」页面的二维码会自动切换为 `lmp://connect?url=https%3A%2F%2Flmp.your-domain.com&token=...`，**小程序端和桌面端 UI 均无需改一行代码**！

---

### 方案 B2：商业化多用户版（PC 主动出站 WSS 反向隧道，用户零配置 NAT 穿透）

终端用户电脑都在家庭/公司路由器 NAT 后面，不可能让用户自己装 frp。推荐你们在备案服务器上部署一个轻量多租户中继服务（Node / Go / Rust 均可）：

#### 1) 电脑端切入点（已预留完整接口）

- **文件**：`plugins/cn-engine-hub/server/mobile-relay-adapter.ts`
- **类名**：`OutboundWssRelayAdapter`（搜索 `// [COWORKER-RELAY-HANDOFF]`）
- **配置字段**：`hubSettings.mobileRelayMode = "outbound_wss_tunnel"`、`hubSettings.mobileRelayServerUrl = "wss://relay.your-domain.com/lmp-host"`（支持环境变量 `LMP_MOBILE_RELAY_URL`）。

#### 2) 推荐隧道协议（JSON + Base64，实现 < 150 行）

1. **PC 注册上线**：PC 主动连接 `wss://relay.your-domain.com/lmp-host`，发送：
   ```json
   {
     "type": "host_register",
     "hostName": "Alice-PC",
     "tokenHash": "<sha256(pairingToken)>"
   }
   ```
2. **服务端分配专属公网入口**：
   ```json
   {
     "type": "registered",
     "hostId": "h_9f8a7c6b",
     "publicUrl": "https://relay.your-domain.com/h/h_9f8a7c6b"
   }
   ```
   `OutboundWssRelayAdapter` 收到后将 `this.publicUrl` 置为该地址并标记 `connected = true`，**桌面端二维码会立即自动切到这个公网 HTTPS 入口**！
3. **转发小程序 HTTP 请求**：
   - 小程序请求：`POST https://relay.your-domain.com/h/h_9f8a7c6b/api/agents`（携带 `Authorization: Bearer lmp_xxx`）
   - 中继服务器下发给对应 PC 隧道：
     ```json
     {
       "type": "http_request",
       "reqId": "r_1",
       "method": "POST",
       "path": "/api/agents",
       "headers": { "authorization": "Bearer lmp_xxx", "content-type": "application/json" },
       "bodyBase64": "..."
     }
     ```
   - PC 端 `OutboundWssRelayAdapter` 转发到 `http://127.0.0.1:18766/api/agents`，回传：
     ```json
     {
       "type": "http_response",
       "reqId": "r_1",
       "status": 200,
       "headers": { "content-type": "application/json" },
       "bodyBase64": "..."
     }
     ```
4. **转发小程序 WebSocket 实时流**：
   - 小程序连接：`wss://relay.your-domain.com/h/h_9f8a7c6b/ws?token=lmp_xxx`
   - 中继服务器下发 `{ "type": "ws_open", "connId": "c_1", "query": "?token=lmp_xxx" }`
   - 双向透传 `{ "type": "ws_frame", "connId": "c_1", "data": "<json string>" }`，断开时发 `{ "type": "ws_close", "connId": "c_1", "code": 1000 }`。

#### 3) 微信小程序端需要改什么？

- **代码侧几乎零改动**！`packages/miniprogram/utils/lmp-client.js` 已经预留了 `DEFAULT_RELAY_HOST` 常量与 `// [COWORKER-RELAY-HANDOFF]` 注释。
- **微信公众平台后台操作**：
  1. 在 `packages/miniprogram/project.config.json` 将 `"appid": "touristappid"` 替换为正式 AppID，并将 `"urlCheck": true`。
  2. 在微信公众平台 → 开发管理 → 开发设置 → **服务器域名** 中添加：
     - `request 合法域名`：`https://relay.your-domain.com`
     - `socket 合法域名`：`wss://relay.your-domain.com`

---

## 3. 通道 A 对接：替换 Paseo 原生 E2EE 中继（可选）

如果后续也想把原生桌面端 / Web 端从 `relay.paseo.sh:443` 迁移到自建国内服务器：

1. **开源中继代码已在仓库里**：直接位于 `packages/relay/`（支持 Cloudflare Workers 或任意 Node/Docker 服务器部署）。
2. **客户端切换点**（均已加 `// [COWORKER-RELAY-HANDOFF]` 注释）：
   - `packages/server/src/server/config.ts`：`DEFAULT_RELAY_ENDPOINT = "relay.paseo.sh:443"`
   - 无需改代码也可直接通过环境变量注入：
     ```bash
     PASEO_RELAY_ENDPOINT=paseo-relay.your-domain.com:443
     PASEO_RELAY_PUBLIC_ENDPOINT=paseo-relay.your-domain.com:443
     PASEO_RELAY_USE_TLS=true
     ```
   - 或写入用户 `~/.paseo/config.json` 的 `daemon.relay.endpoint`。

---

## 4. 关键文件索引（按搜索标记 `[COWORKER-RELAY-HANDOFF]`）

1. `plugins/cn-engine-hub/server/mobile-relay-adapter.ts` — **小程序出站中继适配器（主要实现位置）**
2. `plugins/cn-engine-hub/server/mobile-bridge.ts` — 本地 REST + WS 桥接服务（端口 18766，含全量聊天/引擎/路由/审批 API）
3. `plugins/cn-engine-hub/shared/contracts.ts` — `hubSettings`（`mobileRelayMode` / `mobilePublicUrl` / `mobileRelayServerUrl`）
4. `plugins/cn-engine-hub/client/settings-screen.tsx` — 桌面端中继配置表单 UI
5. `packages/miniprogram/utils/lmp-client.js` — 小程序 HTTP/WS 客户端与默认域名入口
6. `packages/server/src/server/config.ts` — Paseo 原生中继默认域名切换点
7. `packages/relay/` — Paseo 原生 E2EE 中继完整源码
