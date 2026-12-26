import { describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import { isAmbiguousRefreshError, type ModelRefreshNotice, runModelRefresh } from "./llm-refresh";

const queued = {
  providerId: "prov-1",
  credentialId: "cred-1",
  status: "queued" as const,
  retryable: false,
  fetched: null,
  markedUnavailable: null,
  error: null,
  acceptedAt: null,
  updatedAt: null,
};
const succeeded = {
  ...queued,
  status: "succeeded" as const,
  fetched: 5,
  markedUnavailable: 1,
};

describe("client model refresh polling (D-044)", () => {
  it("retries a transient attempt-read 5xx instead of aborting the poll", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new ApiFailureError("origin unavailable", "origin_unavailable", 503))
      .mockResolvedValueOnce(succeeded);
    const refresh = vi.fn(async () => undefined);
    const notices: ModelRefreshNotice[] = [];
    const retryTelemetry = vi.fn();
    await runModelRefresh({
      trigger: async () => queued,
      read,
      refresh,
      notice: (notice) => notices.push(notice),
      onRetry: retryTelemetry,
      pollIntervalMs: 1,
      maxPolls: 3,
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(notices.at(-1)).toEqual({ kind: "succeeded", fetched: 5, markedUnavailable: 1 });
    expect(retryTelemetry).toHaveBeenCalledWith({
      poll: 1,
      maxPolls: 3,
      status: 503,
      code: "origin_unavailable",
    });
  });

  it("surfaces LLM_MODEL_REFRESH_UNAVAILABLE precisely instead of reconciling it away", async () => {
    const failure = new ApiFailureError(
      "The model refresh queue is not configured",
      "LLM_MODEL_REFRESH_UNAVAILABLE",
      503,
    );
    expect(isAmbiguousRefreshError(failure)).toBe(false);
    const read = vi.fn();
    const refresh = vi.fn();
    await expect(
      runModelRefresh({
        trigger: async () => {
          throw failure;
        },
        read,
        refresh,
        notice: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_REFRESH_UNAVAILABLE" });
    expect(read).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a 404 attempt read stops polling and reconciles the list", async () => {
    const read = vi.fn().mockRejectedValueOnce(new ApiFailureError("No attempt", "NOT_FOUND", 404));
    const refresh = vi.fn(async () => undefined);
    const notices: ModelRefreshNotice[] = [];
    await runModelRefresh({
      trigger: async () => queued,
      read,
      refresh,
      notice: (notice) => notices.push(notice),
      pollIntervalMs: 1,
      maxPolls: 5,
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([{ kind: "queued" }, { kind: "reconciled" }]);
  });

  it("bounds the poll for a permanently queued attempt and never spins", async () => {
    const read = vi.fn(async () => queued);
    const refresh = vi.fn(async () => undefined);
    const notices: ModelRefreshNotice[] = [];
    await runModelRefresh({
      trigger: async () => queued,
      read,
      refresh,
      notice: (notice) => notices.push(notice),
      pollIntervalMs: 1,
      maxPolls: 3,
    });
    expect(read).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([{ kind: "queued" }, { kind: "reconciled" }]);
  });

  it("surfaces a failed attempt and a failed catalogue reload together (no swallowed reload)", async () => {
    const failedAttempt = {
      ...queued,
      status: "failed" as const,
      retryable: true,
      error: "LLM_CREDENTIAL_REJECTED: The provider rejected the credential",
    };
    const refresh = vi.fn(async () => {
      throw new Error("catalogue down");
    });
    await expect(
      runModelRefresh({
        trigger: async () => queued,
        read: async () => failedAttempt,
        refresh,
        notice: () => undefined,
        pollIntervalMs: 1,
        maxPolls: 1,
      }),
    ).rejects.toThrow(
      "LLM_CREDENTIAL_REJECTED: The provider rejected the credential (retryable); catalogue reload failed: catalogue down",
    );
  });
});
