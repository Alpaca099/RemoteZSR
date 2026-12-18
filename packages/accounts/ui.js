const el = (id) => document.getElementById(id);
const desktop = window.lmpAccount;
let token = sessionStorage.getItem("lmpAccount");
const say = (text) => (el("msg").textContent = text);
function reset() {
  el("retryLogin").hidden = true;
  el("email").value = "";
  el("code").value = "";
  clearInterval(pulseTimer);
  el("bindings").replaceChildren();
  sessionStorage.removeItem("lmpAccount");
  token = null;
  el("panel").hidden = true;
  el("login").hidden = false;
  el("devices").replaceChildren();
}
async function api(path, body, method = body ? "POST" : "GET") {
  const r = desktop
    ? await desktop.call(path, body)
    : await fetch("/v1/" + path, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(9000),
      });
  const data = desktop ? r.data : await r.json();
  if (!r.status) throw Error("无法连接账号服务，请检查网络后重试。");
  if (path.startsWith("bindings/") && !r.ok && r.status !== 401)
    throw Error(
      {
        unbind_code: "验证码错误或已过期，请重新核对。",
        cooldown: "请稍后再发送验证码。",
        binding_limit: "该账号已绑定另一台电脑，请先解绑原电脑。",
        already_bound: "此登录已绑定设备，请刷新列表。",
        invalid_label: "请输入 1 至 40 个字符的设备名。",
        not_found: "设备已解绑，请刷新列表。",
        disconnected: "已断开，请刷新列表。",
      }[data.error] || "设备操作失败，请稍后重试。",
    );
  if (r.status === 401 && path === "email/verify")
    throw Error(
      {
        code_pending: "邮件发送中，请稍后再试。",
        code_unavailable: "该邮箱没有可用的验证码，请核对邮箱后重新获取。",
        code_exhausted: "已输错 5 次，请重新获取验证码。",
        invalid_code: "验证码不匹配，请输入最新一封邮件中的 6 位数字。",
      }[data.error] || "请核对邮箱和验证码。",
    );
  if (r.status === 401) reset();
  if (!r.ok)
    throw Error(
      {
        503: "邮箱服务尚未开通，请稍后再试。",
        401: "登录已失效，请重新验证。",
        502: "邮件发送失败，请稍后再试。",
        429: "请求较多，请稍后重试。",
        confirmation_required: "请输入“注销账号”以确认。",
        email_required: "请输入与当前账号匹配的邮箱。",
      }[r.status] || "请求未完成，请重试。",
    );
  return data;
}
let pulseTimer;
function action(title, fn) {
  const button = document.createElement("button");
  button.className = "light";
  button.textContent = title;
  button.onclick = async () => {
    button.disabled = true;
    try {
      await fn();
    } catch (e) {
      say(e.message);
    } finally {
      button.disabled = false;
    }
  };
  return button;
}
async function bindings(uid) {
  const storage = "lmpDevice:" + uid;
  const { devices } = await api("bindings");
  clearInterval(pulseTimer);
  const local = JSON.parse(localStorage.getItem(storage) || "null");
  const mine = devices.find((d) => d.id === local?.id);
  if (!mine) localStorage.removeItem(storage);
  const bind = el("bind");
  el("bindName").hidden = !desktop || !!mine;
  bind.hidden = !desktop || !!(mine?.current && mine.kind === "desktop");
  bind.textContent = mine ? "重新连接此设备" : "绑定此设备";
  bind.onclick = async () => {
    bind.disabled = true;
    try {
      if (mine) await api("bindings/connect", local);
      else {
        const label = el("machine").value.trim();
        if (!label) return say("请填写本机名称。");
        const proof = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
          v.toString(16).padStart(2, "0"),
        ).join("");
        const { id } = await api("bindings/bind", { proof, label });
        localStorage.setItem(storage, JSON.stringify({ id, proof }));
      }
      if (desktop && (await desktop.call("state")).locked) {
        if (!(await desktop.call("resume"))) say("暂时无法验证绑定，请重试。");
        return;
      }
      await show();
    } catch (e) {
      say(e.message);
    } finally {
      bind.disabled = false;
    }
  };
  const list = el("bindings");
  list.replaceChildren();
  const slots = document.createElement("p");
  slots.textContent =
    "手机 " +
    Number(devices.some((d) => d.kind === "mobile")) +
    "/1 · 电脑 " +
    Number(devices.some((d) => d.kind === "desktop")) +
    "/1";
  list.append(slots);
  for (const d of devices) {
    const line = document.createElement("article");
    const id = d.id;
    line.textContent =
      (d.kind === "mobile" ? "手机 · " : d.kind === "desktop" ? "电脑 · " : "旧设备 · ") +
      d.label +
      (d === mine ? "（本机）" : "") +
      (d.online ? " · 账号页在线" : " · 离线 · 上次活动 " + new Date(d.seen).toLocaleString());
    const name = document.createElement("input");
    name.maxLength = 40;
    name.defaultValue = d.label;
    name.setAttribute("aria-label", "新设备名称");
    line.append(
      name,
      action("保存新名称", async () => {
        const label = name.value.trim();
        if (!label) return say("请填写设备名称。");
        await api("bindings/rename", { id, label });
        await show();
      }),
    );
    if (d === mine && d.current)
      line.append(
        action("断开在线状态", async () => {
          await api("bindings/disconnect", local);
          await show();
        }),
      );
    line.append(
      action("解绑", async () => {
        if (!confirm("解绑 " + d.label + " 并退出其当前关联的登录？")) return;
        clearInterval(pulseTimer);
        const email = desktop ? undefined : prompt("请输入登录邮箱");
        if (!desktop && !email) return;
        await api("bindings/send-remove", { id, email });
        const input = document.createElement("input");
        input.placeholder = "邮箱解绑验证码，5 分钟内有效";
        input.maxLength = 6;
        input.inputMode = "numeric";
        line.append(
          input,
          action("确认解绑", async () => {
            await api("bindings/remove", { id, code: input.value.trim() });
            if (d === mine) localStorage.removeItem(storage);
            if (d.current) reset();
            else await show();
          }),
        );
        input.focus();
      }),
    );
    list.append(line);
  }
  if (desktop && mine?.current && mine.kind === "desktop") {
    await api("bindings/pulse", local);
    pulseTimer = setInterval(async () => {
      try {
        if (
          !el("bindings").contains(document.activeElement) &&
          !Array.from(list.querySelectorAll("input")).some(
            (input) => input.value !== input.defaultValue,
          )
        )
          await bindings(uid);
        else await api("bindings/pulse", local);
      } catch (e) {
        clearInterval(pulseTimer);
        say(e.message);
      }
    }, 30000);
  }
}
function displaySharing(enabled) {
  el("sharing").hidden = false;
  el("sharing").textContent = enabled ? "关闭同账号控制" : "允许同账号控制";
  el("sharing").dataset.enabled = String(enabled);
}
el("sharing").onclick = async () => {
  const button = el("sharing");
  button.disabled = true;
  try {
    displaySharing(await desktop.call("sharing", { enabled: button.dataset.enabled !== "true" }));
  } catch {
    say("设置失败，请重试。");
  } finally {
    button.disabled = false;
  }
};
async function show() {
  if (desktop && !(await desktop.call("state")).locked)
    displaySharing(await desktop.call("sharing"));
  else el("sharing").hidden = true;
  const me = await api("me");
  el("panel").hidden = false;
  el("login").hidden = true;
  el("plan").textContent =
    "邮箱账号 · " + { free: "免费版", pro: "专业版", business: "企业版" }[me.plan];
  const { devices } = await api("devices");
  await bindings(me.id);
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
el("logoutAll").addEventListener("click", async () => {
  if (!confirm("退出所有设备的账号登录？其他设备需要重新验证邮箱才能登录。")) return;
  try {
    await api("logout-all", {});
    if (desktop) await desktop.call("logout");
    reset();
    say("已退出所有设备。");
  } catch (e) {
    say(e.message);
  }
});
el("deleteAccount").addEventListener("click", async () => {
  if (!confirm("注销后账号、设备绑定和全部登录会话都会删除，且无法恢复。确定继续吗？")) return;
  const me = await api("me");
  let email = "";
  if (me.provider === "email") {
    email = desktop ? (await desktop.call("state")).email : prompt("请输入此账号的登录邮箱");
  }
  if (email === null) return;
  if (me.provider === "email" && !email) return say("无法读取当前登录邮箱，请重新登录后再试。");
  const phrase = prompt("请输入“注销账号”以完成操作");
  if (phrase === null) return;
  try {
    await api("account/delete", { email, confirm: phrase });
    if (desktop) await desktop.call("logout");
    reset();
    say("账号及其设备绑定已注销。");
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
    el("code").value = "";
    say("验证码已发送，5 分钟内有效。请使用最新一封邮件中的验证码。");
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
    if (desktop) {
      el("code").value = "";
      await show();
      say("请先绑定或重新连接这台电脑。");
      return;
    }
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
if (desktop) {
  desktop.onReset(reset);
  desktop
    .call("state")
    .then(async ({ email, locked }) => {
      if (!email) return;
      el("login").hidden = true;
      if (!locked) {
        el("panel").hidden = false;
        show().catch((e) => say(e.message));
        return;
      }
      try {
        await show();
        if (await desktop.call("resume")) return;
        say("请先绑定或重新连接这台电脑。");
      } catch {
        el("retryLogin").hidden = false;
      }
      el("resume").onclick = async () => {
        if (!(await desktop.call("resume"))) say("验证失败，请稍后重试或重新登录。");
      };
      el("forget").onclick = async () => {
        await desktop.call("forget");
        reset();
      };
    })
    .catch(() => say("账号窗口初始化失败，请重启客户端。"));
} else if (token) show().catch((e) => say(e.message));
