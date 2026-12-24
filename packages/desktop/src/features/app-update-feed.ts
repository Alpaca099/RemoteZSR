import { NIGHTLY_RELEASE_TAG } from "@getpaseo/protocol/release-track";
import type { AppReleaseChannel } from "./app-update-rollout.js";

const REPOSITORY = { owner: "Alpaca099", repo: "RemoteZSR" } as const;

type AppUpdateFeedProvider =
  | { provider: "github"; owner: string; repo: string }
  | { provider: "generic"; url: string; useMultipleRangeRequest?: boolean };

/** Where an installed app looks for its next update. */
interface AppUpdateFeed {
  /** The electron-updater provider options to read from. */
  provider: AppUpdateFeedProvider;
  /** The electron-updater channel. It names the manifest the app reads, like `nightly-mac.yml`. */
  channel: "latest" | "nightly";
}

/**
 * Stable reads the latest GitHub release, which never includes a prerelease.
 * Nightly reads the manifests on the rolling Nightly release. Neither allows a
 * downgrade, so switching from Nightly to Stable keeps the installed build
 * until a newer Stable ships.
 */
function resolveAppUpdateFeed(
  releaseChannel: AppReleaseChannel,
  platform: NodeJS.Platform,
  arch: string,
): AppUpdateFeed {
  if (releaseChannel === "nightly") {
    return {
      provider: {
        provider: "generic",
        url: `https://github.com/${REPOSITORY.owner}/${REPOSITORY.repo}/releases/download/${NIGHTLY_RELEASE_TAG}`,
      },
      channel: "nightly",
    };
  }
  if (platform === "win32") {
    const windowsFeed = arch === "arm64" ? "windows-arm64" : "windows";
    return {
      provider: {
        provider: "generic",
        url: `https://api.letmeplay.cn:8446/updates/${windowsFeed}/`,
        // Some domestic networks/CDNs stall electron-updater multi-range requests.
        useMultipleRangeRequest: false,
      },
      channel: "latest",
    };
  }
  return {
    provider: { provider: "github", ...REPOSITORY },
    channel: "latest",
  };
}

/**
 * Configures an electron-updater instance for `releaseChannel`.
 * Applies properties in the required order: setting `channel` enables
 * downgrades inside electron-updater, so `allowDowngrade = false` must follow.
 */
export function applyAppUpdateFeed(
  updater: {
    setFeedURL(
      options:
        | { provider: "github"; owner: string; repo: string }
        | { provider: "generic"; url: string; useMultipleRangeRequest?: boolean },
    ): void;
    allowPrerelease: boolean;
    channel: string | null;
    allowDowngrade: boolean;
  },
  feed: AppUpdateFeed,
): void {
  updater.setFeedURL(feed.provider);
  // A Nightly build counts as a prerelease, which would make the GitHub reader
  // pick prereleases. Stable reads only the latest release.
  updater.allowPrerelease = false;
  // Setting the channel enables downgrades inside electron-updater, so turn them off afterwards.
  updater.channel = feed.channel;
  updater.allowDowngrade = false;
}

export function configureAppUpdateFeed(
  updater: {
    setFeedURL(
      options:
        | { provider: "github"; owner: string; repo: string }
        | { provider: "generic"; url: string; useMultipleRangeRequest?: boolean },
    ): void;
    allowPrerelease: boolean;
    channel: string | null;
    allowDowngrade: boolean;
  },
  releaseChannel: AppReleaseChannel,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): void {
  applyAppUpdateFeed(updater, resolveAppUpdateFeed(releaseChannel, platform, arch));
}

/**
 * Ordered feed candidates for the stable Windows channel: the 443 host is preferred once it is
 * reachable, while the legacy :8446 origin stays as a fallback for networks that block it or
 * before the 443 host is provisioned.
 */
export function resolveAppUpdateFeedCandidates(
  releaseChannel: AppReleaseChannel,
  platform: NodeJS.Platform,
  arch: string,
): AppUpdateFeed[] {
  if (releaseChannel !== "nightly" && platform === "win32") {
    const windowsFeed = arch === "arm64" ? "windows-arm64" : "windows";
    return [
      {
        provider: {
          provider: "generic",
          url: `https://dl.letmeplay.cn/updates/${windowsFeed}/`,
          useMultipleRangeRequest: false,
        },
        channel: "latest",
      },
      {
        provider: {
          provider: "generic",
          url: `https://api.letmeplay.cn:8446/updates/${windowsFeed}/`,
          useMultipleRangeRequest: false,
        },
        channel: "latest",
      },
    ];
  }
  return [resolveAppUpdateFeed(releaseChannel, platform, arch)];
}

export interface SelectWorkingAppUpdateFeedInput {
  releaseChannel: AppReleaseChannel;
  platform?: NodeJS.Platform;
  arch?: string;
  audience?: string;
  fetchImpl: (
    input: string,
    init?: { headers?: Record<string, string>; signal?: AbortSignal },
  ) => Promise<{ ok: boolean }>;
  timeoutMs?: number;
}

/**
 * Probes every candidate in parallel and configures the updater with the first healthy one,
 * preserving candidate priority (443 host before the legacy origin). Returns the chosen feed,
 * or null when the updater already uses the only candidate or no candidate responded.
 */
export async function selectWorkingAppUpdateFeed(
  updater: {
    setFeedURL(
      options:
        | { provider: "github"; owner: string; repo: string }
        | { provider: "generic"; url: string; useMultipleRangeRequest?: boolean },
    ): void;
    allowPrerelease: boolean;
    channel: string | null;
    allowDowngrade: boolean;
  },
  input: SelectWorkingAppUpdateFeedInput,
): Promise<AppUpdateFeed | null> {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const candidates = resolveAppUpdateFeedCandidates(input.releaseChannel, platform, arch);
  if (candidates.length <= 1) return null;
  const timeoutMs = input.timeoutMs ?? 4000;
  const probes = candidates.map(async (candidate) => {
    if (candidate.provider.provider !== "generic") return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await input.fetchImpl(`${candidate.provider.url}latest.yml`, {
        headers: input.audience ? { "X-Lmp-Audience": input.audience } : undefined,
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  });
  for (let index = 0; index < candidates.length; index += 1) {
    // eslint-disable-next-line no-await-in-loop -- priority order matters, not fastest response
    if (await probes[index]) {
      applyAppUpdateFeed(updater, candidates[index]);
      return candidates[index];
    }
  }
  return null;
}
