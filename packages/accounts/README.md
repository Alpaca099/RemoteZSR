# LMP 邮箱验证码登录

桌面账号中心使用邮箱验证码。小程序保留微信接口，邮箱账号独立创建，不自动继承微信会员或设备。

在 Resend 验证发信域名并创建仅发信的 API Key。在服务器 /etc/lmp/accounts.env 设置 LMP_RESEND_KEY 与 LMP_MAIL_FROM（已验证域名的发件地址），重启 lmp-accounts。不配置时返回 503。不要向聊天、客户端、日志或仓库发送密钥。

POST /v1/email/send 接收 JSON 字段 email。验证码 5 分钟有效，每个邮箱 60 秒后可再次发送，每个验证码最多验证 5 次。服务每日最多尝试发信 95 次，按 UTC 日期统计。重启后旧验证码失效。

POST /v1/email/verify 接收 email、code（6 位数字字符串）与 label（设备名）。成功返回 token、expiresAt、deviceId 和 user。首次登录创建账号。设备管理、会员查询和退出接口沿用已有定义。验证码只在内存中保存带密钥的摘要。发信测试使用模拟服务。

## 兼容微信接口说明

## 部署配置

设置 `LMP_WX_APPID`、`LMP_WX_SECRET`、`LMP_DB`、`LMP_ACCOUNT_PORT=3103`。参考 `lmp.env.example`。AppSecret 仅保存在服务器权限受限的环境文件。服务仅监听 `127.0.0.1`，由 Caddy 通过 HTTPS 反向代理至 `api.letmeplay.cn`。不要提交或下发 AppSecret、微信 `session_key` 和运营令牌。

部署前备份既有数据库。设置 `LMP_DB` 为 SQLite 文件绝对路径。服务迁移保留旧表，但旧认证接口关闭，旧客户端令牌失效。旧会员权益不会自动转移至新微信账号。运行 `node --test test.mjs`，再运行 `node main.mjs serve`。默认端口 3103，`GET /health` 为健康检查。管理命令使用服务相同的数据库和用户 ID，例如 `node main.mjs plan <用户ID> pro 30`。也支持 `show`、`disable`、`enable`、`revoke`。仅本机服务器管理员执行。

生产 Node 路径示例 `/opt/lmp/accounts/node`。systemd 示例见 `lmp-accounts.service.example`。

## 微信登录

1. 小程序调用 `wx.login()` 获取一次性 code。
2. 小程序调用 `POST /v1/auth/wechat`，JSON `{"code":"<wx.login code>"}`。
3. LMP 后端通过 HTTPS 调微信 `jscode2session` 验证 code。
4. 后端以不可逆摘要关联 `(appid, openid)`。首次登录自动建立 free 账号。响应不包含 openid 或 session_key。
5. 返回 `{token,expiresAt,user:{id,provider:"wechat",createdAt,plan,planExpiresAt,disabled}}`。后续请求使用 `Authorization: Bearer <token>`。

LMP token 有效 7 天，可重新登录续期。微信 code 仅用一次，摘要保留 10 分钟防重放。正式小程序需将 API HTTPS 域名加入微信后台的 request 合法域名。

## 微信 HTTP 接口

所有 body 使用 `application/json`，上限 4096 字节。响应禁止缓存。

| 方法 | 路径              | 鉴权   | 用途                            |
| ---- | ----------------- | ------ | ------------------------------- |
| POST | `/v1/auth/wechat` | 无     | 微信登录，body `{"code":"..."}` |
| GET  | `/v1/me`          | Bearer | 查询当前用户和会员状态          |
| POST | `/v1/logout`      | Bearer | 退出当前会话                    |
| POST | `/v1/logout-all`  | Bearer | 退出所有会话                    |

微信错误码 40029/40163 映射 401，45011 映射 429，微信故障返回 502，缺少 AppID 或 Secret 返回 503。Token 在数据库中仅保存 SHA-256 摘要。

## 已停用的桌面微信入口（保留兼容接口）

在微信开放平台配置网站应用，回调域名为 api.letmeplay.cn，当前回调地址为 https://api.letmeplay.cn:8446/v1/web/callback 。需在正式应用核验该端口和回调。仅在服务器 /etc/lmp/accounts.env 内配置 LMP_WX_WEB_APPID 和 LMP_WX_WEB_SECRET，重启 lmp-accounts 后生效。小程序的 LMP_WX_APPID 和 LMP_WX_SECRET 独立配置。网站和小程序绑定到同一开放平台账号，双方提供相同 UnionID 时共用用户。已存在的两个不同用户不会自动合并。

1. POST /v1/web/start 提交设备名称 label，服务返回微信页面地址 url、state、verifier、expiresAt。未配置返回 503。verifier 仅保留在发起扫码的窗口内。
2. 微信页面在内嵌窗口完成授权，回调页向同源父窗口传递一次性 code 和 state。地址栏立即移除参数，代理访问日志需排除回调查询串。
3. POST /v1/web/finish 提交 code、state、verifier。服务端校验后换取微信身份，签发桌面会话。请求有效期五分钟，只能兑换一次。进程重启后需重新扫码。桌面会话仅用于账号管理。

## 兼容接口（旧版小程序扫码）

1. 桌面端调用 `POST /v1/desktop/start`，body `{}`。响应 `{ticket,pollToken,expiresAt}`，有效 2 分钟。
2. 二维码只包含随机 ticket。
3. 在小程序内扫描普通二维码，提示用户只确认本人电脑上的登录请求。确认前提示用户核对当前电脑。设备名称由桌面填写，仅供辨认。
4. 小程序以微信 Bearer 会话调用 `POST /v1/desktop/approve`，body `{"ticket":"..."}`。
5. 桌面端每 2 秒调用 `POST /v1/desktop/poll`，body `{"pollToken":"...","label":"我的电脑"}`。待确认返回 `{status:"pending"}`，批准后一次性返回 `{token,expiresAt,user,deviceId}`，过期返回 410。
6. 桌面 token 仅由桌面端保存，与批准授权的微信账号关联。小程序不得取得此 token。

票据仅通过 HTTPS 传输，禁止写入访问日志。每张票据只能兑换一次。

## 运营管理

`node main.mjs show <用户ID>`、`node main.mjs plan <用户ID> pro 30`、`node main.mjs plan <用户ID> business 365`、`node main.mjs plan <用户ID> free`、`node main.mjs disable <用户ID>`、`node main.mjs enable <用户ID>`、`node main.mjs revoke <用户ID>`。会员设置以当前时间计算有效期。会员字段尚未接入支付或远控授权。设备归属检查和具体操作审批需单独实现。

当前无支付、手机号解密、找回流程或公网运营控制台。账号用户可在账号中心执行注销，邮件账号需再次输入注册邮箱并确认“注销账号”。服务会删除账号身份、登录会话、设备绑定、远控授权关联、版本投放记录和账号审计记录，并清除已使用邀请码所存邮箱。注销不可恢复，原邮箱可重新注册为全新账号。生产上线前需测试数据库备份恢复，并校准反向代理 IP 限流。会员等级本身不应授予客户端远控权限。

`POST /v1/account/delete` 需要当前有效 Bearer 会话和 JSON 字段 `confirm: "注销账号"`。邮箱账号还需提供与当前身份匹配的 `email`。成功返回 `{"ok":true}`，原会话随即失效。

## 桌面登录管理

公网基址为 https://api.letmeplay.cn:8446 ，浏览器打开 /account 。健康检查为 /accounts/health 。小程序需在真机验证当前域名和端口。未设置微信参数时，登录和二维码申请均返回 503。设备名称 label 可省略，填写时限 1 至 40 个 UTF-16 代码单元，不允许空白名称和控制字符。

- GET /v1/devices 使用 Bearer，返回 `{devices:[{id,label,createdAt,expiresAt,current}]}`。时间为 Unix 毫秒，current 表示发起查询的桌面会话。小程序查询时均为 false。
- DELETE /v1/devices/{id} 使用 Bearer，无请求体。成功返回 `{"ok":true}`，对应登录立即失效。不存在或属于其他用户时返回 404。
- 每个账号最多同时保留 5 个会话，含小程序与桌面。浏览器用 sessionStorage 保存当前登录，关闭页面前可主动退出。设备 ID 仅标识一次登录，不代表物理设备绑定或远控许可。

部署时将 index.html、qr.js、QR-LICENSE.txt、ui.js 与 accounts.mjs 放在同一目录。Caddy 将 /account、/account/ui.js、/account/qr.js、/v1/\* 原路径转发至 127.0.0.1:3103。将 /accounts/health 重写为 /health 后转发。对应渠道的微信字段留空时暂停该渠道登录，配置后重启 lmp-accounts。

## 网页版（Web Edition）部署与 CORS

- **构建静态产物**：`npm run build:web --workspace=@getpaseo/app`（输出至 `packages/app/dist/`）。
- **生产部署示例**：参见同目录 `web.caddy.example`（将 `packages/app/dist/` 部署到 `https://app.letmeplay.cn`，同源反代 `/v1/*` 与 `/updates/*` 至 `127.0.0.1:3103`，禁止暴露 `/internal/*`）。
- **CORS 白名单**：`accounts.mjs` 已为 `/v1/*` 与 `/updates/*` 放行 `https://app.letmeplay.cn`、`https://letmeplay.cn`、`https://www.letmeplay.cn`、`http://localhost:*`、`http://127.0.0.1:*` 以及环境变量 `LMP_CORS_ORIGINS` 中配置的域名；`/internal/*` 永不下发 CORS 头。
- **本地一键联调**：运行 `powershell -ExecutionPolicy Bypass -File scripts/web-cn.ps1`，在 `http://127.0.0.1:8088` 启动网页版，并自动将 `/lmp-api/*` 反代至 `https://api.letmeplay.cn:8446/*`。

## 私有运营后台维护

后台通过 SSH 隧道连接 `/run/lmp-ops/admin.sock`，浏览器地址为 `http://127.0.0.1:13114/`。后台按概览、用户设备、内测邀请、版本发布、操作日志与系统状态分栏。

- 邀请码每批 1 至 100 个，有效期 1 至 365 天，备注最多 120 字。明文仅在生成响应中提供，服务仅保存摘要。每码限一个邮箱。
- 日志按对象 ID、操作类型及北京时间范围查询，每页 30 条。翻页使用日志游标。
- 近期上报按近 30 天的账号与平台组合统计。心跳活跃按近 90 秒统计，和有效登录状态分开显示。
- 普通请求 30 秒超时，上传 30 分钟超时。连接中断时先刷新核对操作结果。刷新版本列表保留当前选择与表单，手动切换版本载入对应说明。

### 数据库定时备份

安装 `backup.py` 至 `/opt/lmp/ops/backup.py`，将 `lmp-accounts-backup.service`、`lmp-accounts-backup.timer` 安装至 `/etc/systemd/system/`。创建 `/opt/lmp/backups/accounts`，设置为 lmp 所有、权限 0700。执行 `systemctl daemon-reload` 和 `systemctl enable --now lmp-accounts-backup.timer`，首次执行 `systemctl start lmp-accounts-backup.service`。

任务每日 UTC 03:20 触发，附加最多 5 分钟随机延迟，保留最近 14 份成功快照。使用 SQLite 在线备份接口，复制到独立临时数据库并执行完整性、外键和关键表读取检查。失败时保留已有快照和最近成功时间，后台显示异常，超过 36 小时未成功也视为异常。状态文件位于数据库同目录的 `backup-status.json`。

备份保存在同一台服务器，跨服务器副本需另行配置。代码和安装包不包含在此数据库备份内。实际恢复需停止账号与后台服务并另存现库快照，使用选定备份恢复后核对账号、绑定和邀请码数据。

验证命令为 `node --test packages/accounts/ops.test.mjs packages/accounts/beta.test.mjs packages/accounts/releases.test.mjs packages/accounts/test.mjs`、`node --test packages/accounts/ops.ui.test.mjs` 和 `python packages/accounts/backup.test.py`。浏览器测试默认使用本机 Edge，可通过 `LMP_TEST_BROWSER` 指定 Playwright channel。
