const el = (id) => document.getElementById(id);
let token = sessionStorage.getItem("lmpAccount");
const say = (text) => (el("msg").textContent = text);
function reset() {
  sessionStorage.removeItem("lmpAccount");
  token = null;
  el("panel").hidden = true;
  el("login").hidden = false;
  el("devices").replaceChildren();
}
async function api(path, body, method = body ? "POST" : "GET") {
  const r = await fetch("/v1/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(9000),
  });
  if (r.status === 401 && path === "email/verify") throw Error("验证码错误或已过期，请重试。");
  if (r.status === 401) reset();
  const data = await r.json();
  if (!r.ok)
    throw Error(
      {
        503: "邮箱服务尚未开通，请稍后再试。",
        401: "登录已失效，请重新验证。",
        502: "邮件发送失败，请稍后再试。",
        429: "请求较多，请稍后重试。",
      }[r.status] || "请求未完成，请重试。",
    );
  return data;
}
async function show() {
  const me = await api("me");
  el("panel").hidden = false;
  el("login").hidden = true;
  el("plan").textContent =
    "邮箱账号 · " + { free: "免费版", pro: "专业版", business: "企业版" }[me.plan];
  const { devices } = await api("devices");
  say("");
  el("devices").replaceChildren();
  for (const d of devices) {
    const line = document.createElement("article"),
      btn = document.createElement("button");
    line.textContent =
      d.label +
      (d.current ? "（本机）" : "") +
      " · " +
      new Date(d.expiresAt).toLocaleDateString() +
      " 到期";
    btn.textContent = "移除登录";
    btn.className = "light";
    btn.addEventListener("click", async () => {
      if (!confirm("确定退出 " + d.label + " 的账号登录？")) return;
      try {
        await api("devices/" + d.id, null, "DELETE");
        if (d.current) reset();
        else await show();
      } catch (e) {
        say(e.message);
      }
    });
    line.append(btn);
    el("devices").append(line);
  }
}
el("refresh").addEventListener("click", () => show().catch((e) => say(e.message)));
el("logout").addEventListener("click", async () => {
  try {
    await api("logout", {});
    reset();
    say("已退出");
  } catch (e) {
    say(e.message);
  }
});
el("send").addEventListener("click", async () => {
  const btn = el("send");
  if (!el("email").reportValidity()) return;
  btn.disabled = true;
  say("正在发送…");
  try {
    await api("email/send", { email: el("email").value.trim() });
    say("验证码已发送，5 分钟内有效。请检查收件箱和垃圾邮件。");
    el("code").focus();
    let left = 60;
    btn.textContent = "60 秒后重新发送";
    const timer = setInterval(() => {
      left--;
      btn.textContent = left + " 秒后重新发送";
      if (left <= 0) {
        clearInterval(timer);
        btn.textContent = "重新发送";
        btn.disabled = false;
      }
    }, 1000);
  } catch (e) {
    btn.disabled = false;
    say(e.message);
  }
});
el("start").addEventListener("click", async () => {
  if (!el("email").reportValidity()) return;
  const code = el("code").value.trim(),
    label = el("label").value.trim();
  if (!/^\d{6}$/.test(code) || !label) return say("请填写 6 位验证码和设备名称。");
  el("start").disabled = true;
  try {
    const result = await api("email/verify", { email: el("email").value.trim(), code, label });
    token = result.token;
    sessionStorage.setItem("lmpAccount", token);
    el("code").value = "";
    await show();
  } catch (e) {
    say(e.message);
  } finally {
    el("start").disabled = false;
  }
});
if (token) show().catch((e) => say(e.message));
