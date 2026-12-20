import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderMetrics,
  resetMetricsForTests,
  setQueueDepthCollector,
  setQueueOldestAgeCollector,
} from "../kernel/runtime/metrics";
import { registerQueueDepthCollector } from "./metrics-collectors";

const queues = vi.hoisted(() => ({
  getJobs: vi.fn(),
  getJobCounts: vi.fn(),
}));

vi.mock("../kernel/runtime/bullmq-queue", () => ({
  getBullmqQueue: () => ({
    getJobs: queues.getJobs,
    getJobCounts: queues.getJobCounts,
  }),
}));

afterEach(() => {
  resetMetricsForTests();
  setQueueDepthCollector(() => Promise.resolve({}));
  setQueueOldestAgeCollector(() => Promise.resolve({}));
});

describe("queue metrics collectors", () => {
  it("reads the oldest waiting/delayed job in ascending order and publishes its age", async () => {
    const now = Date.now();
    queues.getJobs.mockResolvedValue([{ timestamp: now - 5_000 }, { timestamp: now - 1_000 }]);
    queues.getJobCounts.mockResolvedValue({ waiting: 2, delayed: 1 });

    registerQueueDepthCollector();
    const body = await renderMetrics();

    for (const call of queues.getJobs.mock.calls) {
      // The 4th argument is BullMQ's `asc`; false/omitted returns the newest page.
      expect(call.slice(0, 4)).toEqual([["waiting", "delayed"], 0, 49, true]);
    }
    const gauge = body
      .split("\n")
      .find((line) => line.startsWith("noname_bullmq_queue_oldest_job_age_seconds{"));
    expect(gauge).toBeDefined();
    const age = Number(gauge?.trim().split(" ").at(-1));
    expect(age).toBeGreaterThan(4);
    expect(age).toBeLessThan(7);
  });

  it("does not publish a gauge for a queue with no waiting or delayed jobs", async () => {
    queues.getJobs.mockResolvedValue([]);
    queues.getJobCounts.mockResolvedValue({ waiting: 0, delayed: 0 });
    registerQueueDepthCollector();
    const body = await renderMetrics();
    expect(body).not.toContain('noname_bullmq_queue_oldest_job_age_seconds{queue="');
  });
});
