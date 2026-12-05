import { describe, expect, it, vi } from "vitest";
import type { AgentKillSwitchDTO, AgentKillSwitchStorage } from "./ports";
import { agentPausedError, createAgentKillSwitchService } from "./service";

/**
 * Kill switches (F2).
 *
 * On `13b0ca44` there was no per-tenant or per-agent stop; the only off switch was an env var read at boot. These
 * cases pin the platform rule: a switch stops the next run, no switch keeps the current behaviour, and a switch that
 * cannot be read is a stop, not permission.
 */
function switchRow(overrides: Partial<AgentKillSwitchDTO> = {}): AgentKillSwitchDTO {
  return {
    orgId: "org-1",
    scope: "tenant",
    agentId: null,
    enabled: true,
    reason: "incident",
    updatedBy: "user-1",
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

function storage(rows: AgentKillSwitchDTO[] = []): AgentKillSwitchStorage {
  return {
    async getKillSwitch(orgId, scope, agentId) {
      return (
        rows.find((row) => row.orgId === orgId && row.scope === scope && row.agentId === agentId) ??
        null
      );
    },
    async listKillSwitches(orgId) {
      return rows.filter((row) => row.orgId === orgId);
    },
    async upsertKillSwitch(orgId, input) {
      const row = switchRow({
        orgId,
        scope: input.scope,
        agentId: input.agentId ?? null,
        enabled: input.enabled,
        reason: input.reason ?? null,
        updatedBy: input.actorId,
      });
      return row;
    },
  };
}

describe("check", () => {
  it("returns null when no switch exists — the current behaviour", async () => {
    const service = createAgentKillSwitchService({ storage: storage() });
    expect(await service.check("org-1", "agent-1")).toBeNull();
  });

  it("stops every run in the tenant when the tenant switch is on", async () => {
    const service = createAgentKillSwitchService({
      storage: storage([switchRow({ scope: "tenant", agentId: null, enabled: true })]),
    });
    expect(await service.check("org-1", "agent-1")).toEqual({
      scope: "tenant",
      agentId: null,
      reason: "incident",
    });
    expect(await service.check("org-1", null)).toMatchObject({ scope: "tenant" });
  });

  it("stops only that agent when the per-agent switch is on", async () => {
    const service = createAgentKillSwitchService({
      storage: storage([switchRow({ scope: "agent", agentId: "agent-1", enabled: true })]),
    });
    expect(await service.check("org-1", "agent-1")).toMatchObject({
      scope: "agent",
      agentId: "agent-1",
    });
    expect(await service.check("org-1", "agent-2")).toBeNull();
    // A tenant-wide run (no registered agent) is unaffected by one agent's stop.
    expect(await service.check("org-1", null)).toBeNull();
  });

  it("reports the tenant switch first when both are on", async () => {
    const service = createAgentKillSwitchService({
      storage: storage([
        switchRow({ scope: "agent", agentId: "agent-1", enabled: true, reason: "agent" }),
        switchRow({ scope: "tenant", agentId: null, enabled: true, reason: "tenant" }),
      ]),
    });
    expect(await service.check("org-1", "agent-1")).toMatchObject({ scope: "tenant" });
  });

  it("does not stop when the switch row was cleared", async () => {
    const service = createAgentKillSwitchService({
      storage: storage([switchRow({ enabled: false })]),
    });
    expect(await service.check("org-1", "agent-1")).toBeNull();
  });

  it("propagates a storage failure so the caller can fail closed", async () => {
    const service = createAgentKillSwitchService({
      storage: {
        getKillSwitch: vi.fn(async () => {
          throw new Error("db down");
        }),
        listKillSwitches: vi.fn(async () => []),
        upsertKillSwitch: vi.fn(),
      },
    });
    await expect(service.check("org-1", "agent-1")).rejects.toThrow(/db down/);
  });
});

describe("set", () => {
  it("requires an agentId for a per-agent switch", async () => {
    const service = createAgentKillSwitchService({ storage: storage() });
    await expect(
      service.set("org-1", { scope: "agent", enabled: true, actorId: "user-1" }),
    ).rejects.toThrow(/needs an agentId/);
  });

  it("records who flipped it, and both directions, in the audit stream", async () => {
    const audit = vi.fn(async () => ({}));
    const service = createAgentKillSwitchService({ storage: storage(), audit });

    await service.set("org-1", {
      scope: "tenant",
      enabled: true,
      reason: "runaway spend",
      actorId: "user-1",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.kill_switch.enabled",
        subjectType: "org",
        actorId: "user-1",
        reason: "runaway spend",
      }),
    );

    await service.set("org-1", {
      scope: "tenant",
      enabled: false,
      actorId: "user-1",
    });
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "agent.kill_switch.cleared" }),
    );
  });
});

describe("blocked-run audit", () => {
  it("names the scope, the task, the phase and a stable idempotency key", async () => {
    const audit = vi.fn(async () => ({}));
    const service = createAgentKillSwitchService({ storage: storage(), audit });

    await service.auditBlocked({
      orgId: "org-1",
      stop: { scope: "agent", agentId: "agent-1", reason: "paused" },
      taskId: "task-1",
      phase: "start",
    });

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.run.blocked",
        subjectType: "registered_agent",
        subjectId: "agent-1",
        idempotencyKey: "agent-run-blocked:task-1:start",
        metadata: expect.objectContaining({ scope: "agent", taskId: "task-1", phase: "start" }),
      }),
    );
  });
});

describe("agentPausedError", () => {
  it("is a 403 with the scope the caller must clear", () => {
    const error = agentPausedError({
      scope: "tenant",
      agentId: null,
      reason: "incident",
    });
    expect(error.httpStatus).toBe(403);
    expect(error.code).toBe("AGENT_PAUSED");
    expect(error.message).toContain("stopped for this tenant");
  });
});
