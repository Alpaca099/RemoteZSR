const el = (id) => document.getElementById(id);
const plan = { free: "免费版", pro: "专业版", business: "企业版" };
const date = (t) =>
  t ? new Date(t).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
let page = 0,
  query = "",
  current,
  busy = false,
  overviewSequence = 0,
  inviteSequence = 0,
  versionSequence = 0;
function add(parent, tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}
const actionNames = {
  disable: "封禁账号",
  enable: "解封账号",
  revoke: "退出全部登录",
  unbind: "解绑设备",
  plan: "设置会员",
  issue: "生成邀请码",
  cancelInvite: "撤销邀请码",
  publishRelease: "发布版本",
  withdrawRelease: "撤回版本",
  saveAnnouncement: "保存公告",
  deleteAnnouncement: "删除公告",
};
const errors = {
  400: "输入或文件校验未通过，请检查内容。",
  403: "后台访问校验失败，请重新连接隧道并刷新。",
  409: "资料已变化或版本重复，请刷新核对后操作。",
  413: "文件大小不符合要求，须大于 1 MiB 且不超过 500 MiB。",
  503: "发布信任校验未就绪，请检查服务器批准的安装包。",
  500: "服务器处理失败，请检查服务状态。",
};
const pending = new Set();
function buttonUnavailable(id) {
  if (id === "auditPrev") return !auditHistory.length;
  if (id === "auditNext") return !auditNext;
  if (id === "publish") return !el("candidate").value;
  if (id === "cancelAnnEdit") return !editingAnnouncementId;
  return false;
}
function inviteStatus(row) {
  if (row.used) return "已注册";
  if (row.revoked) return "已撤销";
  if (row.expires <= Date.now()) return "已过期";
  return row.bound ? "待登录" : "可兑换";
}
const eventHandlers = new WeakMap();
function listen(target, type, handler) {
  let handlers = eventHandlers.get(target);
  if (!handlers) {
    handlers = new Map();
    eventHandlers.set(target, handlers);
  }
  const previous = handlers.get(type);
  if (previous) target.removeEventListener(type, previous);
  handlers.set(type, handler);
  target.addEventListener(type, handler);
}
async function withButton(button, task) {
  if (button.disabled) return;
  const text = button.textContent;
  button.disabled = true;
  button.textContent = "处理中…";
  try {
    await task();
  } catch (e) {
    report(e);
  } finally {
    button.disabled = buttonUnavailable(button.id);
    button.textContent = text;
  }
}
async function api(action, data = {}) {
  const mutation = Object.hasOwn(actionNames, action),
    key = action + ":" + (data.id || "");
  if (mutation && pending.has(key)) throw Error("操作正在处理中，请勿重复提交。");
  if (mutation) pending.add(key);
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 30000);
  try {
    const r = await fetch("/ops", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-LMP-Ops": "1" },
      body: JSON.stringify({ action, ...data }),
    });
    if (!r.ok) throw Error(errors[r.status] || "后台请求失败，请检查连接。");
    return await r.json();
  } catch (e) {
    if (e.name === "AbortError")
      throw Error(
        mutation
          ? "请求超时，操作结果尚未确认，请刷新核对后再操作。"
          : "请求超时，请检查隧道连接后重试。",
        { cause: e },
      );
    if (e instanceof TypeError)
      throw Error(
        mutation ? "连接中断，操作结果尚未确认，请刷新核对。" : "连接中断，请检查 SSH 隧道。",
        { cause: e },
      );
    throw e;
  } finally {
    clearTimeout(timer);
    pending.delete(key);
  }
}
function report(e) {
  el(el("detail").open ? "error" : "notice").textContent = e.message;
}
function logs(id, rows) {
  const target = el(id);
  target.textContent = rows.length ? "" : "暂无记录";
  for (const row of rows) {
    const p = add(target, "p", "");
    add(p, "time", date(row.at) + "  " + (row.uid || "") + "  ");
    const [prefix, op, ...rest] = row.event.split(" ");
    const label = actionNames[op];
    add(
      p,
      "span",
      prefix === "ops" && label
        ? label +
            " " +
            (op === "plan"
              ? plan[rest[0]] + " → " + plan[rest[2]] + "  " + date(Number(rest[3]))
              : rest.join(" "))
        : row.event,
    );
  }
}
async function load() {
  const sequence = ++overviewSequence;
  const data = await api("overview", { page, query });
  if (sequence !== overviewSequence) return;
  el("notice").textContent = "";
  el("stats").replaceChildren();
  for (const [key, title] of Object.entries({
    total: "注册用户",
    fresh: "今日新增",
    members: "有效会员",
    ending: "7 天内到期",
    devices: "绑定设备",
    blocked: "已封禁",
    desktop: "已绑电脑",
    mobile: "已绑手机",
    recent: "近90秒活跃设备",
  }))
    add(add(el("stats"), "article", title), "strong", data.stats[key]);
  el("users").replaceChildren();
  for (const u of data.users) {
    const tr = add(el("users"), "tr", "");
    for (const value of [
      u.id.slice(0, 8),
      u.provider,
      date(u.created),
      plan[u.plan],
      u.plan === "free" ? "—" : date(u.expires),
      u.devices,
      u.disabled ? "已封禁" : "正常",
    ])
      add(tr, "td", value);
    listen(add(add(tr, "td", ""), "button", "管理"), "click", () => openUser(u.id).catch(report));
  }
  if (!data.users.length) add(add(el("users"), "tr", ""), "td", "无匹配用户").colSpan = 8;
  el("page").textContent = "第 " + (page + 1) + " 页";
  el("prev").disabled = !page;
  el("next").disabled = !data.more;
}
async function runHealth() {
  const button = el("refreshHealth"),
    status = el("healthStatus"),
    details = el("healthDetails");
  button.disabled = true;
  status.textContent = "正在检查数据库与运营数据…";
  details.replaceChildren();
  try {
    const result = await api("health");
    status.textContent = result.status === "ok" ? "自检通过" : "发现数据问题，请检查数据库";
    status.style.color = result.status === "ok" ? "#0d624d" : "#a43827";
    const rows = [
      ["SQLite 完整性", result.database.integrity.join(" / ")],
      ["外键异常", result.database.foreignKeyIssues],
      ["账号 / 有效会话", result.counts.users + " / " + result.counts.sessions],
      ["可用邀请码", result.counts.invites],
      ["已发布版本 / 草稿", result.counts.published + " / " + result.counts.drafts],
      ["近30天上报客户端（账号 × 平台）", result.counts.reporting],
      [
        "Node.js / 服务运行时间",
        result.service.node + " / " + Math.floor(result.service.uptimeSeconds / 60) + " 分钟",
      ],
    ];
    for (const [label, value] of rows) add(details, "p", label + "：" + value);
  } catch (e) {
    status.textContent = e.message;
    status.style.color = "#a43827";
  } finally {
    button.disabled = false;
  }
}
async function openUser(id) {
  const data = await api("detail", { id });
  current = data.user;
  el("error").textContent = "";
  el("info").textContent =
    id + " · " + (current.disabled ? "已封禁" : "正常") + " · 原到期时间 " + date(current.expires);
  el("plan").value = current.expires > Date.now() ? current.plan : "free";
  el("days").disabled = el("plan").value === "free";
  el("toggle").textContent = current.disabled ? "解封账号" : "封禁并退出全部登录";
  el("devices").textContent = data.devices.length ? "" : "暂无绑定设备";
  for (const d of data.devices) {
    const line = add(
      el("devices"),
      "p",
      ({ desktop: "电脑", mobile: "手机" }[d.kind] ?? "未知设备") +
        " · " +
        d.label +
        " · " +
        (d.online ? "近90秒活跃" : "近期无心跳") +
        " · " +
        (d.sessionValid ? "关联登录有效，到期 " + date(d.sessionExpires) : "关联登录已失效") +
        " · 最后心跳 " +
        date(d.seen) +
        " ",
    );
    const btn = add(line, "button", "解绑");
    btn.className = "warn";
    listen(btn, "click", () => change("unbind", "解绑 " + d.label + " 并退出关联登录", d.id));
  }
  el("sessions").replaceChildren();
  add(el("sessions"), "p", "有效登录共 " + data.sessions.total + " 个");
  for (const session of data.sessions.rows)
    add(el("sessions"), "p", (session.label || session.kind) + " · 到期 " + date(session.expires));
  el("userVersions").replaceChildren();
  if (!data.versions.length) add(el("userVersions"), "p", "暂无版本上报");
  for (const version of data.versions)
    add(
      el("userVersions"),
      "p",
      platformName(version.platform) +
        " " +
        version.version +
        " · 上次版本 " +
        (version.previous || "—") +
        " · 上报 " +
        date(version.seen),
    );
  logs("logs", data.logs);
  if (!el("detail").open) el("detail").showModal();
}
async function change(action, title, device) {
  if (busy || !confirm("用户 " + current.id + "\n确定" + title + "？")) return;
  busy = true;
  const controls = [...el("detail").querySelectorAll("button:not(#close)")];
  controls.forEach((button) => (button.disabled = true));
  const id = current.id;
  try {
    await api(action, {
      id,
      previous: { ...current, device },
      plan: el("plan").value,
      days: Number(el("days").value),
    });
    await load();
    if (el("detail").open && current.id === id) await openUser(id);
    el("notice").textContent = "已完成" + title;
  } catch (e) {
    report(e);
  } finally {
    busy = false;
    controls.forEach((button) => (button.disabled = false));
  }
}
listen(el("plan"), "change", () => (el("days").disabled = el("plan").value === "free"));
listen(el("save"), "click", () => {
  const p = el("plan").value;
  if (p !== "free" && (!el("days").value || !el("days").reportValidity())) return;
  change(
    "plan",
    "改为" +
      plan[p] +
      (p === "free" ? "并取消剩余会员期" : "，从现在起 " + el("days").value + " 天，覆盖原有效期"),
  );
});
listen(el("toggle"), "click", () =>
  change(current.disabled ? "enable" : "disable", el("toggle").textContent),
);
listen(el("revoke"), "click", () => change("revoke", "退出全部登录"));
listen(el("close"), "click", () => el("detail").close());
listen(el("search"), "click", () => {
  query = el("query").value;
  page = 0;
  load().catch(report);
});
listen(el("query"), "keydown", (e) => {
  if (e.key === "Enter") el("search").click();
});
listen(el("reset"), "click", () => {
  el("query").value = "";
  el("search").click();
});
listen(el("next"), "click", () => {
  page++;
  load().catch(report);
});
listen(el("prev"), "click", () => {
  page--;
  load().catch(report);
});
load().catch(report);
listen(el("refreshHealth"), "click", () => runHealth());

let offset = 0;
async function showInvites() {
  const sequence = ++inviteSequence;
  const rows = await api("invites", { offset, state: el("inviteState").value });
  if (sequence !== inviteSequence) return;
  el("codes").replaceChildren();
  el("older").disabled = !offset;
  el("newer").disabled = rows.length < 25;
  for (const r of rows) {
    const tr = add(el("codes"), "tr", "");
    const active = !r.used && !r.revoked && r.expires > Date.now();
    for (const value of [r.note || "—", r.tail, inviteStatus(r), date(r.expires), r.used || "—"])
      add(tr, "td", value);
    const cell = add(tr, "td", "");
    if (active) {
      const cancel = add(cell, "button", "撤销");
      listen(cancel, "click", () =>
        withButton(cancel, async () => {
          if (!confirm("撤销尾号 " + r.tail + " 的邀请码？")) return;
          try {
            await api("cancelInvite", { id: r.id });
            if (el("invitation").textContent.includes(r.tail)) {
              el("invitation").textContent = "";
              el("copyInvite").disabled = true;
            }
            await showInvites();
            el("notice").textContent = "邀请码已撤销";
          } catch (e) {
            report(e);
          }
        }),
      );
    }
  }
}
listen(el("issue"), "click", async () => {
  el("issue").disabled = true;
  try {
    const count = Number(el("inviteCount").value),
      days = Number(el("inviteDays").value),
      note = el("inviteNote").value.trim();
    if (!el("inviteCount").reportValidity() || !el("inviteDays").reportValidity()) return;
    const { codes, expiresAt } = await api("issue", { count, days, note });
    const { id } = codes[0];
    el("invitation").dataset.id = id;
    el("invitation").textContent = codes
      .map(
        ({ code }) =>
          "欢迎参加 LMP 内测！请在 https://letmeplay.cn:8446/ 用邮箱兑换邀请码 " +
          code +
          " ，并在 " +
          date(expiresAt) +
          " 前完成首次登录。",
      )
      .join("\n\n");
    el("copyInvite").disabled = false;
    el("copyInvite").textContent = "复制邀请文案";
    offset = 0;
    await showInvites();
  } catch (e) {
    report(e);
  } finally {
    el("issue").disabled = false;
  }
});
listen(el("copyInvite"), "click", () =>
  navigator.clipboard
    .writeText(el("invitation").textContent)
    .then(() => (el("copyInvite").textContent = "已复制"))
    .catch(() => report(Error("请手动复制文案"))),
);
for (const [id, step] of [
  ["older", -25],
  ["newer", 25],
  ["refreshInvite", 0],
])
  listen(el(id), "click", () => {
    offset = Math.max(0, offset + step);
    showInvites().catch(report);
  });
showInvites().catch(report);

const platformName = (p) =>
  p === "windows" ? "Windows" : p === "windows-arm64" ? "Windows ARM64" : "Android";
async function refreshVersions() {
  const sequence = ++versionSequence;
  const { rows, stats } = await api("releases");
  if (sequence !== versionSequence) return;
  const select = el("candidate"),
    previous = select.value;
  const form = {
    notes: el("notes").value,
    email: el("audience").value,
    mandatory: el("mandatory").checked,
    percent: el("percent").value,
  };
  select.replaceChildren();
  el("versions").replaceChildren();
  for (const row of rows) {
    const title = platformName(row.platform) + " " + row.version;
    add(select, "option", title).value = row.id;
    const tr = add(el("versions"), "tr", "");
    const cell = add(tr, "td", title);
    const details = add(cell, "details", "");
    add(details, "summary", "说明与校验");
    add(details, "p", row.notes);
    add(details, "small", row.sha256);
    add(tr, "td", row.published ? date(row.published) : "未发布");
    add(
      tr,
      "td",
      (row.recipient ? "指定用户 " + row.recipient : row.rollout + "%") +
        (row.mandatory ? " · 强制" : ""),
    );
    add(tr, "td", String(row.downloads));
    add(
      tr,
      "td",
      row.expected
        ? row.upgraded +
            "/" +
            row.expected +
            " · " +
            Math.round((row.upgraded * 100) / row.expected) +
            "%"
        : "—",
    );
    const ops = add(tr, "td", "");
    if (row.published) {
      const withdraw = add(ops, "button", "撤回");
      listen(withdraw, "click", () =>
        withButton(withdraw, async () => {
          if (confirm("撤回 " + title + "？"))
            try {
              await api("withdrawRelease", { id: row.id });
              await refreshVersions();
              el("notice").textContent = "版本已撤回";
            } catch (e) {
              report(e);
            }
        }),
      );
    }
  }
  listen(select, "change", () => {
    const row = rows.find((x) => x.id === select.value);
    el("notes").value = row?.notes || "";
    el("audience").value = "";
    el("mandatory").checked = false;
    el("percent").value = "100";
  });
  if (rows.some((row) => row.id === previous)) {
    select.value = previous;
    el("notes").value = form.notes;
    el("audience").value = form.email;
    el("mandatory").checked = form.mandatory;
    el("percent").value = form.percent;
  } else select.dispatchEvent(new Event("change"));
  el("publish").disabled = !rows.length;
  el("candidate").disabled = !rows.length;
  el("distribution").textContent =
    stats
      .map(
        (s) =>
          platformName(s.platform) +
          " " +
          s.version +
          " · " +
          s.total +
          " 人（版本变化 " +
          s.changed +
          " 人）",
      )
      .join(" / ") || "暂无上报";
}
listen(el("publish"), "click", () =>
  withButton(el("publish"), async () => {
    const id = el("candidate").value,
      notes = el("notes").value.trim(),
      email = el("audience").value.trim(),
      rollout = Number(el("percent").value),
      mandatory = el("mandatory").checked;
    if (!el("audience").reportValidity() || !el("percent").reportValidity()) return;
    if (!id || !notes || ((email || mandatory) && rollout !== 100))
      return report(Error("请选择版本并填写说明，定向或强制升级需将比例设为 100%。"));
    if (
      !confirm(
        "发布 " +
          el("candidate").selectedOptions[0].textContent +
          " 至 " +
          (email || rollout + "% 用户") +
          (mandatory ? "，限制低版本远程控制" : "") +
          "\n\n更新说明\n" +
          notes +
          "\n\n确认发布？",
      )
    )
      return;
    try {
      await api("publishRelease", { id, notes, email, rollout, mandatory });
      await refreshVersions();
      el("notice").textContent = "版本发布成功";
    } catch (e) {
      report(e);
    }
  }),
);
let uploadRequest = null,
  uploadCancelled = false;
listen(el("cancelUpload"), "click", () => {
  uploadCancelled = true;
  uploadRequest?.abort();
});
listen(el("upload"), "click", async () => {
  const file = el("binary").files[0],
    status = el("uploadStatus");
  const match = /^LMP-(Setup|Beta)-(\d+\.\d+\.\d+)-(x64\.exe|arm64\.exe|arm64\.apk)$/.exec(
    file?.name || "",
  );
  if (
    !match ||
    (match[1] === "Setup" && match[3] === "arm64.apk") ||
    (match[1] === "Beta" && match[3] !== "arm64.apk") ||
    file.size > 524288000
  ) {
    status.textContent = "请核对文件名和大小（最大 500 MiB）。";
    return;
  }
  el("upload").disabled = true;
  el("cancelUpload").disabled = false;
  uploadCancelled = false;
  try {
    status.textContent = "计算 SHA-256…";
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    if (uploadCancelled) throw Error("上传已取消");
    const sha = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      uploadRequest = xhr;
      xhr.timeout = 1800000;
      xhr.open("POST", "/upload");
      for (const [k, v] of Object.entries({
        "X-LMP-Ops": "1",
        "Content-Type": "application/octet-stream",
        "X-Version": match[2],
        "X-Platform":
          match[1] === "Beta" ? "android" : match[3] === "x64.exe" ? "windows" : "windows-arm64",
        "X-Sha256": sha,
      }))
        xhr.setRequestHeader(k, v);
      listen(
        xhr.upload,
        "progress",
        (e) => (status.textContent = "上传中 " + Math.floor((e.loaded / file.size) * 100) + "%"),
      );
      listen(xhr, "error", () => reject(Error("上传连接中断，请刷新版本列表确认草稿状态。")));
      listen(xhr, "timeout", () => reject(Error("上传超时，请刷新版本列表核对后重试。")));
      listen(xhr, "abort", () => reject(Error("上传已取消，请刷新版本列表确认草稿状态。")));
      listen(xhr, "load", () => {
        if (xhr.status === 200) {
          resolve();
          return;
        }
        reject(Error(errors[xhr.status] || "上传失败，请检查文件和连接。"));
      });
      xhr.send(file);
    });
    status.textContent = "校验通过，已保存草稿。";
    await refreshVersions();
  } catch (e) {
    status.textContent = e.message;
  } finally {
    el("upload").disabled = false;
    el("cancelUpload").disabled = true;
    uploadRequest = null;
  }
});
listen(el("reloadVersions"), "click", () => withButton(el("reloadVersions"), refreshVersions));
refreshVersions().catch(report);

const announcementLevels = { info: "普通", warning: "提醒", important: "重要" };
let editingAnnouncementId = "";
function localDateTime(ms) {
  if (!ms) return "";
  const d = new Date(ms + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getUTCFullYear() +
    "-" +
    pad(d.getUTCMonth() + 1) +
    "-" +
    pad(d.getUTCDate()) +
    "T" +
    pad(d.getUTCHours()) +
    ":" +
    pad(d.getUTCMinutes())
  );
}
function resetAnnouncementForm() {
  editingAnnouncementId = "";
  el("annTitle").value = "";
  el("annBody").value = "";
  el("annLevel").value = "info";
  el("annPinned").checked = false;
  el("annPublished").checked = true;
  el("annExpires").value = "";
  el("cancelAnnEdit").disabled = true;
  el("saveAnnouncement").textContent = "保存公告";
}
function editAnnouncement(row) {
  editingAnnouncementId = row.id;
  el("annTitle").value = row.title;
  el("annBody").value = row.body;
  el("annLevel").value = row.level;
  el("annPinned").checked = !!row.pinned;
  el("annPublished").checked = !!row.published;
  el("annExpires").value = localDateTime(row.expires);
  el("cancelAnnEdit").disabled = false;
  el("saveAnnouncement").textContent = "更新公告";
  el("annTitle").focus();
}
async function refreshAnnouncements() {
  const { rows } = await api("announcements");
  const body = el("announcements");
  body.replaceChildren();
  el("announcementStatus").textContent = rows.length ? "" : "暂无公告";
  for (const row of rows) {
    const tr = add(body, "tr", "");
    add(tr, "td", row.title);
    add(tr, "td", announcementLevels[row.level] || row.level);
    add(
      tr,
      "td",
      row.published ? (row.expires && row.expires <= Date.now() ? "已过期" : "已发布") : "草稿",
    );
    add(tr, "td", date(row.updated));
    add(tr, "td", row.expires ? date(row.expires) : "—");
    const ops = add(tr, "td", "");
    const edit = add(ops, "button", "编辑");
    listen(edit, "click", () => editAnnouncement(row));
    const del = add(ops, "button", "删除");
    listen(del, "click", () =>
      withButton(del, async () => {
        if (!confirm("删除公告“" + row.title + "”？")) return;
        await api("deleteAnnouncement", { id: row.id });
        if (editingAnnouncementId === row.id) resetAnnouncementForm();
        await refreshAnnouncements();
        el("notice").textContent = "公告已删除";
      }),
    );
  }
}
listen(el("saveAnnouncement"), "click", () =>
  withButton(el("saveAnnouncement"), async () => {
    const title = el("annTitle").value.trim();
    const text = el("annBody").value.trim();
    if (!title || !text) {
      el("announcementStatus").textContent = "请填写公告标题和内容";
      return;
    }
    const expiresValue = el("annExpires").value;
    const expires = expiresValue ? new Date(expiresValue + ":00+08:00").getTime() : 0;
    if (!Number.isSafeInteger(expires) || expires < 0) {
      el("announcementStatus").textContent = "过期时间格式不正确";
      return;
    }
    if (el("annPublished").checked && expires > 0 && expires <= Date.now()) {
      el("announcementStatus").textContent = "过期时间必须晚于当前时间（或留空表示永久）";
      return;
    }
    await api("saveAnnouncement", {
      ...(editingAnnouncementId ? { id: editingAnnouncementId } : {}),
      title,
      body: text,
      level: el("annLevel").value,
      pinned: el("annPinned").checked,
      published: el("annPublished").checked,
      expires,
    });
    resetAnnouncementForm();
    await refreshAnnouncements();
    el("notice").textContent = "公告已保存";
  }),
);
listen(el("cancelAnnEdit"), "click", resetAnnouncementForm);
listen(el("reloadAnnouncements"), "click", () =>
  withButton(el("reloadAnnouncements"), refreshAnnouncements),
);
resetAnnouncementForm();
refreshAnnouncements().catch(report);

// Keep navigation local to the browser and preserve the existing server access boundary.
function navigate(name) {
  const valid = ["overview", "users", "invites", "versions", "announcements", "audit", "system"];
  if (!valid.includes(name)) name = "overview";
  for (const panel of document.querySelectorAll("[data-panel]"))
    panel.hidden = panel.dataset.panel !== name;
  for (const button of document.querySelectorAll("[data-tab]"))
    button.setAttribute("aria-current", button.dataset.tab === name ? "page" : "false");
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
}
for (const button of document.querySelectorAll("[data-tab]"))
  listen(button, "click", () => navigate(button.dataset.tab));
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
navigate(location.hash.slice(1));
listen(el("refreshOverview"), "click", () => withButton(el("refreshOverview"), load));
listen(el("inviteState"), "change", () => {
  offset = 0;
  showInvites().catch(report);
});
let auditBefore = 0,
  auditNext = 0,
  auditHistory = [];
for (const [value, title] of Object.entries(actionNames))
  add(el("auditType"), "option", title).value = value;
async function loadAudit() {
  const from = el("auditFrom").value,
    to = el("auditTo").value;
  const result = await api("audit", {
    type: el("auditType").value,
    uid: el("auditUid").value.trim(),
    from: from ? Date.parse(from + "+08:00") : 0,
    to: to ? Date.parse(to + "+08:00") : 8640000000000000,
    before: auditBefore,
  });
  logs("recent", result.rows);
  auditNext = result.next;
  el("auditPrev").disabled = !auditHistory.length;
  el("auditNext").disabled = !result.more;
}
listen(el("searchAudit"), "click", () => {
  auditBefore = 0;
  auditHistory = [];
  withButton(el("searchAudit"), loadAudit);
});
listen(el("auditNext"), "click", () =>
  withButton(el("auditNext"), async () => {
    const old = auditBefore;
    auditBefore = auditNext;
    try {
      await loadAudit();
      auditHistory.push(old);
      el("auditPrev").disabled = false;
    } catch (e) {
      auditBefore = old;
      throw e;
    }
  }),
);
listen(el("auditPrev"), "click", () =>
  withButton(el("auditPrev"), async () => {
    const old = auditBefore;
    auditBefore = auditHistory.pop() || 0;
    try {
      await loadAudit();
    } catch (e) {
      auditHistory.push(auditBefore);
      auditBefore = old;
      throw e;
    }
  }),
);
async function loadBackup() {
  const d = await api("backupStatus");
  el("backupStatus").textContent =
    d.status === "not_configured"
      ? "尚未配置自动备份"
      : (d.status === "ok" ? "备份正常" : "备份失败或超过36小时未成功") +
        " · 最近成功 " +
        date(d.lastSuccessAt) +
        " · 恢复验证 " +
        (d.restoreVerified ? "通过" : "尚未通过") +
        " · 验证时间 " +
        date(d.verifiedAt) +
        " · 保留 " +
        d.retained +
        " 份 · 大小 " +
        Math.round(d.bytes / 1024) +
        " KiB";
}
listen(el("refreshBackup"), "click", () => withButton(el("refreshBackup"), loadBackup));
loadAudit().catch(report);
loadBackup().catch(report);
