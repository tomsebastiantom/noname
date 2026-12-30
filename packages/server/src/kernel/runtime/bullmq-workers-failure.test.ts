import { DelayedError } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ErrorObservationSink } from "../errors/error-observation";
import { registerWorkerErrorObservationSink, runTracedJob } from "./bullmq-workers";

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
  registerWorkerErrorObservationSink(null);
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

  it("uses the registered process sink by default exactly once for an unretried failure", async () => {
    const sink: ErrorObservationSink = { recordInBackground: vi.fn() };
    registerWorkerErrorObservationSink(sink);
    const error = new Error("boom");

    await expect(
      runTracedJob(
        "notifications",
        job({ name: "send", attemptsMade: 0, opts: { attempts: 1 } }),
        async () => {
          throw error;
        },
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

  it("never replaces the job failure with a sink failure", async () => {
    const sinkFailure = new Error("sink down");
    registerWorkerErrorObservationSink({
      recordInBackground: () => {
        throw sinkFailure;
      },
    });
    const jobFailure = new Error("real job failure");
    await expect(
      runTracedJob("notifications", job({ opts: { attempts: 1 } }), async () => {
        throw jobFailure;
      }),
    ).rejects.toBe(jobFailure);
  });
});
