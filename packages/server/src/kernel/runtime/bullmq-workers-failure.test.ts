import { DelayedError, UnrecoverableError } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ErrorObservationSink } from "../errors/error-observation";
import { runTracedJob, workerFailureHandler } from "./bullmq-workers";

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    name: "send",
    attemptsMade: 0,
    data: { orgId: "org-1", userId: "user-1", sessionId: SESSION },
    opts: { attempts: 3 },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("worker final-failure boundary", () => {
  it("records only the final failed attempt, with the stable queue/job route", async () => {
    const onFinalFailure = vi.fn();
    const error = new Error("SMTP timeout");

    await expect(
      runTracedJob(
        "email",
        job({ attemptsMade: 1, opts: { attempts: 3 } }),
        async () => {
          throw error;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(error);
    expect(onFinalFailure).not.toHaveBeenCalled();

    await expect(
      runTracedJob(
        "email",
        job({ attemptsMade: 2, opts: { attempts: 3 } }),
        async () => {
          throw error;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(error);
    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    const [queue, failedJob, failure] = onFinalFailure.mock.calls[0]!;
    expect(queue).toBe("email");
    expect(failedJob.name).toBe("send");
    expect(failure).toBe(error);
  });

  it("never records DelayedError control flow or an intermediate failure that later succeeds", async () => {
    const onFinalFailure = vi.fn();
    const delayed = new DelayedError();
    await expect(
      runTracedJob(
        "email",
        job({ attemptsMade: 2, opts: { attempts: 3 } }),
        async () => {
          throw delayed;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(delayed);
    expect(onFinalFailure).not.toHaveBeenCalled();

    const onFinalFailure2 = vi.fn();
    await expect(
      runTracedJob(
        "email",
        job({ attemptsMade: 0, opts: { attempts: 3 } }),
        async () => ({ ok: true }),
        undefined,
        onFinalFailure2,
      ),
    ).resolves.toEqual({ ok: true });
    expect(onFinalFailure2).not.toHaveBeenCalled();
  });

  it("uses the injected sink handler exactly once for an unretried failure", async () => {
    const sink: ErrorObservationSink = { recordInBackground: vi.fn() };
    const onFinalFailure = workerFailureHandler(sink);
    const error = new Error("boom");

    await expect(
      runTracedJob(
        "notifications",
        job({ name: "send", attemptsMade: 0, opts: { attempts: 1 } }),
        async () => {
          throw error;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(error);

    expect(sink.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sink.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "worker",
        service: "worker",
        orgId: "org-1",
        userId: "user-1",
        sessionId: SESSION,
        route: "job:notifications/send",
        type: "Error",
        message: "boom",
        requestId: "job-1",
      }),
    );
  });

  it("records UnrecoverableError and discarded jobs even when attempts remain", async () => {
    const onFinalFailure = vi.fn();
    const unrecoverable = new UnrecoverableError("invalid payload");
    await expect(
      runTracedJob(
        "email",
        job({ attemptsMade: 0, opts: { attempts: 3 } }),
        async () => {
          throw unrecoverable;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(unrecoverable);
    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    expect(onFinalFailure.mock.calls[0]?.[2]).toBe(unrecoverable);

    const discardedJob: {
      id: string;
      name: string;
      attemptsMade: number;
      data: Record<string, unknown>;
      opts: { attempts: number };
      discarded: boolean;
      discard: () => void;
    } = {
      id: "job-1",
      name: "send",
      attemptsMade: 0,
      data: { orgId: "org-1", userId: "user-1", sessionId: SESSION },
      opts: { attempts: 3 },
      discarded: false,
      discard() {
        this.discarded = true;
      },
    };
    onFinalFailure.mockClear();
    const discardedFailure = new Error("stop retrying");
    await expect(
      runTracedJob(
        "email",
        discardedJob,
        async () => {
          discardedJob.discard();
          throw discardedFailure;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(discardedFailure);
    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    expect(discardedJob.discarded).toBe(true);
  });

  it("does not create platform noise for worker failures without an org", async () => {
    const sink: ErrorObservationSink = { recordInBackground: vi.fn() };
    const onFinalFailure = workerFailureHandler(sink);
    const failure = new Error("platform job failed");
    await expect(
      runTracedJob(
        "system",
        job({ data: {}, attemptsMade: 0, opts: { attempts: 1 } }),
        async () => {
          throw failure;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(failure);
    expect(sink.recordInBackground).not.toHaveBeenCalled();
  });

  it("never replaces the job failure with a sink failure", async () => {
    const sinkFailure = new Error("sink down");
    const onFinalFailure = workerFailureHandler({
      recordInBackground: () => {
        throw sinkFailure;
      },
    });
    const jobFailure = new Error("real job failure");
    await expect(
      runTracedJob(
        "notifications",
        job({ opts: { attempts: 1 } }),
        async () => {
          throw jobFailure;
        },
        undefined,
        onFinalFailure,
      ),
    ).rejects.toBe(jobFailure);
  });

  it("keeps each worker's injected sink separate instead of sharing one process sink", async () => {
    const sinkA: ErrorObservationSink = { recordInBackground: vi.fn() };
    const sinkB: ErrorObservationSink = { recordInBackground: vi.fn() };
    const failureA = new Error("A failed");
    const failureB = new Error("B failed");

    await expect(
      runTracedJob(
        "notifications",
        job({ opts: { attempts: 1 } }),
        async () => {
          throw failureA;
        },
        undefined,
        workerFailureHandler(sinkA),
      ),
    ).rejects.toBe(failureA);
    await expect(
      runTracedJob(
        "email",
        job({ opts: { attempts: 1 } }),
        async () => {
          throw failureB;
        },
        undefined,
        workerFailureHandler(sinkB),
      ),
    ).rejects.toBe(failureB);

    expect(sinkA.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sinkB.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sinkA.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({ route: "job:notifications/send", message: "A failed" }),
    );
    expect(sinkB.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({ route: "job:email/send", message: "B failed" }),
    );
  });
});
