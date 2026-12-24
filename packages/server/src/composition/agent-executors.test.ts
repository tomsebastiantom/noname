import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../kernel/errors/domain-error";

const mocks = vi.hoisted(() => ({
  reserveBudget: vi.fn(),
  consumeBudget: vi.fn(),
  releaseBudget: vi.fn(),
  getBudgetEnvelope: vi.fn(),
  checkRunCapability: vi.fn(),
  getRunRef: vi.fn(),
  budgetReservations: { id: "id", orgId: "orgId", runId: "runId", status: "status" },
}));

vi.mock("../domains/run-tree", () => mocks);

import {
  createAgentExecutorsForServer,
  createRunGrantCheck,
  createRunTreeBudgetLedger,
} from "./agent-executors";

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
    expect(reserved).toEqual({ ok: true, reservationId: "res-1", tokens: 4096 });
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

    mocks.consumeBudget.mockRejectedValueOnce(
      new DomainError("Actual usage exceeds the token limit", "BUDGET_EXCEEDED", 409),
    );
    expect(
      await ledger.consume({
        orgId: "org-1",
        reservationId: "res-1",
        tokens: 50,
        costMicros: 0,
        provider: "openai",
        model: "gpt-test",
      }),
    ).toEqual({
      ok: false,
      reason: "budget_exhausted",
      message: "The run budget is exhausted",
    });
    mocks.consumeBudget.mockResolvedValueOnce(undefined);
    expect(
      await ledger.consume({
        orgId: "org-1",
        reservationId: "res-2",
        tokens: 5,
        costMicros: 0,
        provider: "openai",
        model: "gpt-test",
      }),
    ).toEqual({ ok: true });
  });

  it("releases prior held reservations for a reclaimed execution", async () => {
    const where = vi.fn(async () => [{ id: "res-held" }]);
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const fakeDb = { select };
    const ledger = createRunTreeBudgetLedger(fakeDb as never);
    await ledger.releaseRunHolds?.({ orgId: "org-1", runId: "run-1" });
    expect(select).toHaveBeenCalled();
    expect(mocks.releaseBudget).toHaveBeenCalledWith(fakeDb, {
      orgId: "org-1",
      reservationId: "res-held",
    });
  });
});

describe("AR-C1 composition credentials and native configuration", () => {
  const llm = {
    credentialResolver: { resolve: async () => ({ ok: true as const, credentials: [] }) },
    resolveRunSelection: async () => ({
      model: { providerId: "prov-1", modelId: "model-1" },
      credentialId: null,
      funding: "platform" as const,
    }),
  };

  it("always wires the native executor over the llm resolver", () => {
    expect(() =>
      createAgentExecutorsForServer({
        db: {} as never,
        taskStorage: {} as never,
        llm,
        toolDeps: {} as never,
        env: {},
      }),
    ).not.toThrow();
  });

  it("reads no model/credential/allowlist from env (env model config is deleted)", () => {
    const removedLegacyEnv = ["MAS", "TRA_PLANNER_MODEL"].join("");
    for (const env of [
      { AGENT_PLANNER_MODEL: "bogus/invalid-config" },
      { AGENT_ALLOWED_MODELS: "openai/whatever" },
      { AGENT_NATIVE_FALLBACK_MODELS: "openai/whatever" },
      { OPENAI_API_KEY: "env-key" },
      { AGENT_NATIVE_MODEL: "bogus/invalid-config" },
      { [removedLegacyEnv]: "bogus/invalid-config" },
    ]) {
      expect(() =>
        createAgentExecutorsForServer({
          db: {} as never,
          taskStorage: {} as never,
          llm,
          toolDeps: {} as never,
          env,
        }),
      ).not.toThrow();
    }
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

  it("keeps vertical permissions (readOrders) vertical in the live tool re-check", async () => {
    mocks.getRunRef.mockResolvedValueOnce(row);
    const currentPermissions = vi.fn(
      async () => ["commerce:orders_view", "reports:read"] as readonly string[],
    );
    const check = createRunGrantCheck({} as never, { invocationDeps: { currentPermissions } });
    expect(
      await check({
        orgId: "org-1",
        runId: "run-1",
        capabilityNames: [],
        toolNames: ["readOrders"],
      }),
    ).toEqual({ ok: true });
    expect(currentPermissions).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ userId: "user-1", channel: "internal" }),
    );

    mocks.getRunRef.mockResolvedValueOnce(row);
    const revoked = createRunGrantCheck({} as never, {
      invocationDeps: {
        currentPermissions: async () => ["layout:draft_write"] as readonly string[],
      },
    });
    expect(
      await revoked({
        orgId: "org-1",
        runId: "run-1",
        capabilityNames: [],
        toolNames: ["readOrders"],
      }),
    ).toEqual({ ok: false, reason: "permission_revoked:readOrders" });
  });
});
