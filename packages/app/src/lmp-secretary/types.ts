export const CN_HUB_PLUGIN_ID = "cn-engine-hub";

export type SecretarySttMode = "cloud_api" | "local_daemon";
export type SecretaryPetSize = "sm" | "md" | "lg";
export type SecretaryMemoryCategory = "preference" | "project" | "decision" | "habit" | "fact";

export interface SecretaryConfigView {
  enabled: boolean;
  name: string;
  provider: string;
  routeTarget: string;
  model: string;
  secretaryAgentId: string | null;
  sttMode: SecretarySttMode;
  sttBaseUrl: string;
  sttApiKeyMasked: string;
  hasSttApiKey: boolean;
  sttModel: string;
  ttsEnabled: boolean;
  petVisible: boolean;
  petSize: SecretaryPetSize;
}

export interface SecretaryProfile {
  userName: string;
  personaStyle: string;
  preferredCodingCli: string;
  preferredReviewCli: string;
  projectAliases: Record<string, string>;
  notes: string;
  updatedAt: number;
}

export interface SecretaryMemoryItem {
  id: string;
  category: SecretaryMemoryCategory;
  projectTag: string;
  content: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SecretaryActionCard {
  id: string;
  kind: "inspected" | "dispatched" | "stopped" | "handed_off" | "memory_saved" | "profile_updated";
  title: string;
  detail: string;
  agentId: string | null;
  workspaceId: string | null;
  provider: string | null;
  timestamp: number;
}

export interface SecretaryConversationSummary {
  agentId: string;
  workspaceId: string | null;
  workspaceName: string;
  title: string;
  provider: string;
  model: string | null;
  status: string;
  cwd: string;
  pendingPermissionsCount: number;
  updatedAt: string;
}

export interface SecretaryChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string | null;
}

export type SecretaryReadinessReasonCode =
  | "ready"
  | "engine_installing"
  | "no_engine_installed"
  | "no_credentials"
  | "selected_engine_not_ready";

export interface SecretaryReadiness {
  ready: boolean;
  reasonCode: SecretaryReadinessReasonCode;
  title: string;
  detail: string;
  suggestion: string;
  recommendedEngineId: string | null;
  installPercent: number | null;
  canOpenEngines: boolean;
  canOpenRoutes: boolean;
}

export interface SecretaryProviderOption {
  id: string;
  name: string;
  installed: boolean;
  paseoEnabled: boolean;
  supportsGatewayEnv: boolean;
  authStatus?: "logged_in" | "logged_out" | "unknown";
}

export interface SecretaryStateSnapshot {
  config: SecretaryConfigView;
  profile: SecretaryProfile;
  memories: SecretaryMemoryItem[];
  readiness: SecretaryReadiness;
  agentId: string | null;
  agentProvider: string | null;
  agentModel: string | null;
  agentStatus: string;
  availableProviders: SecretaryProviderOption[];
  overview: SecretaryConversationSummary[];
  messages: SecretaryChatMessage[];
  recentActions: SecretaryActionCard[];
  cloudSttReady: boolean;
  cloudSttLabel: string | null;
}

export interface SecretaryTranscribeResult {
  ok: boolean;
  text: string;
  latencyMs: number;
  providerLabel: string;
  error: string | null;
}
