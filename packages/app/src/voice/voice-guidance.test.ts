import { describe, expect, it } from "vitest";
import type { LocalSpeechModel } from "@getpaseo/protocol/speech/rpc-schemas";
import {
  computeLocalSpeechDiskSummary,
  diagnoseLocalModelError,
  diagnoseVoiceIssue,
  extractModelIdsFromMessage,
  sortLocalSpeechModels,
} from "./voice-guidance";

function makeModel(overrides: Partial<LocalSpeechModel> & { id: string }): LocalSpeechModel {
  return {
    kind: "stt",
    label: overrides.id,
    description: "",
    languages: ["en"],
    downloadSizeBytes: 165_000_000,
    isDefault: false,
    inUse: false,
    status: "not_installed",
    ...overrides,
  };
}

describe("voice-guidance", () => {
  it("extracts model ids from server background download messages", () => {
    expect(
      extractModelIdsFromMessage(
        "Voice features are unavailable while models download in the background (sense-voice-int8).",
      ),
    ).toEqual(["sense-voice-int8"]);
    expect(
      extractModelIdsFromMessage(
        "Voice features are unavailable: missing local models (sense-voice-int8, kokoro-int8-multi-lang-v1_1).",
      ),
    ).toEqual(["sense-voice-int8", "kokoro-int8-multi-lang-v1_1"]);
  });

  it("diagnoses active background download with live percentage when model list is provided", () => {
    const models = [
      makeModel({
        id: "sense-voice-int8",
        label: "SenseVoice (中英多语)",
        languages: ["zh", "en"],
        isDefault: true,
        inUse: true,
        status: "downloading",
        receivedBytes: 82_500_000,
        totalBytes: 165_000_000,
      }),
    ];

    const result = diagnoseVoiceIssue({
      message:
        "Voice features are unavailable while models download in the background (sense-voice-int8).",
      models,
      mode: "local_daemon",
    });

    expect(result.kind).toBe("downloading");
    expect(result.severity).toBe("info");
    expect(result.progressPercent).toBe(50);
    expect(result.title).toContain("50%");
    expect(result.detail).toContain("更新软件不会重下");
    expect(result.canOpenVoiceSettings).toBe(true);
    expect(result.canSwitchToCloud).toBe(true);
  });

  it("diagnoses Windows EPERM lock errors with actionable guidance and retry model id", () => {
    const result = diagnoseVoiceIssue({
      message:
        "Voice features are unavailable: model download failed (EPERM: operation not permitted, rename 'a' -> 'b').",
      models: [
        makeModel({
          id: "sense-voice-int8",
          label: "SenseVoice (中英多语)",
          inUse: true,
          status: "failed",
          error: "EPERM: operation not permitted",
        }),
      ],
      mode: "dictation",
    });

    expect(result.kind).toBe("download_failed");
    expect(result.retryModelId).toBe("sense-voice-int8");
    expect(result.detail).toContain("安全软件");
    expect(result.suggestion).toContain("重试下载");
  });

  it("classifies network and checksum errors distinctly", () => {
    expect(diagnoseLocalModelError("fetch failed: ETIMEDOUT").summary).toContain("网络连接失败");
    expect(diagnoseLocalModelError("Model archive sha256 mismatch").summary).toContain(
      "校验未通过",
    );
  });

  it("sorts in-use, recommended, and Chinese-capable models first and computes disk summary", () => {
    const parakeet = makeModel({
      id: "parakeet-tdt-0.6b-v2-int8",
      languages: ["en"],
      downloadSizeBytes: 482_000_000,
      status: "installed",
    });
    const senseVoice = makeModel({
      id: "sense-voice-int8",
      languages: ["zh", "en"],
      downloadSizeBytes: 165_000_000,
      isDefault: true,
      inUse: true,
      status: "installed",
    });
    const dolphin = makeModel({
      id: "dolphin-base-int8",
      languages: ["zh", "ja"],
      downloadSizeBytes: 80_000_000,
      status: "not_installed",
    });

    const sorted = sortLocalSpeechModels([parakeet, dolphin, senseVoice]);
    expect(sorted.map((m) => m.id)).toEqual([
      "sense-voice-int8",
      "dolphin-base-int8",
      "parakeet-tdt-0.6b-v2-int8",
    ]);

    const summary = computeLocalSpeechDiskSummary(sorted);
    expect(summary.installedCount).toBe(2);
    expect(summary.unusedInstalledModels.map((m) => m.id)).toEqual(["parakeet-tdt-0.6b-v2-int8"]);
    expect(summary.unusedBytes).toBe(482_000_000);
  });
});
