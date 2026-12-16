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
  if (r.status === 401) reset();
  const data = await r.json();
  if (!r.ok)
    throw Error(
      {
        503: "微信登录尚未开放，请稍后重试。",
        401: "登录已失效，请重新扫码。",
        410: "二维码已失效，请重新生成。",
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
    "微信账号 · " + { free: "免费版", pro: "专业版", business: "企业版" }[me.plan];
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
el("start").addEventListener("click", async () => {
  const label = el("label").value.trim();
  if (!label) return say("请填写设备名称。");
  el("start").disabled = el("label").disabled = true;
  say("正在获取二维码…");
  try {
    const { ticket, pollToken, expiresAt } = await api("desktop/start", {});
    el("qr").src = await LmpQr.toDataURL(ticket, { width: 420, margin: 4 });
    el("qr").hidden = false;
    while (Date.now() < expiresAt) {
      say("等待微信确认，剩余 " + Math.ceil((expiresAt - Date.now()) / 1000) + " 秒");
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const result = await api("desktop/poll", { pollToken, label });
      if (result.token) {
        token = result.token;
        sessionStorage.setItem("lmpAccount", token);
        await show();
        return;
      }
    }
    say("二维码已过期，请重新生成。");
  } catch (e) {
    say(e.message);
  } finally {
    el("qr").hidden = true;
    el("qr").removeAttribute("src");
    el("start").disabled = el("label").disabled = false;
  }
});
if (token) show().catch((e) => say(e.message));
