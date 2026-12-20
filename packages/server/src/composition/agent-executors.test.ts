import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../kernel/errors/domain-error";

const mocks = vi.hoisted(() => ({
  reserveBudget: vi.fn(),
  consumeBudget: vi.fn(),
  releaseBudget: vi.fn(),
  getBudgetEnvelope: vi.fn(),
  checkRunCapability: vi.fn(),
  getRunRef: vi.fn(),
}));

vi.mock("../domains/run-tree", () => mocks);

import { createRunGrantCheck, createRunTreeBudgetLedger } from "./agent-executors";

describe("AR-C1 composition budget ledger", () => {
  it("wraps A1 reserve → consume → release and keeps the provider/model/ref attribution", async () => {
    mocks.getBudgetEnvelope.mockResolvedValueOnce({
      tokenLimit: 10_000,
      tokenReserved: 0,
      tokenSpent: 0,
    });
    mocks.reserveBudget.mockResolvedValueOnce({ reservation: { id: "res-1" }, replayed: false });
    const ledger = createRunTreeBudgetLedger({} as never);
    const reserved = await ledger.reserve({
      orgId: "org-1",
      runId: "run-1",
      idempotencyKey: "model:run-1:1",
      tokens: 4096,
      costMicros: 0,
      provider: "openai",
      model: "gpt-test",
      ref: "iteration:1:attempt:1",
    });
    expect(reserved).toEqual({ ok: true, reservationId: "res-1" });
    expect(mocks.reserveBudget).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        orgId: "org-1",
        runId: "run-1",
        idempotencyKey: "model:run-1:1",
        tokens: 4096,
        provider: "openai",
        model: "gpt-test",
        ref: "iteration:1:attempt:1",
      }),
    );

    await ledger.consume({
      orgId: "org-1",
      reservationId: "res-1",
      tokens: 12,
      costMicros: 0,
      provider: "openai",
      model: "gpt-test",
    });
    expect(mocks.consumeBudget).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ reservationId: "res-1", tokens: 12, provider: "openai" }),
    );

    await ledger.release({ orgId: "org-1", reservationId: "res-2" });
    expect(mocks.releaseBudget).toHaveBeenCalledWith(
      {},
      {
        orgId: "org-1",
        reservationId: "res-2",
      },
    );
  });

  it("maps budget exhaustion and a missing envelope to typed loop results", async () => {
    mocks.getBudgetEnvelope.mockResolvedValueOnce({
      tokenLimit: 10_000,
      tokenReserved: 0,
      tokenSpent: 0,
    });
    mocks.reserveBudget.mockRejectedValueOnce(
      new DomainError("Insufficient token budget", "BUDGET_EXCEEDED", 409),
    );
    const ledger = createRunTreeBudgetLedger({} as never);
    expect(
      await ledger.reserve({
        orgId: "org-1",
        runId: "run-1",
        idempotencyKey: "model:run-1:2",
        tokens: 1,
        costMicros: 0,
        provider: "openai",
        model: "gpt-test",
      }),
    ).toEqual({ ok: false, reason: "budget_exhausted", message: "The run budget is exhausted" });

    mocks.getBudgetEnvelope.mockResolvedValueOnce(null);
    expect(
      await ledger.reserve({
        orgId: "org-1",
        runId: "run-1",
        idempotencyKey: "model:run-1:3",
        tokens: 1,
        costMicros: 0,
        provider: "openai",
        model: "gpt-test",
      }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("AR-C1 composition run-grant check", () => {
  const row = {
    id: "run-1",
    orgId: "org-1",
    effectiveCaps: ["documents.read"],
    actorUserId: "user-1",
    channel: "internal",
  };

  it("fails closed on a missing run or authority snapshot", async () => {
    mocks.getRunRef.mockResolvedValueOnce(null);
    const check = createRunGrantCheck({} as never);
    expect(
      await check({ orgId: "org-1", runId: "run-1", capabilityNames: ["documents.read"] }),
    ).toEqual({ ok: false, reason: "run_not_found" });

    mocks.getRunRef.mockResolvedValueOnce({ ...row, effectiveCaps: null });
    expect(
      await check({ orgId: "org-1", runId: "run-1", capabilityNames: ["documents.read"] }),
    ).toEqual({ ok: false, reason: "authority_snapshot_missing" });
  });

  it("checks every active capability through the shared run-authority read", async () => {
    mocks.getRunRef.mockResolvedValueOnce(row);
    mocks.checkRunCapability.mockResolvedValueOnce({ allowed: true, run: row });
    const check = createRunGrantCheck({} as never);
    expect(
      await check({ orgId: "org-1", runId: "run-1", capabilityNames: ["documents.read"] }),
    ).toEqual({ ok: true });
    expect(mocks.checkRunCapability).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        orgId: "org-1",
        runId: "run-1",
        capability: "documents.read",
        liveCheck: expect.any(Function),
      }),
    );

    mocks.getRunRef.mockResolvedValueOnce(row);
    mocks.checkRunCapability.mockResolvedValueOnce({ allowed: false, reason: "revoked", run: row });
    expect(
      await check({ orgId: "org-1", runId: "run-1", capabilityNames: ["documents.read"] }),
    ).toEqual({ ok: false, reason: "revoked" });

    mocks.getRunRef.mockResolvedValueOnce(row);
    expect(await check({ orgId: "org-1", runId: "run-1", capabilityNames: ["nope.nope"] })).toEqual(
      { ok: false, reason: "capability_policy_incomplete" },
    );
  });
});
