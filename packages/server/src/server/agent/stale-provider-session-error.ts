/**
 * Thrown when a prompt reaches a provider session whose runtime is gone, such as a plugin that
 * reloaded or an agent process that exited. The caller reopens the session from persistence.
 */
export class StaleProviderSessionError extends Error {
  constructor(sessionId: string, cause = "after its plugin reloaded") {
    super(`Provider session ${sessionId} is stale ${cause}`);
    this.name = "StaleProviderSessionError";
  }
}

export function isStaleProviderSessionError(error: unknown): error is StaleProviderSessionError {
  return error instanceof StaleProviderSessionError;
}

/**
 * Thrown when a provider cannot resume its persisted thread because the underlying rollout/session
 * file no longer exists (for example after switching isolated `CODEX_HOME`, pruning cache, or an
 * interrupted first turn). Callers recover by opening a fresh provider session and injecting the
 * conversation's persisted `AgentTimeline` context so both UI history and model memory survive.
 */
export class MissingProviderRolloutError extends Error {
  readonly threadId: string;

  constructor(threadId: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MissingProviderRolloutError";
    this.threadId = threadId;
  }
}

export function isMissingCodexRolloutMessage(message: string): boolean {
  return /no rollout found for thread id/i.test(message);
}

export function isMissingProviderRolloutError(
  error: unknown,
): error is MissingProviderRolloutError {
  return error instanceof MissingProviderRolloutError;
}

export function isRecoverableProviderSessionError(
  error: unknown,
): error is StaleProviderSessionError | MissingProviderRolloutError {
  return isStaleProviderSessionError(error) || isMissingProviderRolloutError(error);
}
