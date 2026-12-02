import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RETRY_POLICY,
  PATIENT_RETRY_POLICY,
  retryDelayMs,
  SINGLE_ATTEMPT_POLICY,
  toBullmqRetry,
} from "./retry-policy";

/**
 * `SRV-EX-06`: the retry numbers are named once. These pin the behaviour that the producers now share, especially the two properties the old literals did
 * not have — a delay for the first retry and jitter so a fleet does not retry in lockstep.
 */
describe("retry policy", () => {
  it("gives no delay before the first attempt or when retries are off", () => {
    expect(retryDelayMs(DEFAULT_RETRY_POLICY, 1)).toBe(0);
    expect(retryDelayMs(SINGLE_ATTEMPT_POLICY, 2)).toBe(0);
  });

  it("doubles the delay for each exponential attempt", () => {
    const policy = { ...DEFAULT_RETRY_POLICY, jitter: 0 };

    expect(retryDelayMs(policy, 2)).toBe(1_000);
    expect(retryDelayMs(policy, 3)).toBe(2_000);
    expect(retryDelayMs(policy, 4)).toBe(4_000);
  });

  it("keeps a fixed policy flat", () => {
    const policy = { attempts: 4, backoff: "fixed" as const, delayMs: 750, jitter: 0 };

    expect(retryDelayMs(policy, 2)).toBe(750);
    expect(retryDelayMs(policy, 4)).toBe(750);
  });

  it("spreads the delay by the jitter fraction and never goes negative", () => {
    const policy = { ...DEFAULT_RETRY_POLICY, attempts: 3, delayMs: 1_000, jitter: 0.5 };
    const random = vi.spyOn(Math, "random");

    random.mockReturnValue(0);
    expect(retryDelayMs(policy, 2)).toBe(500);
    random.mockReturnValue(1);
    expect(retryDelayMs(policy, 2)).toBe(1_500);
    random.mockRestore();
  });

  it("projects onto BullMQ without restating the numbers", () => {
    expect(toBullmqRetry(PATIENT_RETRY_POLICY)).toEqual({
      attempts: 5,
      backoff: { type: "exponential", delay: 1_000 },
    });
  });
});
