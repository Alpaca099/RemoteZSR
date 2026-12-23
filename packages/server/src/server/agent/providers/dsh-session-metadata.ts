import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type {
  AgentTimelineItem,
  ImportableProviderSession,
  ImportedTimelineEntry,
} from "../agent-sdk-types.js";

export interface DshSessionMetadata {
  title: string | null;
  firstPromptPreview: string | null;
  lastPromptPreview: string | null;
  createdAt: number | null;
  lastActivityAt: number | null;
  blank: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nested(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) current = record(current)?.[key];
  return current;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function timestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseDshSessionMetadata(raw: unknown): DshSessionMetadata {
  const data = nested(raw, "record");
  const title = text(nested(data, "rows", "title", "val"));
  const metadata = record(nested(data, "rows", "sessionListMetadata", "val"));
  const turnsValue = nested(data, "rows", "turnOutline", "val", "turns");
  const turns = Array.isArray(turnsValue) ? turnsValue.map(record).filter(Boolean) : [];
  const firstPrompt = text(nested(turns[0], "prompt"));
  const lastPrompt = text(nested(turns[turns.length - 1], "prompt"));
  const createdAt = timestamp(nested(data, "identity", "createdAt"));
  const lastPromptAt = timestamp(metadata?.lastPromptAt);
  const blank = metadata?.blank === true || (!title && !firstPrompt && turns.length === 0);
  return {
    title: title ?? firstPrompt,
    firstPromptPreview: firstPrompt,
    lastPromptPreview: lastPrompt ?? firstPrompt,
    createdAt,
    lastActivityAt: lastPromptAt ?? createdAt,
    blank,
  };
}

/**
 * DSH's ACP session/list response omits titles, timestamps and history. Read the
 * projection cache DSH itself keeps next to its sessions for the metadata the
 * import picker needs.
 */
export async function readDshSessionMetadata(
  sessionId: string,
): Promise<DshSessionMetadata | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const home = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  const path = join(home, "storages", "session_projcache", "sessions", `${sessionId}.json`);
  try {
    return parseDshSessionMetadata(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

/** Resolve the native DSH session id from a stored Paseo persistence handle. */
export function dshSessionIdFromPersistence(
  handle:
    | {
        sessionId?: string | null;
        nativeHandle?: string | null;
        metadata?: Record<string, unknown>;
      }
    | null
    | undefined,
): string | null {
  if (!handle) return null;
  if (handle.nativeHandle?.trim()) return handle.nativeHandle.trim();
  const metadata = record(handle.metadata);
  const pluginPersistence = record(metadata?.pluginProviderPersistence);
  const pluginData = record(pluginPersistence?.data);
  if (typeof pluginData?.dshSessionId === "string" && pluginData.dshSessionId.trim()) {
    return pluginData.dshSessionId.trim();
  }
  const raw = handle.sessionId?.trim();
  if (!raw) return null;
  if (!raw.startsWith("plugin:")) return raw;
  try {
    const parsed = record(JSON.parse(raw.slice("plugin:".length)));
    const data = record(parsed?.data);
    return typeof data?.dshSessionId === "string" && data.dshSessionId.trim()
      ? data.dshSessionId
      : null;
  } catch {
    return null;
  }
}

export function isDshProvider(provider: string): boolean {
  return provider === "dsh" || provider === "dsh-pi";
}

const IMPORT_PROMPT_PREVIEW_MAX_LENGTH = 120;

function normalizeImportPromptPreview(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= IMPORT_PROMPT_PREVIEW_MAX_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, IMPORT_PROMPT_PREVIEW_MAX_LENGTH - 1)}…`;
}

function isImportUserPromptEntry(
  entry: ImportedTimelineEntry,
): entry is ImportedTimelineEntry & {
  item: Extract<AgentTimelineItem, { type: "user_message" }>;
} {
  return entry.item.type === "user_message" && entry.item.text.trim().length > 0;
}

/**
 * Fill gaps left by DSH's own session list and drop empty DSH sessions. When the
 * DSH projection cache has no turn outline (older sessions, or sessions never
 * opened in the DSH Web App), fall back to the native session log so the import
 * picker still shows a prompt preview.
 */
export async function enrichDshImportableSession(
  session: ImportableProviderSession,
): Promise<ImportableProviderSession | null> {
  const metadata = await readDshSessionMetadata(session.providerHandleId);
  if (metadata?.blank) return null;
  const title = session.title?.trim() || metadata?.title || session.title || null;
  let firstPromptPreview = session.firstPromptPreview ?? metadata?.firstPromptPreview ?? null;
  let lastPromptPreview = session.lastPromptPreview ?? metadata?.lastPromptPreview ?? null;
  let lastActivityAt = session.lastActivityAt;
  if (lastActivityAt.getTime() <= 0 && metadata?.lastActivityAt) {
    lastActivityAt = new Date(metadata.lastActivityAt);
  }
  if (!firstPromptPreview || !lastPromptPreview) {
    const timeline = await readDshSessionTimeline(session.providerHandleId);
    const prompts = timeline
      .filter(isImportUserPromptEntry)
      .map((entry) => normalizeImportPromptPreview(entry.item.text));
    if (prompts.length > 0) {
      if (!firstPromptPreview) firstPromptPreview = prompts[0]!;
      if (!lastPromptPreview) lastPromptPreview = prompts[prompts.length - 1]!;
    }
  }
  return {
    ...session,
    title,
    firstPromptPreview,
    lastPromptPreview,
    lastActivityAt,
  };
}

function dshSessionsRoot(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  return join(home, "sessions");
}

async function findDshSessionFile(sessionId: string): Promise<string | null> {
  const root = dshSessionsRoot();
  let workspaces;
  try {
    workspaces = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = new Set([
    sessionId,
    sessionId.startsWith("session-") ? sessionId.slice(8) : `session-${sessionId}`,
  ]);
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue;
    const workspacePath = join(root, workspace.name);
    let entries;
    try {
      entries = await readdir(workspacePath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !candidates.has(entry.name)) continue;
      const file = join(workspacePath, entry.name, "session.v4.jsonl.zstd");
      try {
        await readFile(file);
        return file;
      } catch {
        // Try the next matching session directory.
      }
    }
  }
  return null;
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const entry = record(part);
      return entry?.type === "text" ? text(entry.text) : null;
    })
    .filter((part): part is string => Boolean(part))
    .join("\n")
    .trim();
}

function timelineEntryFromEvent(event: Record<string, unknown>): ImportedTimelineEntry | null {
  const data = record(event.data);
  const time = typeof event.time === "number" ? new Date(event.time).toISOString() : undefined;
  let item: ImportedTimelineEntry["item"] | null = null;
  if (event.type === "user/message") {
    const source = record(data?.source);
    if (source?.kind && source.kind !== "user") return null;
    const body = textFromContent(data?.content);
    if (body) item = { type: "user_message", text: body };
  } else if (event.type === "assistant/message") {
    const body = textFromContent(record(data?.message)?.content);
    if (body) item = { type: "assistant_message", text: body };
  }
  return item ? { item, ...(time ? { timestamp: time } : {}) } : null;
}

function parseDshTimeline(raw: string): ImportedTimelineEntry[] {
  const timeline: ImportedTimelineEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = record(JSON.parse(line));
      if (!event) continue;
      const entry = timelineEntryFromEvent(event);
      if (entry) timeline.push(entry);
    } catch {
      // Ignore malformed log lines and keep the rest of the transcript.
    }
  }
  return timeline;
}

/** Build Paseo timeline entries from DSH's native persisted conversation log. */
export async function readDshSessionTimeline(sessionId: string): Promise<ImportedTimelineEntry[]> {
  const file = await findDshSessionFile(sessionId);
  if (!file) return [];
  try {
    return parseDshTimeline(zstdDecompressSync(await readFile(file)).toString("utf8"));
  } catch {
    return [];
  }
}

/**
 * Keep the provider's replayed tool/reasoning timeline and only use DSH's native
 * text transcript to fill assistant replies the provider replay left empty.
 */
export function mergeDshTimeline(
  base: readonly ImportedTimelineEntry[],
  native: readonly ImportedTimelineEntry[],
): ImportedTimelineEntry[] {
  if (base.length === 0) return [...native];
  if (native.length === 0) return [...base];

  const isTextEntry = (
    entry: ImportedTimelineEntry,
  ): entry is ImportedTimelineEntry & {
    item: Extract<ImportedTimelineEntry["item"], { type: "user_message" | "assistant_message" }>;
  } =>
    (entry.item.type === "user_message" || entry.item.type === "assistant_message") &&
    Boolean(entry.item.text.trim());

  const nativeText = native.filter(isTextEntry);
  const baseText = base.filter(isTextEntry);
  const sameTextEntry = (left: (typeof baseText)[number], right: (typeof nativeText)[number]) =>
    left.item.type === right.item.type && left.item.text.trim() === right.item.text.trim();
  let baseIndex = 0;
  for (const entry of nativeText) {
    if (baseIndex < baseText.length && sameTextEntry(baseText[baseIndex]!, entry)) baseIndex += 1;
  }

  // DSH's ACP loadSession may replay only the latest part of a conversation.
  // When the native session log contains more user/assistant turns, use that
  // complete text transcript and retain ACP-only reasoning/tool rows.
  if (baseText.length > 0 && baseIndex === baseText.length && nativeText.length > baseText.length) {
    const providerOnly = base.filter(
      (entry) => entry.item.type !== "user_message" && entry.item.type !== "assistant_message",
    );
    return [...providerOnly, ...nativeText]
      .map((entry, index) => ({ entry, index }))
      .sort((left, right) => {
        const leftTime = left.entry.timestamp ? Date.parse(left.entry.timestamp) : Number.NaN;
        const rightTime = right.entry.timestamp ? Date.parse(right.entry.timestamp) : Number.NaN;
        if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
          return leftTime - rightTime;
        }
        return left.index - right.index;
      })
      .map(({ entry }) => entry);
  }

  const nativeAssistants = native.filter(
    (
      entry,
    ): entry is ImportedTimelineEntry & {
      item: Extract<ImportedTimelineEntry["item"], { type: "assistant_message" }>;
    } => entry.item.type === "assistant_message" && Boolean(entry.item.text.trim()),
  );
  const merged: ImportedTimelineEntry[] = [...base];
  const consumed = new Set<number>();
  for (let index = merged.length - 1; index >= 0; index -= 1) {
    const item = merged[index]?.item;
    if (item?.type !== "assistant_message" || item.text.trim()) continue;
    for (let nativeIndex = nativeAssistants.length - 1; nativeIndex >= 0; nativeIndex -= 1) {
      if (consumed.has(nativeIndex)) continue;
      const assistantText = nativeAssistants[nativeIndex]!.item.text;
      merged[index] = {
        ...merged[index]!,
        item: { ...item, text: assistantText },
      };
      consumed.add(nativeIndex);
      break;
    }
  }

  const hasAssistantText = merged.some(
    (entry) => entry.item.type === "assistant_message" && Boolean(entry.item.text.trim()),
  );
  if (!hasAssistantText) {
    for (let index = 0; index < nativeAssistants.length; index += 1) {
      if (consumed.has(index)) continue;
      merged.push(nativeAssistants[index]!);
    }
  }
  return merged;
}
