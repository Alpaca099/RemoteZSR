const client = require("../../utils/lmp-client");

Page({
  data: {
    hasHost: false,
    loading: false,
    errorMsg: "",
    gateway: null,
    routes: [],
    activeOpenaiRouteId: "",
    activeAnthropicRouteId: "",
    recentLogs: [],
    presets: [],
    testingId: "",
    syncing: false,

    // Add/Edit Route Drawer
    formOpen: false,
    saving: false,
    formId: "",
    formName: "",
    formProtocol: "openai",
    formCategory: "vendor",
    formBaseUrl: "",
    formModelsText: "",
    formApiKey: "",
    formSetActive: true,
  },

  onShow() {
    const active = client.getActiveHost();
    this.setData({ hasHost: Boolean(active) });
    if (active) {
      this.loadAll();
    }
  },

  onPullDownRefresh() {
    this.loadAll().finally(() => wx.stopPullDownRefresh());
  },

  onOpenConnect() {
    wx.navigateTo({ url: "/pages/connect/index" });
  },

  async loadAll() {
    this.setData({ loading: true, errorMsg: "" });
    try {
      const [snap, presetRes] = await Promise.all([
        client.getHubSnapshot(false),
        this.data.presets.length > 0
          ? Promise.resolve({ presets: this.data.presets })
          : client.getPresets().catch(() => ({ presets: [] })),
      ]);
      const routes = (snap.routes || []).map((r) => ({
        ...r,
        modelsText:
          Array.isArray(r.models) && r.models.length > 0 ? r.models.join(" / ") : r.model || "",
      }));
      this.setData({
        gateway: snap.gateway || null,
        routes,
        activeOpenaiRouteId: snap.activeOpenaiRouteId || "",
        activeAnthropicRouteId: snap.activeAnthropicRouteId || "",
        recentLogs: (snap.recentLogs || []).slice(0, 15),
        presets: presetRes.presets || [],
        loading: false,
      });
    } catch (err) {
      this.setData({ loading: false, errorMsg: err.message || "加载 API 路由失败" });
    }
  },

  onOpenAddForm() {
    this.setData({
      formOpen: true,
      formId: "",
      formName: "",
      formProtocol: "openai",
      formCategory: "vendor",
      formBaseUrl: "",
      formModelsText: "",
      formApiKey: "",
      formSetActive: true,
    });
  },

  onEditRoute(e) {
    const id = e.currentTarget.dataset.id;
    const route = this.data.routes.find((r) => r.id === id);
    if (!route) return;
    this.setData({
      formOpen: true,
      formId: route.id,
      formName: route.name,
      formProtocol: route.protocol || "openai",
      formCategory: route.sourceCategory || "vendor",
      formBaseUrl: route.baseUrl || "",
      formModelsText: Array.isArray(route.models) ? route.models.join(", ") : route.model || "",
      formApiKey: "",
      formSetActive: false,
    });
  },

  onCloseForm() {
    this.setData({ formOpen: false });
  },

  noop() {},

  onApplyPreset(e) {
    const presetId = e.currentTarget.dataset.id;
    const preset = this.data.presets.find((p) => p.id === presetId);
    if (!preset) return;
    this.setData({
      formName: preset.name,
      formProtocol: preset.protocol || "openai",
      formCategory: preset.sourceCategory || "vendor",
      formBaseUrl: preset.baseUrl || "",
      formModelsText: Array.isArray(preset.models)
        ? preset.models.join(", ")
        : preset.defaultModel || "",
    });
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [field]: e.detail.value || "" });
  },

  onSetProtocol(e) {
    this.setData({ formProtocol: e.currentTarget.dataset.val || "openai" });
  },

  onSetCategory(e) {
    this.setData({ formCategory: e.currentTarget.dataset.val || "vendor" });
  },

  async onSaveRoute() {
    const name = this.data.formName.trim();
    const baseUrl = this.data.formBaseUrl.trim();
    const models = this.data.formModelsText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name || !baseUrl || models.length === 0) {
      wx.showToast({ title: "请填写名称、地址和至少一个模型", icon: "none" });
      return;
    }
    this.setData({ saving: true });
    try {
      const payload = {
        id: this.data.formId || undefined,
        name,
        protocol: this.data.formProtocol,
        sourceCategory: this.data.formCategory,
        baseUrl,
        model: models[0],
        models,
        enabled: true,
        setActive: this.data.formSetActive,
      };
      if (this.data.formApiKey.trim()) {
        payload.apiKey = this.data.formApiKey.trim();
      }
      await client.upsertRoute(payload);
      this.setData({ saving: false, formOpen: false });
      wx.showToast({ title: "API 线路已保存", icon: "success" });
      this.loadAll();
    } catch (err) {
      this.setData({ saving: false });
      wx.showToast({ title: err.message || "保存失败", icon: "none" });
    }
  },

  async onActivateRoute(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    try {
      const res = await client.activateRoute(id);
      wx.showToast({ title: res.message || "已设为主线路", icon: "success" });
      this.loadAll();
    } catch (err) {
      wx.showToast({ title: err.message || "设置失败", icon: "none" });
    }
  },

  async onTestRoute(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.testingId) return;
    this.setData({ testingId: id });
    try {
      const res = await client.testRoute(id);
      this.setData({ testingId: "" });
      wx.showModal({
        title: res.ok ? `连接正常 (${res.latencyMs}ms)` : "线路测速失败",
        content: res.message || (res.ok ? "API 响应正常" : "请检查 Base URL 或 API Key"),
        showCancel: false,
      });
      this.loadAll();
    } catch (err) {
      this.setData({ testingId: "" });
      wx.showToast({ title: err.message || "测速失败", icon: "none" });
    }
  },

  onDeleteRoute(e) {
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || "该线路";
    if (!id) return;
    wx.showModal({
      title: "删除 API 线路",
      content: `确定删除「${name}」吗？`,
      confirmColor: "#EF4444",
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await client.deleteRoute(id);
          wx.showToast({ title: "已删除", icon: "success" });
          this.loadAll();
        } catch (err) {
          wx.showToast({ title: err.message || "删除失败", icon: "none" });
        }
      },
    });
  },

  async onSyncConfigs() {
    this.setData({ syncing: true });
    try {
      const res = await client.syncConfigs();
      this.setData({ syncing: false });
      wx.showModal({
        title: "原生 CLI 配置同步",
        content: res.summary || "同步完成",
        showCancel: false,
      });
    } catch (err) {
      this.setData({ syncing: false });
      wx.showToast({ title: err.message || "同步失败", icon: "none" });
    }
  },
});
