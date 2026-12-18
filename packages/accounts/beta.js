const form = document.querySelector("form"),
  out = form.querySelector("output");
form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  out.textContent = "正在核对…";
  try {
    const r = await fetch("/v1/beta/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    if (r.ok) {
      const data = await r.json();
      form.reset();
      out.textContent =
        "绑定成功！请在 " +
        new Date(data.expires).toLocaleString("zh-CN") +
        " 前下载客户端并用该邮箱完成首次登录。";
    } else
      out.textContent =
        {
          400: "请检查邮箱和邀请码，确认邀请码未使用、未撤销且仍有效。",
          409: "邮箱已登记，请直接在客户端登录。",
          429: "操作频繁，请稍后再试。",
        }[r.status] || "服务暂时不可用，请稍后重试。";
  } catch {
    out.textContent = "连接失败，请检查网络后重试。";
  } finally {
    button.disabled = false;
  }
};

for (const [platform, manifest] of [
  ["windows", "latest.yml"],
  ["android", "latest.json"],
]) {
  const base = "/updates/" + platform + "/";
  fetch(base + manifest, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => {
      if (!info || !/^[a-f0-9]{64}$/.test(info.sha256)) return;
      const card = document.getElementById(platform);
      card.querySelector("small").textContent =
        info.version +
        " · " +
        (info.files[0].size / 1048576).toFixed(1) +
        " MiB · " +
        (platform === "windows" ? "x64" : "Android 10+ ARM64");
      card.querySelector("a").href = base + info.path;
      card.querySelector("details").lastChild.textContent = info.sha256;
      const note = document.createElement("p");
      note.textContent = info.releaseNotes;
      card.append(note);
    })
    .catch(() => {});
}
