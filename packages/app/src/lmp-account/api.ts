export interface Computer {
  id: string;
  label: string;
  online: boolean;
}
export interface Device {
  kind?: string;
  id: string;
  label: string;
  current: boolean;
  online: boolean;
  seen: number;
}
export interface Session {
  token: string;
  email: string;
  expiresAt: number;
  uid: string;
}
export interface Binding {
  id: string;
  proof: string;
}

export class AccountError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const messages: Record<string, string> = {
  update_required:"请先在设备管理中检查版本更新，再使用远程控制。",
  invalid_email: "请填写有效的邮箱地址。",
  invalid_code: "验证码不匹配，请使用最新邮件中的验证码。",
  code_exhausted: "已达到尝试次数上限，请重新获取验证码。",
  code_unavailable: "验证码已失效，请核对邮箱并重新获取。",
  code_pending: "验证码正在发送，请稍候。",
  cooldown: "请在上次发送 60 秒后重试。",
  quota: "今天的发信额度已用完，请明天再试。",
  mail_failed: "验证码发送失败，请稍后重试。",
  disabled: "账号已停用，请联系管理员。",
  unbind_code: "解绑验证码有误或过期，请核对邮件。",
  binding_required: "设备授权已失效，请重新绑定。",
  binding_limit: "该账号已绑定其他手机，请先解绑原手机。",
  host_missing: "电脑已关闭共享，请刷新列表。",
  host_offline: "电脑已离线，请稍后重试。",
  already_bound: "当前登录已绑定，请刷新列表。",
  disconnected: "设备已断开，请重新连接。",
  not_found: "设备记录已更新，请刷新列表。",
};

export function createAccountApi(request: typeof fetch = fetch) {
  async function call<T>(
    path: string,
    token?: string,
    body?: object
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      path === "control/release" ? 3000 : 12000
    );
    try {
      const res = await request("https://api.letmeplay.cn:8446/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Lmp-Version":require("../../package.json").version,"X-Lmp-Platform":"android",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        credentials: "omit",
        signal: controller.signal,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await res.json();
      if (!res.ok) {
        const fallback =
          res.status === 429
            ? "请求频繁，请稍后重试。"
            : "请求失败，请稍后重试。";
        const message =
          token && res.status === 401 ? "登录已失效，请重新登录。" : fallback;
        throw new AccountError(res.status, messages[data?.error] ?? message);
      }
      return data as T;
    } catch (error) {
      if (error instanceof AccountError) throw error;
      throw new AccountError(0, "无法连接账号服务，请检查网络后重试。");
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    send: (email: string) =>
      call<{ retryAfter: number }>("email/send", undefined, {
        email: email.trim(),
      }),
    async verify(email: string, code: string): Promise<Session> {
      const address = email.trim().toLowerCase();
      const result = await call<{
        token: string;
        expiresAt: number;
        user: { id: string };
      }>("email/verify", undefined, {
        email: address,
        code: code.trim(),
        label: "LMP 安卓手机",
      });
      if (
        !result.token ||
        !result.user?.id ||
        !(result.expiresAt > Date.now())
      ) {
        throw new AccountError(0, "登录结果无效，请重新登录。");
      }
      return {
        token: result.token,
        expiresAt: result.expiresAt,
        email: address,
        uid: result.user.id,
      };
    },
    me: (token: string) => call<{ id: string }>("me", token),
    computers: (token: string) =>
      call<{ hosts: Computer[] }>("control/list", token, {}),
    select: (token: string, id: string) =>
      call<{ ticket: string; serverId: string; daemonPublicKeyB64: string }>(
        "control/select",
        token,
        { id }
      ),
    ready: (token: string, id: string) =>
      call<{ ok: boolean }>("control/ready", token, { id }),
    release: (token: string) => call("control/release", token, {}),
    devices: (token: string) => call<{ devices: Device[] }>("bindings", token),
    bind: (token: string, proof: string) =>
      call<{ id: string }>("bindings/bind", token, {
        kind: "mobile", label: "我的安卓手机",
        proof,
      }),
    connect: (token: string, binding: Binding) =>
      call("bindings/connect", token, { ...binding, kind: "mobile" }),
    pulse: (token: string, binding: Binding) =>
      call("bindings/pulse", token, { ...binding, kind: "mobile" }),
    sendRemoval: (token: string, id: string, email: string) =>
      call("bindings/send-remove", token, { id,email }),
    remove: (token: string, id: string, code: string) =>
      call("bindings/remove", token, { id,code }),
    logout: (token: string) => call("logout", token, {}),
  };
}
