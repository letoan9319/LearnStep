import { describe, expect, it, vi } from "vitest";
import { canSafelyRetryRequest, workspaceApi, WorkspaceApiError } from "./workspace-api";

describe("workspaceApi safe retry and trace propagation", () => {
  it("allows retry only for GET or mutations carrying an idempotency key", () => {
    expect(canSafelyRetryRequest("GET")).toBe(true);
    expect(canSafelyRetryRequest("get")).toBe(true);
    expect(canSafelyRetryRequest("POST", { key: "abc-123", question: "hi" })).toBe(true);
    expect(canSafelyRetryRequest("POST", { minutes: 25 })).toBe(false);
    expect(canSafelyRetryRequest("PATCH", { title: "New" })).toBe(false);
    expect(canSafelyRetryRequest("DELETE")).toBe(false);
    expect(canSafelyRetryRequest("POST", { key: "   " })).toBe(false);
  });

  it("retries GET once on transient network error and does not retry non-idempotent POST", async () => {
    const getFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("network reset"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    expect(await workspaceApi<{ ok: boolean }>("status", "GET", undefined, getFetch)).toEqual({ ok: true });
    expect(getFetch).toHaveBeenCalledTimes(2);

    const postFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("network reset"));
    await expect(workspaceApi("focus", "POST", { minutes: 25 }, postFetch)).rejects.toThrow("network reset");
    expect(postFetch).toHaveBeenCalledTimes(1);

    const idempotentFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("network reset"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "job-1" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        }),
      );
    expect(
      await workspaceApi<{ id: string }>("conversations/1/messages", "POST", { key: "idem-1" }, idempotentFetch),
    ).toEqual({ id: "job-1" });
    expect(idempotentFetch).toHaveBeenCalledTimes(2);
  });

  it("attaches X-Trace-Id header onto WorkspaceApiError", async () => {
    const errFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Server error" }), {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          "X-Trace-Id": "4bf92f3577b34da6a3ce929d0e0e4736",
        },
      }),
    );

    try {
      await workspaceApi("status", "GET", undefined, errFetch);
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceApiError);
      const apiErr = error as WorkspaceApiError;
      expect(apiErr.status).toBe(500);
      expect(apiErr.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    }
  });
});
