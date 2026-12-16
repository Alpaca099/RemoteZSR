const client = require("../../utils/lmp-client");

Page({
  data: {
    activeHost: null,
    wsConnected: false,
    loading: false,
    errorMsg: "",
    workspaces: [],
    selectedWorkspaceId: "",
    agents: [],

    // Two-step New Chat Drawer
    drawerOpen: false,
    loadingOptions: false,
    creating: false,
    clis: [],
    selectedCliId: "",
    selectedCli: null,
    selectedModelKey: "",
    selectedRouteTarget: "direct",
    selectedModelId: "",
    newChatWorkspaceId: "",
    newChatPrompt: "",
  },

  unsubStatus: null,
  unsubEvents: null,

  onLoad() {
    this.unsubStatus = client.onSocketStatus((connected) => {
      this.setData({ wsConnected: connected });
    });
    this.unsubEvents = client.onSocketEvent((msg) => {
      if (msg && msg.type === "agent_update") {
        this.loadData(true);
      }
    });
  },

  onUnload() {
    if (this.unsubStatus) this.unsubStatus();
    if (this.unsubEvents) this.unsubEvents();
  },

  onShow() {
    const active = client.getActiveHost();
    this.setData({
      activeHost: active,
      wsConnected: client.isSocketConnected(),
    });
    if (active) {
      if (!client.isSocketConnected()) client.connectSocket();
      this.loadData(false);
    }
  },

  onPullDownRefresh() {
    this.loadData(false).finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  async loadData(silent) {
    const active = client.getActiveHost();
    if (!active) {
      this.setData({ activeHost: null, agents: [], workspaces: [], errorMsg: "" });
      return;
    }
    if (!silent) this.setData({ loading: true, errorMsg: "" });
    try {
      const [wsRes, agentsRes] = await Promise.all([
        client.listWorkspaces(),
        client.listAgents(this.data.selectedWorkspaceId || ""),
      ]);
      const workspaces = Array.isArray(wsRes.workspaces) ? wsRes.workspaces : [];
      const rawAgents = Array.isArray(agentsRes.agents) ? agentsRes.agents : [];
      const agents = rawAgents.map((a) => ({
        ...a,
        providerLabel: client.formatProviderName(a.provider),
        routeLabel: client.formatRouteLabel(a.routeTarget, a.model),
        pendingCount: Array.isArray(a.pendingPermissions) ? a.pendingPermissions.length : 0,
        isRunning: a.status === "running" || a.status === "busy" || a.status === "working",
      }));
      this.setData({
        activeHost: active,
        workspaces,
        agents,
        loading: false,
        errorMsg: "",
      });
    } catch (err) {
      this.setData({
        loading: false,
        errorMsg: err.message || "拉取对话列表失败",
      });
    }
  },

  onOpenConnect() {
    wx.navigateTo({ url: "/pages/connect/index" });
  },

  onRetryLoad() {
    this.loadData(false);
  },

  onSelectWorkspace(e) {
    const wsId = e.currentTarget.dataset.id || "";
    this.setData({ selectedWorkspaceId: wsId });
    this.loadData(false);
  },

  onOpenChat(e) {
    const id = e.currentTarget.dataset.id;
    const title = e.currentTarget.dataset.title || "对话";
    if (!id) return;
    wx.navigateTo({
      url: `/pages/chat/index?id=${encodeURIComponent(id)}&title=${encodeURIComponent(title)}`,
    });
  },

  onArchiveAgent(e) {
    const id = e.currentTarget.dataset.id;
    const title = e.currentTarget.dataset.title || "该对话";
    if (!id) return;
    wx.showModal({
      title: "归档对话",
      content: `确定归档「${title}」吗？`,
      confirmColor: "#EF4444",
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await client.archiveAgent(id);
          wx.showToast({ title: "已归档", icon: "success" });
          this.loadData(true);
        } catch (err) {
          wx.showToast({ title: err.message || "归档失败", icon: "none" });
        }
      },
    });
  },

  async onOpenNewChat() {
    if (!this.data.activeHost) {
      this.onOpenConnect();
      return;
    }
    const defaultWs =
      this.data.selectedWorkspaceId || (this.data.workspaces[0] ? this.data.workspaces[0].id : "");
    this.setData({
      drawerOpen: true,
      loadingOptions: true,
      newChatWorkspaceId: defaultWs,
      newChatPrompt: "",
    });
    try {
      const res = await client.getComposerOptions();
      const clis = Array.isArray(res.clis) ? res.clis : [];
      const firstCli = clis[0] || null;
      this.applySelectedCli(clis, firstCli ? firstCli.id : "");
      this.setData({ loadingOptions: false });
    } catch (err) {
      this.setData({ loadingOptions: false });
      wx.showToast({ title: err.message || "加载 CLI 与模型失败", icon: "none" });
    }
  },

  onCloseDrawer() {
    this.setData({ drawerOpen: false });
  },

  noop() {},

  applySelectedCli(clis, cliId) {
    const cli = clis.find((c) => c.id === cliId) || clis[0] || null;
    let firstModel = null;
    if (cli) {
      firstModel =
        (cli.officialModels && cli.officialModels[0]) ||
        (cli.vendorModels && cli.vendorModels[0]) ||
        (cli.relayModels && cli.relayModels[0]) ||
        null;
    }
    this.setData({
      clis,
      selectedCliId: cli ? cli.id : "",
      selectedCli: cli,
      selectedModelKey: firstModel ? `${firstModel.routeTarget}::${firstModel.id}` : "direct::",
      selectedRouteTarget: firstModel ? firstModel.routeTarget : "direct",
      selectedModelId: firstModel ? firstModel.id : "",
    });
  },

  onPickDrawerWorkspace(e) {
    this.setData({ newChatWorkspaceId: e.currentTarget.dataset.id || "" });
  },

  onPickCli(e) {
    const cliId = e.currentTarget.dataset.id;
    if (!cliId) return;
    this.applySelectedCli(this.data.clis, cliId);
  },

  onPickModel(e) {
    const routeTarget = e.currentTarget.dataset.route || "direct";
    const modelId = e.currentTarget.dataset.model || "";
    this.setData({
      selectedModelKey: `${routeTarget}::${modelId}`,
      selectedRouteTarget: routeTarget,
      selectedModelId: modelId,
    });
  },

  onPromptInput(e) {
    this.setData({ newChatPrompt: e.detail.value || "" });
  },

  async onCreateChat() {
    if (!this.data.selectedCliId) {
      wx.showToast({ title: "请先在「CLI 引擎」安装至少一个 CLI", icon: "none" });
      return;
    }
    this.setData({ creating: true });
    try {
      const res = await client.createAgent({
        workspaceId: this.data.newChatWorkspaceId || undefined,
        provider: this.data.selectedCliId,
        routeTarget: this.data.selectedRouteTarget || "direct",
        modelId: this.data.selectedModelId || undefined,
        prompt: this.data.newChatPrompt.trim() || undefined,
      });
      this.setData({ creating: false, drawerOpen: false });
      const agent = res.agent;
      if (agent && agent.id) {
        wx.navigateTo({
          url: `/pages/chat/index?id=${encodeURIComponent(agent.id)}&title=${encodeURIComponent(agent.title || "新对话")}`,
        });
      } else {
        this.loadData(false);
      }
    } catch (err) {
      this.setData({ creating: false });
      wx.showToast({ title: err.message || "创建对话失败", icon: "none" });
    }
  },
});
