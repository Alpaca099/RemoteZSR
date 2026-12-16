const client = require("../../utils/lmp-client");

Page({
  data: {
    hasHost: false,
    loading: false,
    errorMsg: "",
    engines: [],
    installingId: "",
    installLogs: [],

    // In-App OAuth Login Modal
    loginOpen: false,
    loginEngineId: "",
    loginEngineName: "",
    loginSessionId: "",
    loginPhase: "idle",
    loginUrl: "",
    loginLogs: [],
    loginCodeInput: "",
  },

  unsubEvent: null,

  onLoad() {
    this.unsubEvent = client.onSocketEvent((msg) => {
      if (!msg) return;
      if (msg.type === "install_log" && msg.event) {
        const line = msg.event.line || "";
        if (!line) return;
        const logs = this.data.installLogs.concat([line]).slice(-60);
        this.setData({ installLogs: logs });
      } else if (msg.type === "login_event" && msg.event) {
        this.handleLoginEvent(msg.event);
      }
    });
  },

  onUnload() {
    if (this.unsubEvent) this.unsubEvent();
  },

  onShow() {
    const active = client.getActiveHost();
    this.setData({ hasHost: Boolean(active) });
    if (active) {
      if (!client.isSocketConnected()) client.connectSocket();
      this.loadSnapshot(false);
    }
  },

  onPullDownRefresh() {
    this.loadSnapshot(true).finally(() => wx.stopPullDownRefresh());
  },

  onOpenConnect() {
    wx.navigateTo({ url: "/pages/connect/index" });
  },

  async loadSnapshot(refreshVersions) {
    this.setData({ loading: true, errorMsg: "" });
    try {
      const snap = await client.getHubSnapshot(Boolean(refreshVersions));
      const engines = (snap.engines || []).filter((e) => e.id !== "dsh");
      this.setData({ engines, loading: false });
    } catch (err) {
      this.setData({ loading: false, errorMsg: err.message || "加载引擎状态失败" });
    }
  },

  onRefreshVersions() {
    this.loadSnapshot(true);
  },

  async onInstallEngine(e) {
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || id;
    if (!id || this.data.installingId) return;
    this.setData({
      installingId: id,
      installLogs: [`正在通过国内镜像源安装 ${name}…`],
    });
    try {
      const res = await client.installEngine(id);
      this.setData({ installingId: "" });
      wx.showToast({
        title: res.ok ? `${name} 安装完成` : res.message || "安装失败",
        icon: res.ok ? "success" : "none",
      });
      this.loadSnapshot(true);
    } catch (err) {
      this.setData({ installingId: "" });
      wx.showToast({ title: err.message || "安装失败", icon: "none" });
    }
  },

  async onToggleBind(e) {
    const id = e.currentTarget.dataset.id;
    const enabled = e.detail.value;
    if (!id) return;
    try {
      await client.bindEngine(id, enabled);
      wx.showToast({ title: enabled ? "已启用该引擎" : "已停用该引擎", icon: "success" });
      this.loadSnapshot(false);
    } catch (err) {
      wx.showToast({ title: err.message || "切换失败", icon: "none" });
      this.loadSnapshot(false);
    }
  },

  async onStartLogin(e) {
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || id;
    if (!id) return;
    this.setData({
      loginOpen: true,
      loginEngineId: id,
      loginEngineName: name,
      loginSessionId: "",
      loginPhase: "starting",
      loginUrl: "",
      loginLogs: [`正在拉起 ${name} 官方登录会话…`],
      loginCodeInput: "",
    });
    try {
      const res = await client.startEngineLogin(id);
      if (!res.ok) {
        this.setData({
          loginPhase: "failed",
          loginLogs: this.data.loginLogs.concat([res.message || "启动登录失败"]),
        });
        return;
      }
      this.setData({
        loginSessionId: res.sessionId || "",
        loginLogs: this.data.loginLogs.concat([res.message || "等待捕获浏览器授权链接…"]),
      });
    } catch (err) {
      this.setData({
        loginPhase: "failed",
        loginLogs: this.data.loginLogs.concat([err.message || "启动登录失败"]),
      });
    }
  },

  handleLoginEvent(ev) {
    if (!this.data.loginOpen) return;
    if (this.data.loginSessionId && ev.sessionId && ev.sessionId !== this.data.loginSessionId) {
      return;
    }
    const nextLogs = ev.line
      ? this.data.loginLogs.concat([ev.line]).slice(-40)
      : this.data.loginLogs;
    const patch = {
      loginPhase: ev.phase || this.data.loginPhase,
      loginLogs: nextLogs,
    };
    if (ev.url) {
      patch.loginUrl = ev.url;
    }
    this.setData(patch);
    if (ev.phase === "completed") {
      wx.showToast({ title: "官方账号登录成功", icon: "success" });
      this.loadSnapshot(true);
    }
  },

  onCopyLoginUrl() {
    if (!this.data.loginUrl) return;
    wx.setClipboardData({
      data: this.data.loginUrl,
      success() {
        wx.showToast({ title: "已复制，请粘贴到手机浏览器打开", icon: "none" });
      },
    });
  },

  onLoginCodeInput(e) {
    this.setData({ loginCodeInput: e.detail.value || "" });
  },

  async onSubmitLoginCode() {
    const code = (this.data.loginCodeInput || "").trim();
    if (!code || !this.data.loginSessionId) return;
    try {
      await client.sendLoginInput(this.data.loginSessionId, code);
      this.setData({ loginCodeInput: "" });
      wx.showToast({ title: "已提交授权码", icon: "success" });
    } catch (err) {
      wx.showToast({ title: err.message || "提交失败", icon: "none" });
    }
  },

  async onCloseLoginModal() {
    if (
      this.data.loginSessionId &&
      (this.data.loginPhase === "starting" || this.data.loginPhase === "url")
    ) {
      await client.cancelEngineLogin(this.data.loginSessionId).catch(() => {});
    }
    this.setData({ loginOpen: false });
  },

  noop() {},
});
