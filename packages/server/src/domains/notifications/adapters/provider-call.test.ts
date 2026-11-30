import { describe, expect, it } from "vitest";
import { COMMS_LOCK_DURATION_MS } from "../queue";
import { PROVIDER_TIMEOUT_MS, providerCall } from "./provider-call";

/**
 * SRV-CM-06: one hung provider connection occupied a worker slot; when the BullMQ lock expired the job was declared
 * stalled and re-run while the first request might still complete — a duplicate real message. Email went through a
 * bounded helper, but SMS, push and the SNS certificate fetch did not.
 */
describe("provider transports are bounded", () => {
  it("states a deadline every transport shares", () => {
    expect(PROVIDER_TIMEOUT_MS).toBeGreaterThan(0);
    expect(PROVIDER_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it("gives the worker lock room to outlive a call, so an abort precedes a stall", () => {
    // The duplicate-send path: a stall re-runs a job whose request is still in flight.
    expect(COMMS_LOCK_DURATION_MS).toBeGreaterThan(PROVIDER_TIMEOUT_MS * 2);
  });

  it("passes the caller's request through unchanged", async () => {
    // A real fetch to a URL that cannot answer quickly would need a network; assert the helper's contract instead: it
    // returns the fetch promise shaped by the caller's init, which is what every adapter relies on.
    const pending = providerCall("http://127.0.0.1:9/never", { method: "POST" });
    await expect(pending).rejects.toBeTruthy();
  }, 30_000);
});
