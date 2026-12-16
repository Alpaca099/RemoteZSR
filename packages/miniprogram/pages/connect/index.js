const client = require("../../utils/lmp-client");

Page({
  data: {
    hosts: [],
    activeHostId: "",
    pairingCode: "",
    urlInput: client.DEFAULT_RELAY_URL || "",
    tokenInput: "",
    nameInput: "",
    testing: false,
    statusText: "",
    statusOk: false,
  },

  onShow() {
    this.refreshHosts();
  },

  refreshHosts() {
    const hosts = client.getHosts();
    const active = client.getActiveHost();
    this.setData({
      hosts,
      activeHostId: active ? active.id : "",
    });
  },

  onPairingInput(e) {
    const val = e.detail.value || "";
    this.setData({ pairingCode: val });
    const parsed = client.parsePairingCode(val);
    if (parsed) {
      this.setData({
        urlInput: parsed.url || this.data.urlInput,
        tokenInput: parsed.token || this.data.tokenInput,
        nameInput: parsed.name || this.data.nameInput,
      });
    }
  },

  onUrlInput(e) {
    this.setData({ urlInput: e.detail.value || "" });
  },

  onTokenInput(e) {
    this.setData({ tokenInput: e.detail.value || "" });
  },

  onNameInput(e) {
    this.setData({ nameInput: e.detail.value || "" });
  },

  onScanQr() {
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ["qrCode"],
      success: (res) => {
        const parsed = client.parsePairingCode(res.result);
        if (!parsed || !parsed.url || !parsed.token) {
          wx.showToast({ title: "不是有效的 LMP 配对二维码", icon: "none" });
          return;
        }
        this.setData({
          pairingCode: res.result,
          urlInput: parsed.url,
          tokenInput: parsed.token,
          nameInput: parsed.name,
        });
        this.testAndSave(parsed);
      },
      fail: (err) => {
        if (err && err.errMsg && err.errMsg.indexOf("cancel") !== -1) return;
        wx.showToast({ title: "无法调起扫码，可复制连接码粘贴", icon: "none" });
      },
    });
  },

  onPasteClipboard() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || "").trim();
        if (!text) {
          wx.showToast({ title: "剪贴板为空", icon: "none" });
          return;
        }
        const parsed = client.parsePairingCode(text);
        if (parsed) {
          this.setData({
            pairingCode: text,
            urlInput: parsed.url || this.data.urlInput,
            tokenInput: parsed.token || this.data.tokenInput,
            nameInput: parsed.name || this.data.nameInput,
          });
          wx.showToast({ title: "已识别 LMP 连接码", icon: "success" });
        } else {
          this.setData({ pairingCode: text });
          wx.showToast({ title: "已粘贴，请补充地址与密钥", icon: "none" });
        }
      },
    });
  },

  onSubmitManual() {
    const parsed = this.data.pairingCode ? client.parsePairingCode(this.data.pairingCode) : null;
    const url = client.normalizeBaseUrl(this.data.urlInput || (parsed && parsed.url) || "");
    const token = String(this.data.tokenInput || (parsed && parsed.token) || "").trim();
    const name = String(this.data.nameInput || (parsed && parsed.name) || "LMP 电脑").trim();
    if (!url) {
      wx.showToast({ title: "请输入服务地址", icon: "none" });
      return;
    }
    if (!token) {
      wx.showToast({ title: "请输入配对密钥", icon: "none" });
      return;
    }
    this.testAndSave({ url, token, name });
  },

  async testAndSave(candidate) {
    this.setData({ testing: true, statusText: "正在测试连接电脑端 LMP…", statusOk: false });
    const start = Date.now();
    try {
      const info = await client.ping(candidate);
      const latency = Date.now() - start;
      const saved = client.upsertHost({
        url: candidate.url,
        token: candidate.token,
        name: info.hostName || candidate.name || "LMP 电脑",
      });
      this.setData({
        testing: false,
        statusOk: true,
        statusText: `已连上 ${saved.name}（延迟 ${latency}ms）`,
      });
      this.refreshHosts();
      wx.showToast({ title: "连接成功", icon: "success" });
      setTimeout(() => {
        wx.switchTab({ url: "/pages/sessions/index" });
      }, 450);
    } catch (err) {
      this.setData({
        testing: false,
        statusOk: false,
        statusText: err.message || "连接失败",
      });
    }
  },

  onSelectHost(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    client.setActiveHost(id);
    this.refreshHosts();
    wx.showToast({ title: "已切换电脑", icon: "success" });
    setTimeout(() => {
      wx.switchTab({ url: "/pages/sessions/index" });
    }, 300);
  },

  onDeleteHost(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.showModal({
      title: "删除已保存电脑",
      content: "删除后需要重新扫码连接该电脑，确定继续？",
      confirmColor: "#EF4444",
      success: (res) => {
        if (!res.confirm) return;
        client.removeHost(id);
        this.refreshHosts();
      },
    });
  },
});
