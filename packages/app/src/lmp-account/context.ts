import { createContext, useContext } from "react";
import type { Computer, Device } from "./api";

export interface LmpAccountContextValue {
  mode: "desktop" | "remote" | "local-dev";
  enabled: boolean;
  signedIn: boolean;
  email: string;
  bound: boolean;
  pending: boolean;
  error: string;
  statusText: string;
  healthText: string;
  diagnosisText: string;
  sharing: boolean;
  deviceLabel: string;
  serverId: string;
  relayEndpoint: string;
  lastPublishedAt: number | null;
  computers: Computer[];
  selectedComputerId: string;
  isConnected: boolean;
  devices: Device[];
  removingDevice: Device | null;
  unbindPin: string;
  updateProgress: number | null;
  updateCurrentVersion?: string;
  updateAvailableVersion?: string | null;
  updateAutoCheck?: boolean;
  updateWifiOnly?: boolean;
  setUpdateAutoCheck?: (enabled: boolean) => void;
  setUpdateWifiOnly?: (enabled: boolean) => void;
  setSharing?: (enabled: boolean) => void;
  selectComputer?: (computer: Computer) => void;
  disconnectComputer?: () => void;
  diagnose?: () => void;
  checkUpdate?: () => void;
  requestNotifications?: () => void;
  setUnbindPin: (value: string) => void;
  startRemoveDevice: (device: Device) => void;
  confirmRemoveDevice: () => void;
  cancelRemoveDevice: () => void;
  bindCurrentDevice: () => void;
  refreshAll: () => void;
  logout: () => void;
}

export const LmpAccountContext = createContext<LmpAccountContextValue | null>(null);

export function useLmpAccount(): LmpAccountContextValue | null {
  return useContext(LmpAccountContext);
}
