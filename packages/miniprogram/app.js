const client = require("./utils/lmp-client");

App({
  globalData: {
    activeHost: null,
    wsConnected: false,
  },

  onLaunch() {
    const active = client.getActiveHost();
    this.globalData.activeHost = active;
    client.onSocketStatus((connected) => {
      this.globalData.wsConnected = connected;
    });
    if (active) {
      client.connectSocket();
    }
  },

  onShow() {
    const active = client.getActiveHost();
    this.globalData.activeHost = active;
    if (active && !client.isSocketConnected()) {
      client.connectSocket();
    }
  },
});
