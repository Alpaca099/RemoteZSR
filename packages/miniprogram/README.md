# Let Me Play (LMP) — 微信小程序端

原生零构建微信小程序（iOS & Android 通用），与电脑端 **Let Me Play (LMP)** 保持完整功能对齐：

- **微信扫一扫秒连电脑**：扫描桌面端「手机连接」二维码自动写入地址与动态密钥，支持多台电脑切换。
- **双步新建对话（CLI × 模型分组）**：先选本地已安装 CLI（Claude Code / Codex / OpenCode / Antigravity / Qwen Code / Gemini CLI），再选模型（按「官方订阅」「其他厂商 API」「第三方中转站」分组）。
- **实时流式聊天 + 工具审批 + 对话内热切模型**：CLI 锁定防串线，点击顶部模型胶囊随时 0ms 热切模型，遇到敏感命令/文件操作直接弹出「允许 / 拒绝」卡片。
- **CLI 引擎中心**：手机远程一键国内镜像安装各厂 CLI、查看实时安装日志、远程发起官方账号 OAuth 登录并一键复制授权链接。
- **API 与模型路由（cc-switch）**：远程增删改 DeepSeek / 智谱 GLM / Kimi / 阿里云百炼 / MiniMax / 硅基流动 / 自定义中转站线路、一键测速与同步原生配置。

---

## 快速在手机上体验（局域网免服务器版）

1. **启动电脑端 LMP**：在左侧导航栏点击 **「手机连接」**，确认状态显示 `监听中 :18766` 并出现配对二维码。
2. **用微信开发者工具打开本项目**：
   - 打开「微信开发者工具」→ 导入项目 → 目录选择 `packages/miniprogram`
   - AppID 已默认使用测试号 `touristappid`（也可填自己的小程序 AppID）
   - 项目已内置 `urlCheck: false`（可在右上角「详情 → 本地设置」确认已勾选 **不校验合法域名、web-view、TLS 版本以及 HTTPS 证书**）
3. **真机扫码测试**：
   - 确保手机与电脑连在**同一个 Wi-Fi**
   - 在微信开发者工具点击 **「预览」**，用手机微信打开小程序
   - 在小程序首页点 **「微信扫一扫连接电脑」**，扫描电脑端「手机连接」界面的二维码即可连接！
4. **若真机提示无法访问**：
   - 在 Windows 防火墙放行 TCP `18766` 端口（或把当前 Wi-Fi 网络配置文件设为「专用网络」）；
   - 如果电脑有多个网卡（如虚拟网卡/VPN），在桌面端「手机连接」页点击切换真实的 `192.168.x.x` 局域网 IP 后重新扫码。

---

## 切换到自建中国大陆公网服务器（正式上线）

请将仓库内的 [`docs/SERVER_RELAY_HANDOFF.md`](../../docs/SERVER_RELAY_HANDOFF.md) 交给服务端同事或对应的 AI Agent：

- 电脑端预留了 `plugins/cn-engine-hub/server/mobile-relay-adapter.ts`（支持 Nginx/Frp 零代码反代与出站 WSS 反向隧道两种模式）；
- 小程序端仅需在 `project.config.json` 填入正式 AppID、开启 `urlCheck: true`，并在微信公众平台后台配置已 ICP 备案的 `https://` 与 `wss://` 合法域名即可！
