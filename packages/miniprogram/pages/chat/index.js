const client = require("../../utils/lmp-client");

function formatToolSummary(item) {
  if (item.title) return item.title;
  const detail = item.detail || {};
  if (detail.command) return String(detail.command);
  if (detail.filePath || detail.path) return String(detail.filePath || detail.path);
  if (detail.query) return String(detail.query);
  return item.toolName || "工具调用";
}

function formatToolDetailText(item) {
  const parts = [];
  const detail = item.detail || {};
  if (detail.command) parts.push(`命令: ${detail.command}`);
  if (detail.filePath || detail.path) parts.push(`路径: ${detail.filePath || detail.path}`);
  if (detail.output) parts.push(String(detail.output).slice(0, 1200));
  if (item.error)
    parts.push(`错误: ${typeof item.error === "string" ? item.error : JSON.stringify(item.error)}`);
  return parts.join("\n") || "（无额外输出）";
}

function formatPermissionSummary(perm) {
  if (!perm) return "需要执行操作授权";
  if (perm.title) return perm.title;
  if (perm.description) return perm.description;
  if (perm.command) return `执行命令: ${perm.command}`;
  if (perm.toolName) return `调用工具: ${perm.toolName}`;
  return "需要你的权限审批";
}

Page({
  data: {
    agentId: "",
    title: "对话",
    provider: "",
    providerLabel: "",
    routeTarget: "",
    modelLabel: "",
    status: "idle",
    isRunning: false,
    lastError: "",
    lastErrorAdvice: null,
    recovering: false,
    pendingPermissions: [],
    items: [],
    expandedMap: {},
    scrollIntoId: "",
    inputText: "",
    sending: false,
    wsConnected: false,

    // Mid-chat model switcher sheet
    modelSheetOpen: false,
    switchingModel: false,
    cliModelConfig: null,
  },

  unsubEvent: null,
  unsubStatus: null,
  debounceTimer: null,
  pollTimer: null,

  onLoad(options) {
    const agentId = decodeURIComponent(options.id || "");
    const title = decodeURIComponent(options.title || "对话");
    this.setData({ agentId, title, wsConnected: client.isSocketConnected() });
    wx.setNavigationBarTitle({ title: title.slice(0, 18) });

    this.unsubStatus = client.onSocketStatus((connected) => {
      this.setData({ wsConnected: connected });
      if (connected && this.data.agentId) {
        client.subscribeAgent(this.data.agentId);
      }
    });

    this.unsubEvent = client.onSocketEvent((msg) => {
      if (!msg || !this.data.agentId) return;
      if (
        (msg.type === "timeline_event" || msg.type === "agent_update") &&
        msg.agentId === this.data.agentId
      ) {
        this.scheduleSync();
      }
    });

    if (agentId) {
      client.subscribeAgent(agentId);
      this.refreshTimeline(true);
    }
  },

  onShow() {
    if (this.data.agentId) {
      if (!client.isSocketConnected()) client.connectSocket();
      client.subscribeAgent(this.data.agentId);
      this.refreshTimeline(false);
    }
  },

  onUnload() {
    client.unsubscribeAgent();
    if (this.unsubEvent) this.unsubEvent();
    if (this.unsubStatus) this.unsubStatus();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
  },

  scheduleSync() {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.refreshTimeline(false);
    }, 280);
  },

  updateRunningPoll(isRunning) {
    if (isRunning && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        this.refreshTimeline(false);
      }, 2500);
    } else if (!isRunning && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  },

  async refreshTimeline(scrollBottom) {
    if (!this.data.agentId) return;
    try {
      const [tlRes, agRes] = await Promise.all([
        client.getTimeline(this.data.agentId, 140),
        client.getAgent(this.data.agentId).catch(() => null),
      ]);

      const agent = (agRes && agRes.agent) || tlRes.agent || null;
      const rawItems = Array.isArray(tlRes.items) ? tlRes.items : [];
      const items = rawItems.map((it, idx) => {
        const key = it.id || `row_${idx}`;
        if (it.type === "tool_call") {
          return {
            ...it,
            key,
            summary: formatToolSummary(it),
            detailText: formatToolDetailText(it),
          };
        }
        return { ...it, key };
      });

      const prevLen = this.data.items.length;
      const isRunning = Boolean(
        agent &&
        (agent.status === "running" || agent.status === "busy" || agent.status === "working"),
      );
      const pendingPermissions =
        agent && Array.isArray(agent.pendingPermissions)
          ? agent.pendingPermissions.map((p) => ({
              ...p,
              summary: formatPermissionSummary(p),
            }))
          : [];

      const patch = {
        items,
        isRunning,
        pendingPermissions,
      };

      if (agent) {
        patch.title = agent.title || this.data.title;
        patch.provider = agent.provider || this.data.provider;
        patch.providerLabel = client.formatProviderName(agent.provider);
        patch.routeTarget = agent.routeTarget || "direct";
        patch.modelLabel = client.formatRouteLabel(agent.routeTarget, agent.model);
        patch.status = agent.status || "idle";
        patch.lastError = agent.lastError
          ? typeof agent.lastError === "string"
            ? agent.lastError
            : agent.lastError.message || JSON.stringify(agent.lastError)
          : "";
        patch.lastErrorAdvice = agent.errorAdvice || null;
        wx.setNavigationBarTitle({ title: String(patch.title).slice(0, 18) });
      }

      if ((scrollBottom || items.length > prevLen) && items.length > 0) {
        patch.scrollIntoId = `msg_${items.length - 1}`;
      }

      this.setData(patch);
      this.updateRunningPoll(isRunning);
    } catch (err) {
      if (scrollBottom) {
        wx.showToast({ title: err.message || "加载对话失败", icon: "none" });
      }
    }
  },

  onToggleExpand(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const expandedMap = { ...this.data.expandedMap };
    expandedMap[key] = !expandedMap[key];
    this.setData({ expandedMap });
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value || "" });
  },

  async onSend() {
    const text = (this.data.inputText || "").trim();
    if (!text || this.data.sending) return;

    if (text === "/login") {
      this.setData({ inputText: "" });
      wx.switchTab({ url: "/pages/engines/index" });
      wx.showToast({ title: "请在 CLI 引擎页点击官方登录", icon: "none" });
      return;
    }

    this.setData({ sending: true, inputText: "" });
    try {
      await client.sendPrompt(this.data.agentId, text);
      this.setData({ sending: false, isRunning: true });
      this.updateRunningPoll(true);
      this.refreshTimeline(true);
    } catch (err) {
      this.setData({ sending: false, inputText: text });
      wx.showToast({ title: err.message || "发送失败", icon: "none" });
    }
  },

  onQuickSlash(e) {
    const cmd = e.currentTarget.dataset.cmd;
    if (!cmd) return;
    if (cmd === "/login") {
      wx.switchTab({ url: "/pages/engines/index" });
      return;
    }
    this.setData({ inputText: cmd + " " });
  },

  async onStopAgent() {
    try {
      await client.stopAgent(this.data.agentId);
      wx.showToast({ title: "已中断当前生成", icon: "success" });
      this.refreshTimeline(false);
    } catch (err) {
      wx.showToast({ title: err.message || "中断失败", icon: "none" });
    }
  },

  async onRespondPermission(e) {
    const reqId = e.currentTarget.dataset.id;
    const behavior = e.currentTarget.dataset.behavior || "allow";
    if (!reqId) return;
    try {
      await client.respondPermission(this.data.agentId, reqId, behavior);
      wx.showToast({
        title: behavior === "allow" ? "已允许执行" : "已拒绝操作",
        icon: "success",
      });
      this.refreshTimeline(false);
    } catch (err) {
      wx.showToast({ title: err.message || "审批提交失败", icon: "none" });
    }
  },

  async onOpenModelSheet() {
    this.setData({ modelSheetOpen: true });
    try {
      const res = await client.getComposerOptions();
      const clis = Array.isArray(res.clis) ? res.clis : [];
      const current = clis.find((c) => c.id === this.data.provider) || null;
      this.setData({ cliModelConfig: current });
    } catch (err) {
      wx.showToast({ title: err.message || "加载模型列表失败", icon: "none" });
    }
  },

  onCloseModelSheet() {
    this.setData({ modelSheetOpen: false });
  },

  noop() {},

  async onErrorAction(e) {
    const actionId = e.currentTarget.dataset.action;
    const routeTarget = e.currentTarget.dataset.route || "";
    if (!actionId) return;

    if (actionId === "open_login") {
      wx.switchTab({ url: "/pages/engines/index" });
      return;
    }
    if (actionId === "open_routes") {
      wx.switchTab({ url: "/pages/routes/index" });
      return;
    }
    if (actionId === "open_model_picker") {
      this.onOpenModelSheet();
      return;
    }
    if (actionId === "switch_route_retry") {
      if (this.data.recovering) return;
      this.setData({ recovering: true });
      try {
        const res = await client.recoverAgent(this.data.agentId, routeTarget, true);
        this.setData({ recovering: false });
        wx.showToast({
          title: res.ok ? "已切换线路并重试" : res.message || "恢复失败",
          icon: res.ok ? "success" : "none",
        });
        if (res.ok) {
          this.setData({ isRunning: true });
          this.updateRunningPoll(true);
          this.refreshTimeline(true);
        }
      } catch (err) {
        this.setData({ recovering: false });
        wx.showToast({ title: err.message || "自动恢复失败", icon: "none" });
      }
    }
  },

  async onSwitchModel(e) {
    const routeTarget = e.currentTarget.dataset.route || "direct";
    const modelId = e.currentTarget.dataset.model || "";
    this.setData({ switchingModel: true });
    try {
      const res = await client.switchAgentModel(this.data.agentId, {
        routeTarget,
        modelId: routeTarget === "direct" ? modelId : undefined,
      });
      this.setData({ switchingModel: false, modelSheetOpen: false });
      wx.showModal({
        title: res.action === "codex_boundary" ? "切换提示" : "模型已切换",
        content: res.message || "模型目标已更新",
        showCancel: false,
      });
      this.refreshTimeline(false);
    } catch (err) {
      this.setData({ switchingModel: false });
      wx.showToast({ title: err.message || "切换模型失败", icon: "none" });
    }
  },
});
