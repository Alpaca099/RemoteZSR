import type { Device } from "./api";

export interface DesktopAccountState {
  enabled: boolean;
  signedIn: boolean;
  email: string;
  uid: string;
  bound: boolean;
  sharing: boolean;
  deviceLabel: string;
  serverId: string;
  relayEndpoint: string;
  devices: Device[];
  lastPublishedAt: number | null;
  lastError: string;
}

export interface DesktopLmpAuthBridge {
  getState: () => Promise<DesktopAccountState>;
  sendCode: (email: string) => Promise<{ ok: boolean; retryAfter?: number; error?: string }>;
  verifyAndBind: (payload: {
    email: string;
    code: string;
    label?: string;
    enableSharing?: boolean;
  }) => Promise<{
    ok: boolean;
    bound?: boolean;
    slotFull?: boolean;
    error?: string;
    state: DesktopAccountState;
  }>;
  bindCurrent: (label?: string) => Promise<{
    ok: boolean;
    bound: boolean;
    slotFull?: boolean;
    error?: string;
    state: DesktopAccountState;
  }>;
  setSharing: (enabled: boolean) => Promise<{ ok: boolean; state: DesktopAccountState }>;
  refreshDevices: () => Promise<{ ok: boolean; error?: string; state: DesktopAccountState }>;
  sendUnbindCode: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  confirmUnbind: (
    deviceId: string,
    code: string,
  ) => Promise<{ ok: boolean; error?: string; state: DesktopAccountState }>;
  logout: () => Promise<{ ok: boolean; state: DesktopAccountState }>;
  onStateChange: (fn: (state: DesktopAccountState) => void) => () => void;
  onOpenDevices: (fn: () => void) => () => void;
}

export function getDesktopLmpAuthBridge(): DesktopLmpAuthBridge | null {
  const host = (
    globalThis as {
      paseoDesktop?: { lmpAuth?: DesktopLmpAuthBridge };
    }
  ).paseoDesktop;
  return host?.lmpAuth ?? null;
}
