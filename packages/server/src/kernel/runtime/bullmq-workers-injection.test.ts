import type { WorkerOptions } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErrorObservationSink } from "../errors/error-observation";

type FakeWorker = {
  processor: (job: unknown, token?: string) => unknown;
  close: () => Promise<void>;
};

const { fakeWorkers } = vi.hoisted(() => ({ fakeWorkers: [] as FakeWorker[] }));

vi.mock("bullmq", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bullmq")>();
  class FakeWorker {
    processor: (job: unknown, token?: string) => unknown;
    close = async () => {};
    constructor(_name: string, processor: (job: unknown, token?: string) => unknown) {
      this.processor = processor;
      fakeWorkers.push(this);
    }
  }
  return { ...actual, Worker: FakeWorker };
});

import { closeAllBullmqWorkers, createTracedWorker } from "./bullmq-workers";

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const job = {
  id: "job-1",
  name: "send",
  attemptsMade: 0,
  data: { orgId: "org-1", userId: "user-1", sessionId: SESSION },
  opts: { attempts: 1 },
};

beforeEach(() => {
  fakeWorkers.length = 0;
});

afterEach(async () => {
  await closeAllBullmqWorkers();
  fakeWorkers.length = 0;
});

describe("createTracedWorker sink injection", () => {
  it("routes each worker's final failure only to its injected sink", async () => {
    const sinkA: ErrorObservationSink = { recordInBackground: vi.fn() };
    const sinkB: ErrorObservationSink = { recordInBackground: vi.fn() };
    const errorA = new Error("notifications failed");
    const errorB = new Error("email failed");

    createTracedWorker(
      "notifications",
      async () => {
        throw errorA;
      },
      {} as WorkerOptions,
      sinkA,
    );
    createTracedWorker(
      "email",
      async () => {
        throw errorB;
      },
      {} as WorkerOptions,
      sinkB,
    );

    const [workerA, workerB] = fakeWorkers;
    if (!workerA || !workerB) throw new Error("expected two fake workers");
    await expect(workerA.processor(job)).rejects.toBe(errorA);
    await expect(workerB.processor(job)).rejects.toBe(errorB);

    expect(sinkA.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sinkB.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sinkA.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({ route: "job:notifications/send", message: "notifications failed" }),
    );
    expect(sinkB.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({ route: "job:email/send", message: "email failed" }),
    );
  });

  it("records nothing when a worker is constructed with an explicit null sink", async () => {
    const error = new Error("unobserved failure");
    createTracedWorker(
      "notifications",
      async () => {
        throw error;
      },
      {} as WorkerOptions,
      null,
    );

    const worker = fakeWorkers[0];
    if (!worker) throw new Error("expected one fake worker");
    await expect(worker.processor(job)).rejects.toBe(error);
    expect(fakeWorkers).toHaveLength(1);
  });
});
