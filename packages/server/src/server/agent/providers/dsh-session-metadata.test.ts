import { describe, expect, it } from "vitest";
import type { ImportedTimelineEntry } from "../agent-sdk-types.js";
import { mergeDshTimeline } from "./dsh-session-metadata.js";

function user(text: string, timestamp: string): ImportedTimelineEntry {
  return { item: { type: "user_message", text }, timestamp };
}

function assistant(text: string, timestamp: string): ImportedTimelineEntry {
  return { item: { type: "assistant_message", text }, timestamp };
}

describe("mergeDshTimeline", () => {
  it("restores the full native transcript when ACP only replays the latest turn", () => {
    const base = [
      user("new question", "2026-12-24T01:02:00.000Z"),
      assistant("new answer", "2026-12-24T01:03:00.000Z"),
    ];
    const native = [
      user("old question", "2026-12-24T01:00:00.000Z"),
      assistant("old answer", "2026-12-24T01:01:00.000Z"),
      user("new question", "2026-12-24T01:02:00.000Z"),
      assistant("new answer", "2026-12-24T01:03:00.000Z"),
    ];

    expect(mergeDshTimeline(base, native).map((entry) => entry.item)).toEqual(
      native.map((entry) => entry.item),
    );
  });

  it("keeps provider-only rows while restoring missing DSH text history", () => {
    const base: ImportedTimelineEntry[] = [
      {
        item: { type: "reasoning", text: "provider reasoning" },
        timestamp: "2026-12-24T01:00:30.000Z",
      },
      user("latest", "2026-12-24T01:02:00.000Z"),
      assistant("reply", "2026-12-24T01:03:00.000Z"),
    ];
    const native = [
      user("earlier", "2026-12-24T01:00:00.000Z"),
      assistant("earlier reply", "2026-12-24T01:01:00.000Z"),
      user("latest", "2026-12-24T01:02:00.000Z"),
      assistant("reply", "2026-12-24T01:03:00.000Z"),
    ];

    const merged = mergeDshTimeline(base, native);
    expect(merged.some((entry) => entry.item.type === "reasoning")).toBe(true);
    expect(merged.filter((entry) => entry.item.type === "user_message")).toHaveLength(2);
    expect(merged.filter((entry) => entry.item.type === "assistant_message")).toHaveLength(2);
  });

  it("keeps newer ACP text when the native log is temporarily behind", () => {
    const base = [
      user("previous", "2026-12-24T01:00:00.000Z"),
      assistant("previous reply", "2026-12-24T01:01:00.000Z"),
      user("just sent", "2026-12-24T01:02:00.000Z"),
    ];
    const native = [
      user("previous", "2026-12-24T01:00:00.000Z"),
      assistant("previous reply", "2026-12-24T01:01:00.000Z"),
    ];

    expect(mergeDshTimeline(base, native).map((entry) => entry.item)).toEqual(
      base.map((entry) => entry.item),
    );
  });
});
