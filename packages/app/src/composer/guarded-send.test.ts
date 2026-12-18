import { test, expect, vi } from "vitest";
import { guardedSend } from "./actions";
test("coalesces retries and never replays unknown delivery", async () => {
  vi.useFakeTimers();
  try {
    const client = {};
    const send = vi
      .fn()
      .mockRejectedValueOnce(Error("Transport not connected (status: offline)"))
      .mockResolvedValue("ok");
    const first = guardedSend(client, "a", send);
    expect(guardedSend(client, "a", send)).toBe(first);
    await vi.advanceTimersByTimeAsync(900);
    expect(await first).toBe("ok");
    expect(send).toHaveBeenCalledTimes(2);
    send.mockRejectedValueOnce(Error("timeout"));
    await expect(guardedSend(client, "b", send)).rejects.toThrow("timeout");
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
