import { app } from "electron";

import {
  createDesktopSettingsStore,
  type DesktopSettings,
  type DesktopSettingsStore,
} from "./desktop-settings.js";

let desktopSettingsStore: DesktopSettingsStore | null = null;
let settingsObserver: ((settings: DesktopSettings) => void) | null = null;

export function observeDesktopSettings(listener: (settings: DesktopSettings) => void): void {
  settingsObserver = listener;
}

export function getDesktopSettingsStore(): DesktopSettingsStore {
  if (!desktopSettingsStore) {
    const baseStore = createDesktopSettingsStore({
      userDataPath: app.getPath("userData"),
    });
    desktopSettingsStore = {
      get: () => baseStore.get(),
      migrateLegacyRendererSettings: (legacySettings) =>
        baseStore.migrateLegacyRendererSettings(legacySettings),
      patch: async (patch) => {
        const settings = await baseStore.patch(patch);
        settingsObserver?.(settings);
        return settings;
      },
    };
  }
  return desktopSettingsStore;
}
