/**
 * Let Me Play (LMP) WeChat Mini Program Client
 *
 * Speaks standard HTTPS/HTTP JSON REST + RFC-6455 WebSocket to Desktop MobileBridgeServer
 * (`plugins/cn-engine-hub/server/mobile-bridge.ts`).
 *
 * ============================================================================
 * [COWORKER-RELAY-HANDOFF] PRODUCTION CHINA RELAY CONFIGURATION
 * ----------------------------------------------------------------------------
 * When your ICP-filed China relay domain is ready:
 * 1. Register `https://relay.your-domain.com` and `wss://relay.your-domain.com`
 *    in WeChat Mini Program Console -> 服务器域名.
 * 2. Optionally set `DEFAULT_RELAY_URL` below (e.g. "https://relay.your-domain.com")
 *    so manual connection pre-fills your relay domain.
 * 3. QR codes scanned from Desktop automatically contain the exact public URL
 *    when Desktop's `mobilePublicUrl` or `OutboundWssRelayAdapter` is active —
 *    no Mini Program protocol changes are needed!
 * See `docs/SERVER_RELAY_HANDOFF.md` for full details.
 * ============================================================================
 */

// [COWORKER-PAIR-CODE-HANDOFF] Set your production 6-digit pair-code backend HTTPS base URL here
// (e.g. "https://api.your-domain.cn"). Leave empty for local DevTools testing against 127.0.0.1:18766.
const DEFAULT_PAIR_CODE_SERVICE_URL = "";
const LOCAL_DEV_PAIR_CODE_URL = "http://127.0.0.1:18766";
const STORAGE_PAIR_SERVICE_KEY = "lmp_pair_service_url_v1";

const DEFAULT_RELAY_URL = "";
const STORAGE_HOSTS_KEY = "lmp_hosts_v1";
const STORAGE_ACTIVE_ID_KEY = "lmp_active_host_id_v1";

let socketTask = null;
let socketConnected = false;
let heartbeatTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let subscribedAgentId = null;
let manualClose = false;

const eventListeners = new Set();
const statusListeners = new Set();

function normalizeBaseUrl(raw) {
  let clean = String(raw || "").trim();
  if (!clean) return "";
  if (!/^https?:\/\//i.test(clean)) {
    clean = "http://" + clean;
  }
  return clean.replace(/\/+$/, "");
}

function buildWsUrl(baseUrl, token) {
  const wsBase = baseUrl.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  return `${wsBase}/ws?token=${encodeURIComponent(token || "")}`;
}

function parseQueryString(query) {
  const out = {};
  if (!query) return out;
  const parts = query.split("&");
  for (let i = 0; i < parts.length; i += 1) {
    const pair = parts[i];
    if (!pair) continue;
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) {
      out[decodeURIComponent(pair)] = "";
    } else {
      const k = decodeURIComponent(pair.slice(0, eqIdx));
      const v = decodeURIComponent(pair.slice(eqIdx + 1));
      out[k] = v;
    }
  }
  return out;
}

/**
 * Parses a pairing payload scanned from Desktop LMP QR code or pasted from clipboard:
 * - `lmp://connect?url=http%3A%2F%2F192.168.1.8%3A18766&token=lmp_xxx&name=MyPC`
 * - JSON: `{ "url": "...", "token": "...", "name": "..." }`
 * - Raw URL: `http://192.168.1.8:18766`
 */
function parsePairingCode(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;

  if (text.startsWith("lmp://")) {
    const qIdx = text.indexOf("?");
    const params = qIdx >= 0 ? parseQueryString(text.slice(qIdx + 1)) : {};
    const url = normalizeBaseUrl(params.url || "");
    const token = String(params.token || "").trim();
    const name = String(params.name || "LMP 电脑").trim();
    if (!url || !token) return null;
    return { url, token, name };
  }

  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      const url = normalizeBaseUrl(parsed.url || parsed.primaryUrl || "");
      const token = String(parsed.token || parsed.tokenFull || "").trim();
      const name = String(parsed.name || parsed.hostName || "LMP 电脑").trim();
      if (url && token) return { url, token, name };
    } catch {
      return null;
    }
  }

  if (/^https?:\/\//i.test(text)) {
    return { url: normalizeBaseUrl(text), token: "", name: "LMP 电脑" };
  }

  return null;
}

function normalizeSixDigitCode(raw) {
  const digits = String(raw || "").replace(/[\s-]+/g, "");
  return /^\d{6}$/.test(digits) ? digits : "";
}

function getPairCodeServiceUrl() {
  try {
    const saved = normalizeBaseUrl(wx.getStorageSync(STORAGE_PAIR_SERVICE_KEY) || "");
    if (saved) return saved;
  } catch {
    // Ignore storage read error
  }
  return normalizeBaseUrl(DEFAULT_PAIR_CODE_SERVICE_URL) || LOCAL_DEV_PAIR_CODE_URL;
}

function setPairCodeServiceUrl(url) {
  const normalized = normalizeBaseUrl(url);
  try {
    if (normalized) {
      wx.setStorageSync(STORAGE_PAIR_SERVICE_KEY, normalized);
    } else {
      wx.removeStorageSync(STORAGE_PAIR_SERVICE_KEY);
    }
  } catch {
    // Ignore storage error
  }
  return normalized || normalizeBaseUrl(DEFAULT_PAIR_CODE_SERVICE_URL) || LOCAL_DEV_PAIR_CODE_URL;
}

function redeemPairCode(rawCode, customServiceUrl) {
  const code = normalizeSixDigitCode(rawCode);
  if (!code) {
    return Promise.reject(new Error("请输入有效的 6 位数字配对码"));
  }
  const baseUrl = normalizeBaseUrl(customServiceUrl) || getPairCodeServiceUrl();
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${baseUrl}/v1/pair-codes/${encodeURIComponent(code)}?client=miniprogram`,
      method: "GET",
      timeout: 10000,
      header: { accept: "application/json" },
      success: (res) => {
        const body = res.data && typeof res.data === "object" ? res.data : {};
        if (res.statusCode >= 200 && res.statusCode < 300 && body.ok !== false) {
          const mp =
            body.miniProgram && typeof body.miniProgram === "object" ? body.miniProgram : {};
          const url = normalizeBaseUrl(mp.url || "");
          const token = String(mp.token || "").trim();
          if (!url || !token) {
            reject(new Error("配对码返回缺少小程序连接凭证，请检查桌面端状态"));
            return;
          }
          resolve({
            code,
            url,
            token,
            name: String(body.hostName || "LMP 电脑").trim() || "LMP 电脑",
          });
          return;
        }
        if (res.statusCode === 410 || body.error === "CODE_CONSUMED") {
          reject(new Error(body.message || "该配对码已被使用，请在电脑端点击「换一个新码」"));
          return;
        }
        if (res.statusCode === 404 || body.error === "CODE_NOT_FOUND") {
          reject(new Error(body.message || "配对码不存在或已过期，请核对电脑端最新 6 位码"));
          return;
        }
        if (res.statusCode === 429 || body.error === "RATE_LIMITED") {
          reject(new Error(body.message || "尝试过于频繁，请 1 分钟后再试"));
          return;
        }
        reject(new Error(body.message || body.error || `配对服务器返回异常 (${res.statusCode})`));
      },
      fail: (err) => {
        reject(
          new Error(
            `无法连接配对服务器（${baseUrl}）：${(err && err.errMsg) || "请检查网络或配对服务器地址"}`,
          ),
        );
      },
    });
  });
}

function getHosts() {
  try {
    const list = wx.getStorageSync(STORAGE_HOSTS_KEY);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveHosts(list) {
  wx.setStorageSync(STORAGE_HOSTS_KEY, list);
}

function getActiveHost() {
  const hosts = getHosts();
  if (hosts.length === 0) return null;
  const activeId = wx.getStorageSync(STORAGE_ACTIVE_ID_KEY);
  return hosts.find((h) => h.id === activeId) || hosts[0];
}

function setActiveHost(hostId) {
  wx.setStorageSync(STORAGE_ACTIVE_ID_KEY, hostId);
  disconnectSocket();
  connectSocket();
}

function upsertHost(entry) {
  const url = normalizeBaseUrl(entry.url);
  const token = String(entry.token || "").trim();
  const name = String(entry.name || "LMP 电脑").trim() || "LMP 电脑";
  const hosts = getHosts();
  const existingIdx = hosts.findIndex((h) => h.url === url);
  const id =
    entry.id ||
    (existingIdx >= 0
      ? hosts[existingIdx].id
      : `host_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const nextItem = {
    id,
    name,
    url,
    token,
    updatedAt: Date.now(),
  };
  if (existingIdx >= 0) {
    hosts[existingIdx] = nextItem;
  } else {
    hosts.unshift(nextItem);
  }
  saveHosts(hosts);
  wx.setStorageSync(STORAGE_ACTIVE_ID_KEY, id);
  disconnectSocket();
  connectSocket();
  return nextItem;
}

function removeHost(hostId) {
  const hosts = getHosts().filter((h) => h.id !== hostId);
  saveHosts(hosts);
  const activeId = wx.getStorageSync(STORAGE_ACTIVE_ID_KEY);
  if (activeId === hostId) {
    wx.setStorageSync(STORAGE_ACTIVE_ID_KEY, hosts[0] ? hosts[0].id : "");
    disconnectSocket();
    if (hosts[0]) connectSocket();
  }
  return hosts;
}

function notifyStatus(connected) {
  socketConnected = connected;
  statusListeners.forEach((fn) => {
    try {
      fn(connected);
    } catch {
      // Ignore listener error
    }
  });
}

function notifyEvent(msg) {
  eventListeners.forEach((fn) => {
    try {
      fn(msg);
    } catch {
      // Ignore listener error
    }
  });
}

function onSocketEvent(fn) {
  eventListeners.add(fn);
  return () => eventListeners.delete(fn);
}

function onSocketStatus(fn) {
  statusListeners.add(fn);
  try {
    fn(socketConnected);
  } catch {
    // Ignore
  }
  return () => statusListeners.delete(fn);
}

function isSocketConnected() {
  return socketConnected;
}

function clearTimers() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function sendSocketJson(payload) {
  if (!socketTask || !socketConnected) return false;
  try {
    socketTask.send({ data: JSON.stringify(payload) });
    return true;
  } catch {
    return false;
  }
}

function subscribeAgent(agentId) {
  subscribedAgentId = agentId || null;
  if (subscribedAgentId) {
    sendSocketJson({ type: "subscribe_agent", agentId: subscribedAgentId });
  }
}

function unsubscribeAgent() {
  subscribedAgentId = null;
  sendSocketJson({ type: "unsubscribe_agent" });
}

function disconnectSocket() {
  manualClose = true;
  clearTimers();
  if (socketTask) {
    const task = socketTask;
    socketTask = null;
    try {
      task.close({ code: 1000, reason: "client switch" });
    } catch {
      // Ignore
    }
  }
  notifyStatus(false);
}

function scheduleReconnect() {
  if (manualClose || reconnectTimer) return;
  const host = getActiveHost();
  if (!host) return;
  const delay = Math.min(15000, 1500 * Math.pow(1.6, reconnectAttempt));
  reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectSocket();
  }, delay);
}

function connectSocket() {
  const host = getActiveHost();
  if (!host || !host.url || !host.token) {
    notifyStatus(false);
    return;
  }
  if (socketTask && socketConnected) return;

  manualClose = false;
  clearTimers();

  const wsUrl = buildWsUrl(host.url, host.token);
  const task = wx.connectSocket({
    url: wsUrl,
    timeout: 8000,
  });
  socketTask = task;

  task.onOpen(() => {
    if (socketTask !== task) return;
    reconnectAttempt = 0;
    notifyStatus(true);
    if (subscribedAgentId) {
      sendSocketJson({ type: "subscribe_agent", agentId: subscribedAgentId });
    }
    heartbeatTimer = setInterval(() => {
      sendSocketJson({ type: "ping" });
    }, 20000);
  });

  task.onMessage((res) => {
    if (socketTask !== task) return;
    try {
      const msg = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      if (msg && typeof msg === "object") {
        notifyEvent(msg);
      }
    } catch {
      // Ignore malformed frame
    }
  });

  task.onClose(() => {
    if (socketTask !== task) return;
    socketTask = null;
    clearTimers();
    notifyStatus(false);
    scheduleReconnect();
  });

  task.onError(() => {
    if (socketTask !== task) return;
    socketTask = null;
    clearTimers();
    notifyStatus(false);
    scheduleReconnect();
  });
}

function request(path, options) {
  const opts = options || {};
  const host = opts.hostOverride || getActiveHost();
  if (!host || !host.url) {
    return Promise.reject(new Error("尚未配对电脑，请先扫码连接电脑端 LMP"));
  }
  const url = `${normalizeBaseUrl(host.url)}${path}`;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: opts.method || "GET",
      data: opts.data,
      timeout: opts.timeout || 25000,
      header: {
        "content-type": "application/json",
        authorization: `Bearer ${host.token || ""}`,
      },
      success(res) {
        const status = res.statusCode;
        const body = res.data && typeof res.data === "object" ? res.data : {};
        if (status >= 200 && status < 300) {
          resolve(body);
          return;
        }
        if (status === 401) {
          reject(new Error("配对密钥已失效，请在电脑端「手机连接」重新扫码配对"));
          return;
        }
        if (status === 503) {
          reject(new Error(body.error || "电脑端 LMP 桌面程序尚未就绪，请先打开 LMP"));
          return;
        }
        reject(new Error(body.error || body.message || `请求失败 (${status})`));
      },
      fail(err) {
        const rawMsg = (err && err.errMsg) || "";
        if (rawMsg.indexOf("url not in domain list") !== -1) {
          reject(
            new Error(
              "微信校验了合法域名：开发测试请在微信开发者工具勾选「不校验合法域名」，正式上线请配置备案 HTTPS 域名",
            ),
          );
          return;
        }
        reject(
          new Error(
            "无法连接电脑：请确认手机与电脑在同一 Wi-Fi，且 Windows 防火墙已放行 18766 端口",
          ),
        );
      },
    });
  });
}

function formatProviderName(provider) {
  const map = {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    "qwen-code": "Qwen Code",
    gemini: "Gemini CLI",
    dsh: "DeepShell",
  };
  return map[provider] || provider || "CLI";
}

function formatRouteLabel(routeTarget, model) {
  if (routeTarget && routeTarget.indexOf("route:") === 0) {
    const idx = routeTarget.indexOf("::");
    if (idx !== -1) {
      return routeTarget.slice(idx + 2);
    }
  }
  if (routeTarget === "auto") return "自动主线路";
  return model || "官方订阅";
}

module.exports = {
  DEFAULT_PAIR_CODE_SERVICE_URL,
  DEFAULT_RELAY_URL,
  normalizeBaseUrl,
  normalizeSixDigitCode,
  getPairCodeServiceUrl,
  setPairCodeServiceUrl,
  redeemPairCode,
  parsePairingCode,
  getHosts,
  getActiveHost,
  setActiveHost,
  upsertHost,
  removeHost,
  connectSocket,
  disconnectSocket,
  isSocketConnected,
  onSocketEvent,
  onSocketStatus,
  subscribeAgent,
  unsubscribeAgent,
  request,
  formatProviderName,
  formatRouteLabel,

  // Typed API methods
  ping(hostOverride) {
    return request("/api/ping", { hostOverride, timeout: 8000 });
  },
  listWorkspaces() {
    return request("/api/workspaces");
  },
  listAgents(workspaceId) {
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    return request(`/api/agents${qs}`);
  },
  createAgent(payload) {
    return request("/api/agents", { method: "POST", data: payload, timeout: 30000 });
  },
  getAgent(agentId) {
    return request(`/api/agents/${encodeURIComponent(agentId)}`);
  },
  archiveAgent(agentId) {
    return request(`/api/agents/${encodeURIComponent(agentId)}`, { method: "DELETE" });
  },
  getTimeline(agentId, limit) {
    return request(`/api/agents/${encodeURIComponent(agentId)}/timeline?limit=${limit || 120}`);
  },
  sendPrompt(agentId, text) {
    return request(`/api/agents/${encodeURIComponent(agentId)}/prompt`, {
      method: "POST",
      data: { text },
    });
  },
  stopAgent(agentId) {
    return request(`/api/agents/${encodeURIComponent(agentId)}/stop`, { method: "POST", data: {} });
  },
  switchAgentModel(agentId, payload) {
    return request(`/api/agents/${encodeURIComponent(agentId)}/model`, {
      method: "POST",
      data: payload,
    });
  },
  recoverAgent(agentId, routeTarget, resendLastPrompt) {
    return request(`/api/agents/${encodeURIComponent(agentId)}/recover`, {
      method: "POST",
      data: {
        routeTarget: routeTarget || undefined,
        resendLastPrompt: resendLastPrompt !== false,
      },
      timeout: 35000,
    });
  },
  respondPermission(agentId, requestId, behavior) {
    return request(
      `/api/agents/${encodeURIComponent(agentId)}/permissions/${encodeURIComponent(requestId)}`,
      { method: "POST", data: { behavior } },
    );
  },
  getHubSnapshot(refresh) {
    return request(`/api/hub/snapshot${refresh ? "?refresh=1" : ""}`);
  },
  getComposerOptions() {
    return request("/api/hub/composer-options");
  },
  getPresets() {
    return request("/api/hub/presets");
  },
  installEngine(engineId, registry) {
    return request(`/api/hub/engines/${encodeURIComponent(engineId)}/install`, {
      method: "POST",
      data: registry ? { registry } : {},
      timeout: 180000,
    });
  },
  bindEngine(engineId, enabled) {
    return request(`/api/hub/engines/${encodeURIComponent(engineId)}/bind`, {
      method: "POST",
      data: { enabled },
    });
  },
  startEngineLogin(engineId) {
    return request(`/api/hub/engines/${encodeURIComponent(engineId)}/login`, {
      method: "POST",
      data: {},
    });
  },
  sendLoginInput(sessionId, text) {
    return request("/api/hub/login-input", { method: "POST", data: { sessionId, text } });
  },
  cancelEngineLogin(sessionId) {
    return request("/api/hub/login-cancel", { method: "POST", data: { sessionId } });
  },
  upsertRoute(payload) {
    return request("/api/hub/routes", { method: "POST", data: payload });
  },
  activateRoute(routeId) {
    return request(`/api/hub/routes/${encodeURIComponent(routeId)}/activate`, {
      method: "POST",
      data: {},
    });
  },
  testRoute(routeId) {
    return request(`/api/hub/routes/${encodeURIComponent(routeId)}/test`, {
      method: "POST",
      data: {},
      timeout: 20000,
    });
  },
  deleteRoute(routeId) {
    return request(`/api/hub/routes/${encodeURIComponent(routeId)}`, { method: "DELETE" });
  },
  syncConfigs(targets) {
    return request("/api/hub/sync", { method: "POST", data: targets ? { targets } : {} });
  },
};
