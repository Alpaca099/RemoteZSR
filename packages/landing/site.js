const $ = (selector) => document.querySelector(selector);
$("#year").textContent = new Date().getFullYear();
const retry = $("#retry-downloads");

const starCanvas = $("#starfield");
const starContext = starCanvas?.getContext("2d", { alpha: true });
if (starCanvas && starContext) {
  const palette = [
    [79, 184, 242],
    [133, 104, 241],
    [59, 220, 163],
    [233, 87, 193],
    [247, 191, 77],
    [72, 215, 231],
  ];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let stars = [];
  let animationFrame = 0;
  let previousFrame = 0;
  let pointer = { x: 0, y: 0, targetX: 0, targetY: 0, active: false };

  function resizeStarfield() {
    const nextWidth = window.innerWidth;
    const nextHeight = window.innerHeight;
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    starCanvas.width = Math.round(width * pixelRatio);
    starCanvas.height = Math.round(height * pixelRatio);
    starCanvas.style.width = width + "px";
    starCanvas.style.height = height + "px";
    starContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    const density = width < 680 ? 0.00018 : 0.00015;
    const count = Math.max(
      width < 680 ? 58 : 96,
      Math.min(width < 680 ? 120 : 240, Math.round(width * height * density)),
    );
    stars = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      phase: Math.random() * Math.PI * 2,
      speed: 0.0003 + Math.random() * 0.0006,
      driftX: (Math.random() - 0.5) * 14,
      driftY: (Math.random() - 0.5) * 14,
      radius: 0.65 + Math.random() * 1.3,
      color: palette[Math.floor(Math.random() * palette.length)],
    }));
    requestStarfieldFrame();
  }

  function requestStarfieldFrame() {
    if (document.visibilityState === "visible" && !animationFrame) {
      animationFrame = requestAnimationFrame(renderStarfield);
    }
  }

  function getStarPositions(time, hasPointer) {
    return stars.map((star) => {
      let x = star.x + Math.sin(time * star.speed + star.phase) * star.driftX;
      let y = star.y + Math.cos(time * star.speed * 1.3 + star.phase) * star.driftY;
      if (hasPointer) {
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        const distance = Math.hypot(dx, dy);
        const reach = 235;
        if (distance < reach && distance > 0) {
          const force = (1 - distance / reach) * 30;
          x += (dx / distance) * force;
          y += (dy / distance) * force;
        }
      }
      return { star, x, y };
    });
  }

  function drawPointerGlow(context) {
    const glow = context.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 165);
    glow.addColorStop(0, "rgba(75,177,255,0.045)");
    glow.addColorStop(1, "rgba(75,177,255,0)");
    context.fillStyle = glow;
    context.fillRect(pointer.x - 165, pointer.y - 165, 330, 330);
  }

  function drawStarConnections(context, positions) {
    const reach = width < 680 ? 112 : 148;
    for (let index = 0; index < positions.length; index++) {
      const current = positions[index];
      let neighbors = 0;
      for (let next = index + 1; next < positions.length; next++) {
        const other = positions[next];
        const dx = current.x - other.x;
        const dy = current.y - other.y;
        const distance = Math.hypot(dx, dy);
        if (distance >= reach || neighbors >= 4) continue;
        const proximity = 1 - distance / reach;
        const hue = (index * 3 + next) % 2 ? current.star.color : other.star.color;
        context.beginPath();
        context.moveTo(current.x, current.y);
        context.lineTo(other.x, other.y);
        context.strokeStyle = "rgba(" + hue.join(",") + "," + (0.045 + proximity * 0.15) + ")";
        context.lineWidth = 0.7 + proximity * 0.45;
        context.stroke();
        neighbors++;
      }
    }
  }

  function drawStars(context, positions, time, hasPointer) {
    for (const current of positions) {
      const { star, x, y } = current;
      const nearPointer = hasPointer && Math.hypot(pointer.x - x, pointer.y - y) < 235;
      const shimmer = reducedMotion.matches
        ? 0.72
        : 0.46 + (Math.sin(time * 0.0012 + star.phase) + 1) * 0.16;
      context.beginPath();
      context.arc(x, y, star.radius * (nearPointer ? 1.25 : 1), 0, Math.PI * 2);
      context.fillStyle = "rgba(" + star.color.join(",") + "," + shimmer + ")";
      context.shadowBlur = hasPointer && Math.hypot(pointer.x - x, pointer.y - y) < 190 ? 12 : 5;
      context.shadowColor = "rgba(" + star.color.join(",") + ",0.58)";
      context.fill();
      context.shadowBlur = 0;
    }
  }

  function drawPointerConnections(context, positions) {
    const reach = width < 680 ? 170 : 215;
    for (const current of positions) {
      const distance = Math.hypot(current.x - pointer.x, current.y - pointer.y);
      if (distance >= reach) continue;
      const proximity = 1 - distance / reach;
      const [red, green, blue] = current.star.color;
      context.beginPath();
      context.moveTo(pointer.x, pointer.y);
      context.lineTo(current.x, current.y);
      context.strokeStyle =
        "rgba(" + red + "," + green + "," + blue + "," + (0.12 + proximity * 0.36) + ")";
      context.lineWidth = 0.65 + proximity * 0.6;
      context.stroke();
    }
  }

  function renderStarfield(now = 0) {
    animationFrame = 0;
    if (!reducedMotion.matches && now - previousFrame < 32) {
      requestStarfieldFrame();
      return;
    }
    previousFrame = now;
    if (pointer.active) {
      pointer.x += (pointer.targetX - pointer.x) * 0.22;
      pointer.y += (pointer.targetY - pointer.y) * 0.22;
    }
    starContext.clearRect(0, 0, width, height);
    const time = reducedMotion.matches ? 0 : now;
    const hasPointer = pointer.active;
    const positions = getStarPositions(time, hasPointer);
    if (hasPointer) drawPointerGlow(starContext);
    drawStarConnections(starContext, positions);
    drawStars(starContext, positions, time, hasPointer);
    if (hasPointer) drawPointerConnections(starContext, positions);
    if (!reducedMotion.matches) requestStarfieldFrame();
  }

  window.addEventListener("resize", resizeStarfield, { passive: true });
  window.addEventListener(
    "pointermove",
    (event) => {
      pointer.targetX = event.clientX;
      pointer.targetY = event.clientY;
      pointer.active = true;
      requestStarfieldFrame();
    },
    { passive: true },
  );
  window.addEventListener(
    "pointerleave",
    () => {
      pointer.active = false;
      requestStarfieldFrame();
    },
    { passive: true },
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestStarfieldFrame();
    else if (animationFrame) {
      cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }
  });
  reducedMotion.addEventListener?.("change", () => requestStarfieldFrame());
  resizeStarfield();
}

const featureTabs = [...document.querySelectorAll('[role="tab"]')];
function selectFeature(tab, moveFocus = false) {
  for (const item of featureTabs) {
    const active = item === tab;
    item.setAttribute("aria-selected", String(active));
    item.tabIndex = active ? 0 : -1;
    document.getElementById(item.getAttribute("aria-controls")).hidden = !active;
  }
  if (moveFocus) tab.focus();
}
for (const tab of featureTabs) {
  tab.addEventListener("click", () => selectFeature(tab));
  tab.addEventListener("keydown", (event) => {
    const index = featureTabs.indexOf(tab);
    let target = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") target++;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") target--;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = featureTabs.length - 1;
    else return;
    if (target === index) return;
    event.preventDefault();
    selectFeature(featureTabs[(target + featureTabs.length) % featureTabs.length], true);
  });
}

async function loadRelease(card) {
  const platform = card.dataset.download;
  const android = platform === "android";
  const base = "/updates/" + platform + "/";
  const link = card.querySelector("a");
  const label = card.querySelector(".release-version");
  const note = card.querySelector(".release-note");
  const details = card.querySelector("details");
  details.hidden = true;
  details.open = false;
  label.textContent = "正在获取发布版本…";
  note.textContent = "";
  link.removeAttribute("href");
  link.classList.add("disabled");
  link.setAttribute("aria-disabled", "true");
  try {
    const result = await fetch(base + (android ? "latest.json" : "latest.yml"), {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (result.status === 404) {
      label.textContent = "暂无发布版本";
      return false;
    }
    if (!result.ok) throw new Error();
    const { version, path, files, sha256, releaseNotes } = await result.json();
    let expected = "LMP-Beta-" + version + "-arm64.apk";
    if (platform === "windows") expected = "LMP-Setup-" + version + "-x64.exe";
    else if (platform === "windows-arm64") expected = "LMP-Setup-" + version + "-arm64.exe";
    const size = files?.[0]?.size;
    if (
      typeof version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      path !== expected ||
      !Array.isArray(files) ||
      files[0]?.url !== path ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(sha256)
    )
      throw new Error();
    label.textContent = "v" + version + " · " + (size / 1048576).toFixed(1) + " MiB";
    note.textContent = typeof releaseNotes === "string" ? releaseNotes : "";
    details.querySelector("code").textContent = sha256;
    details.hidden = false;
    link.href = base + path;
    link.download = path;
    link.classList.remove("disabled");
    link.removeAttribute("aria-disabled");
    return true;
  } catch {
    label.textContent = "发布信息获取失败，请刷新重试";
    return false;
  }
}

async function refresh() {
  if (retry.disabled) return;
  retry.disabled = true;
  const status = $("#download-status");
  status.textContent = "正在查询…";
  try {
    const results = await Promise.allSettled(
      [...document.querySelectorAll("[data-download]")].map(loadRelease),
    );
    status.textContent = results.every((r) => r.value)
      ? "已获取最新发布版本"
      : "部分或全部下载暂不可用，请稍后刷新。";
  } finally {
    retry.disabled = false;
  }
}
retry.addEventListener("click", refresh);
for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => {
    const dialog = document.getElementById(button.dataset.open);
    button.closest("dialog")?.close();
    if (dialog.id === "downloads") {
      const selected = $('[data-download="' + (button.dataset.platform || "windows") + '"]');
      $(".download-card.selected")?.classList.remove("selected");
      selected.classList.add("selected");
      $(".download-grid").prepend(selected);
      refresh();
    }
    dialog.showModal();
    dialog.scrollTop = 0;
  });
}
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    const r = dialog.getBoundingClientRect();
    if (
      e.target === dialog &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      dialog.close();
  });
}

const form = $("#activate-form");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submit = form.querySelector("button");
  if (submit.disabled) return;
  const status = $("#activate-status");
  const code = $("#invite-code").value.trim();
  if (!code) {
    status.textContent = "请输入邀请码。";
    return;
  }
  submit.disabled = true;
  status.textContent = "正在核对…";
  try {
    const res = await fetch("/v1/beta/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("#email").value.trim(), code }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!res.ok) {
      status.textContent =
        {
          400: "请检查邮箱和邀请码，确认邀请码仍有效且未使用。",
          409: "邮箱已登记，请直接在客户端登录。",
          429: "操作频繁，请稍后重试。",
        }[res.status] || "服务暂时不可用，请稍后重试。";
      return;
    }
    const { expires } = await res.json();
    if (!expires || !Number.isFinite(new Date(expires).getTime())) throw new Error();
    const deadline = new Date(expires).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
    form.reset();
    status.textContent = "激活成功！请于北京时间 " + deadline + " 前在客户端完成首次登录。";
    $("#next-download").hidden = false;
  } catch {
    status.textContent = "激活结果未确认，请先尝试登录，仍未激活时再重试。";
  } finally {
    submit.disabled = false;
  }
});

const announcementLevelLabels = { info: "公告", warning: "提醒", important: "重要" };
function formatAnnouncementDate(ms) {
  return new Date(ms).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}
async function loadAnnouncements() {
  const section = $("#announcements");
  const list = $("#announcement-list");
  if (!section || !list) return;
  try {
    const res = await fetch("/v1/announcements", {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return;
    const data = await res.json();
    const rows = Array.isArray(data?.announcements) ? data.announcements : [];
    if (!rows.length) return;
    list.replaceChildren();
    for (const item of rows) {
      const li = document.createElement("li");
      li.className = "announcement " + (item.level || "info");
      const head = document.createElement("div");
      head.className = "announcement-head";
      const title = document.createElement("strong");
      title.textContent = item.title;
      const meta = document.createElement("span");
      meta.className = "announcement-meta";
      meta.textContent =
        (announcementLevelLabels[item.level] || "公告") +
        " · " +
        formatAnnouncementDate(item.updated);
      const body = document.createElement("p");
      body.textContent = item.body;
      head.append(title, meta);
      li.append(head, body);
      list.append(li);
    }
    section.hidden = false;
  } catch {
    // Announcement failures should never block the download page.
  }
}
loadAnnouncements();
