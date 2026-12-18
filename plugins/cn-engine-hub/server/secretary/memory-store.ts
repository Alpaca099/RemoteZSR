import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROUTE_TARGET_AUTO, type EngineId } from "../../shared/contracts.js";
import { resolvePaseoHomeDir } from "../store.js";

export type SecretarySttMode = "cloud_api" | "local_daemon";
export type SecretaryPetSize = "sm" | "md" | "lg";
export type SecretaryMemoryCategory = "preference" | "project" | "decision" | "habit" | "fact";

export interface SecretaryConfigRecord {
  enabled: boolean;
  name: string;
  /** Bound CLI provider ID (`codex` / `claude` / `opencode` / `antigravity` / ...), empty = auto. */
  provider: EngineId | "";
  /** Composer route target (`direct` | `auto` | `route:<id>::<model>`). */
  routeTarget: string;
  /** Optional native CLI official model ID when `routeTarget === "direct"` (empty = CLI default). */
  model: string;
  secretaryAgentId: string | null;
  sttMode: SecretarySttMode;
  sttBaseUrl: string;
  sttApiKey: string;
  sttModel: string;
  ttsEnabled: boolean;
  petVisible: boolean;
  petSize: SecretaryPetSize;
}

export interface SecretaryConfigView extends Omit<SecretaryConfigRecord, "sttApiKey"> {
  sttApiKeyMasked: string;
  hasSttApiKey: boolean;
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

const DEFAULT_CONFIG: SecretaryConfigRecord = {
  enabled: true,
  name: "大肥鱼",
  provider: "",
  routeTarget: ROUTE_TARGET_AUTO,
  model: "",
  secretaryAgentId: null,
  sttMode: "cloud_api",
  sttBaseUrl: "https://api.siliconflow.cn/v1",
  sttApiKey: "",
  sttModel: "FunAudioLLM/SenseVoiceSmall",
  ttsEnabled: false,
  petVisible: true,
  petSize: "md",
};

const DEFAULT_PROFILE: SecretaryProfile = {
  userName: "老板",
  personaStyle: "高效干练、简洁直给、略带一点活泼亲切的私人 AI 研发秘书",
  preferredCodingCli: "codex",
  preferredReviewCli: "claude",
  projectAliases: {},
  notes: "",
  updatedAt: 0,
};

const MAX_MEMORIES = 200;
const MAX_ACTIONS = 30;

export function resolveSecretaryDataDir(baseDir?: string): string {
  if (baseDir?.trim()) return path.resolve(baseDir.trim());
  return path.join(resolvePaseoHomeDir(), "secretary");
}

function maskSecret(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function toSecretaryConfigView(record: SecretaryConfigRecord): SecretaryConfigView {
  const { sttApiKey, ...rest } = record;
  return {
    ...rest,
    sttApiKeyMasked: maskSecret(sttApiKey),
    hasSttApiKey: sttApiKey.trim().length > 0,
  };
}

function tokenizeForRecall(text: string): string[] {
  const clean = text.toLowerCase().trim();
  if (!clean) return [];
  const latin = clean.match(/[a-z0-9_-]{2,}/g) ?? [];
  const cjkChars = clean.match(/[\u4e00-\u9fff]/g) ?? [];
  const cjkBigrams: string[] = [];
  for (let i = 0; i < cjkChars.length - 1; i += 1) {
    cjkBigrams.push(`${cjkChars[i]}${cjkChars[i + 1]}`);
  }
  return [...new Set([...latin, ...cjkBigrams])];
}

export class SecretaryMemoryStore {
  readonly dataDir: string;
  readonly workspaceDir: string;
  private readonly configPath: string;
  private readonly profilePath: string;
  private readonly memoriesPath: string;
  private readonly actionsPath: string;

  private config: SecretaryConfigRecord;
  private profile: SecretaryProfile;
  private memories: SecretaryMemoryItem[];
  private actions: SecretaryActionCard[];

  constructor(dataDir?: string) {
    this.dataDir = resolveSecretaryDataDir(dataDir);
    this.workspaceDir = path.join(this.dataDir, "workspace");
    this.configPath = path.join(this.dataDir, "config.json");
    this.profilePath = path.join(this.dataDir, "profile.json");
    this.memoriesPath = path.join(this.dataDir, "memories.json");
    this.actionsPath = path.join(this.dataDir, "recent-actions.json");

    mkdirSync(this.workspaceDir, { recursive: true });

    const loadedConfig = readJsonFile<Partial<SecretaryConfigRecord>>(this.configPath, {});
    this.config = { ...DEFAULT_CONFIG, ...loadedConfig };

    const loadedProfile = readJsonFile<Partial<SecretaryProfile>>(this.profilePath, {});
    this.profile = {
      ...DEFAULT_PROFILE,
      ...loadedProfile,
      projectAliases:
        loadedProfile.projectAliases && typeof loadedProfile.projectAliases === "object"
          ? { ...loadedProfile.projectAliases }
          : {},
    };

    const loadedMemories = readJsonFile<SecretaryMemoryItem[]>(this.memoriesPath, []);
    this.memories = Array.isArray(loadedMemories) ? loadedMemories : [];

    const loadedActions = readJsonFile<SecretaryActionCard[]>(this.actionsPath, []);
    this.actions = Array.isArray(loadedActions) ? loadedActions.slice(-MAX_ACTIONS) : [];
  }

  getConfig(): SecretaryConfigRecord {
    return { ...this.config };
  }

  updateConfig(patch: Partial<SecretaryConfigRecord>): SecretaryConfigRecord {
    const next: SecretaryConfigRecord = {
      ...this.config,
      ...patch,
    };
    if (patch.name !== undefined) {
      next.name = patch.name.trim() || DEFAULT_CONFIG.name;
    }
    if (patch.model !== undefined) {
      next.model = patch.model.trim();
    }
    if (patch.sttBaseUrl !== undefined) {
      next.sttBaseUrl = patch.sttBaseUrl.trim() || DEFAULT_CONFIG.sttBaseUrl;
    }
    if (patch.sttModel !== undefined) {
      next.sttModel = patch.sttModel.trim() || DEFAULT_CONFIG.sttModel;
    }
    if (patch.sttApiKey !== undefined) {
      next.sttApiKey = patch.sttApiKey.trim();
    }
    this.config = next;
    writeJsonFile(this.configPath, this.config);
    return this.getConfig();
  }

  getProfile(): SecretaryProfile {
    return {
      ...this.profile,
      projectAliases: { ...this.profile.projectAliases },
    };
  }

  updateProfile(patch: Partial<Omit<SecretaryProfile, "updatedAt">>): SecretaryProfile {
    const nextAliases =
      patch.projectAliases !== undefined
        ? Object.fromEntries(
            Object.entries(patch.projectAliases)
              .map(([k, v]) => [k.trim(), v.trim()] as const)
              .filter(([k, v]) => k.length > 0 && v.length > 0),
          )
        : this.profile.projectAliases;

    this.profile = {
      ...this.profile,
      ...patch,
      userName: (patch.userName ?? this.profile.userName).trim() || DEFAULT_PROFILE.userName,
      personaStyle:
        (patch.personaStyle ?? this.profile.personaStyle).trim() || DEFAULT_PROFILE.personaStyle,
      preferredCodingCli: (patch.preferredCodingCli ?? this.profile.preferredCodingCli).trim(),
      preferredReviewCli: (patch.preferredReviewCli ?? this.profile.preferredReviewCli).trim(),
      notes: (patch.notes ?? this.profile.notes).trim(),
      projectAliases: nextAliases,
      updatedAt: Date.now(),
    };
    writeJsonFile(this.profilePath, this.profile);
    return this.getProfile();
  }

  listMemories(): SecretaryMemoryItem[] {
    return [...this.memories].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }

  upsertMemory(input: {
    id?: string;
    category?: SecretaryMemoryCategory;
    projectTag?: string;
    content: string;
    pinned?: boolean;
  }): SecretaryMemoryItem {
    const content = input.content.trim();
    const projectTag = (input.projectTag ?? "").trim();
    const category = input.category ?? "fact";
    const now = Date.now();

    const existing = input.id
      ? this.memories.find((m) => m.id === input.id)
      : this.memories.find(
          (m) =>
            m.content.toLowerCase() === content.toLowerCase() &&
            m.projectTag.toLowerCase() === projectTag.toLowerCase(),
        );

    if (existing) {
      existing.category = category;
      existing.projectTag = projectTag;
      existing.content = content;
      if (input.pinned !== undefined) existing.pinned = input.pinned;
      existing.updatedAt = now;
      writeJsonFile(this.memoriesPath, this.memories);
      return { ...existing };
    }

    const created: SecretaryMemoryItem = {
      id: `mem_${randomUUID().slice(0, 10)}`,
      category,
      projectTag,
      content,
      pinned: input.pinned === true,
      createdAt: now,
      updatedAt: now,
    };
    this.memories.unshift(created);
    if (this.memories.length > MAX_MEMORIES) {
      const pinned = this.memories.filter((m) => m.pinned);
      const regular = this.memories
        .filter((m) => !m.pinned)
        .slice(0, Math.max(0, MAX_MEMORIES - pinned.length));
      this.memories = [...pinned, ...regular];
    }
    writeJsonFile(this.memoriesPath, this.memories);
    return { ...created };
  }

  deleteMemory(id: string): boolean {
    const before = this.memories.length;
    this.memories = this.memories.filter((m) => m.id !== id);
    if (this.memories.length === before) return false;
    writeJsonFile(this.memoriesPath, this.memories);
    return true;
  }

  /**
   * Selects pinned memories plus the highest-relevance unpinned memories for a given prompt/query.
   */
  selectRelevantMemories(query: string, limit = 12): SecretaryMemoryItem[] {
    if (this.memories.length === 0) return [];
    const tokens = tokenizeForRecall(query);
    const pinned = this.memories.filter((m) => m.pinned);
    const remainingBudget = Math.max(0, limit - pinned.length);
    if (remainingBudget === 0) return pinned.slice(0, limit);

    const scored = this.memories
      .filter((m) => !m.pinned)
      .map((item) => {
        const hay = `${item.projectTag} ${item.category} ${item.content}`.toLowerCase();
        let score = 0;
        for (const token of tokens) {
          if (hay.includes(token)) score += token.length >= 3 ? 3 : 1;
        }
        return { item, score };
      })
      .sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt)
      .slice(0, remainingBudget)
      .map((entry) => entry.item);

    return [...pinned, ...scored];
  }

  recordAction(action: Omit<SecretaryActionCard, "id" | "timestamp">): SecretaryActionCard {
    const created: SecretaryActionCard = {
      ...action,
      id: `act_${randomUUID().slice(0, 10)}`,
      timestamp: Date.now(),
    };
    this.actions.push(created);
    if (this.actions.length > MAX_ACTIONS) {
      this.actions = this.actions.slice(-MAX_ACTIONS);
    }
    writeJsonFile(this.actionsPath, this.actions);
    return created;
  }

  listRecentActions(limit = 12): SecretaryActionCard[] {
    return this.actions.slice(-limit).toReversed();
  }
}
