import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ImportableProviderSession } from "../agent-sdk-types.js";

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

export function isDshProvider(provider: string): boolean {
  return provider === "dsh" || provider === "dsh-pi";
}

/** Fill gaps left by DSH's own session list and drop empty DSH sessions. */
export async function enrichDshImportableSession(
  session: ImportableProviderSession,
): Promise<ImportableProviderSession | null> {
  const metadata = await readDshSessionMetadata(session.providerHandleId);
  if (!metadata) return session;
  if (metadata.blank) return null;
  const title = session.title?.trim() || metadata.title;
  const firstPromptPreview = session.firstPromptPreview ?? metadata.firstPromptPreview;
  let lastActivityAt = session.lastActivityAt;
  if (lastActivityAt.getTime() <= 0 && metadata.lastActivityAt) {
    lastActivityAt = new Date(metadata.lastActivityAt);
  }
  return {
    ...session,
    title,
    firstPromptPreview,
    lastPromptPreview: session.lastPromptPreview ?? metadata.lastPromptPreview,
    lastActivityAt,
  };
}
