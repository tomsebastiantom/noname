import { PERMISSIONS } from "@noname/auth";
import type { CapabilityContext } from "@noname/verticals";
import { describe, expect, it, vi } from "vitest";
import type { RunRefRow } from "../run-tree";
import type { CapabilityCallAuditEvent } from "./audit";
import type { CapabilityIdempotencyStore, IdempotencyClaim } from "./idempotency";
import { type CapabilityRunAuthority, invokeCapabilityForRun } from "./invoke";
import { capabilityEntries, createCapabilityRegistry } from "./registry";

const ORG = "org-1";
const PERMISSION = PERMISSIONS.CONTENT_DRAFT_WRITE;

function row(overrides: Partial<RunRefRow> = {}): RunRefRow {
  const id = overrides.id ?? "run-1";
  return {
    id,
    orgId: ORG,
    kind: "agent",
    rootRunId: id,
    parentRunId: null,
    depth: 0,
    agentType: "site_builder",
    registeredAgentId: null,
    actorUserId: "user-1",
    actorAgentKind: "internal",
    actorAgentId: "site_builder",
    grantId: "grant-1",
    channel: "internal",
    effectiveCaps: ["notes.create"],
    createdAt: new Date(),
    ...overrides,
  };
}

function actor(overrides: Partial<NonNullable<CapabilityContext["actor"]>> = {}) {
  return {
    userId: "user-1",
    agent: { kind: "internal" as const, id: "site_builder" },
    grantId: "grant-1",
    channel: "internal" as const,
    ...overrides,
  };
}

function runPosition(id = "run-1") {
  return { runId: id, rootRunId: id, depth: 0 };
}

function fakeIdempotency(): CapabilityIdempotencyStore {
  const records = new Map<string, { hash: string; claimToken: string; result?: unknown }>();
  let attempts = 0;
  return {
    async claim(orgId, capability, key, hash): Promise<IdempotencyClaim> {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (!existing) {
        const claimToken = `attempt-${++attempts}`;
        records.set(id, { hash, claimToken });
        return { kind: "claimed", claimToken };
      }
      if (existing.hash !== hash) return { kind: "conflict" };
      if (existing.result !== undefined) return { kind: "replay", result: existing.result };
      return { kind: "in_progress" };
    },
    async complete(orgId, capability, key, claimToken, result) {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (existing?.claimToken === claimToken) existing.result = result;
    },
    async fail(orgId, capability, key, claimToken) {
      const id = `${orgId}:${capability}:${key}`;
      if (records.get(id)?.claimToken === claimToken) records.delete(id);
    },
    async deleteExpiredBefore() {
      return 0;
    },
  };
}

function harness() {
  const seen: CapabilityContext[] = [];
  const registry = createCapabilityRegistry(
    capabilityEntries({
      "notes.create": {
        kind: "command",
        permission: PERMISSION,
        effect: "propose",
        exposure: "internal",
        approval: "human",
        handler: async (input, context) => {
          seen.push(context);
          return { input, actor: context.actor, run: context.run };
        },
      },
    }),
  );
  const events: CapabilityCallAuditEvent[] = [];
  return {
    registry,
    seen,
    events,
    audit: (event: CapabilityCallAuditEvent) => {
      events.push(event);
    },
  };
}

describe("internal run invocation seam (AR-B1)", () => {
  it("carries the actor and run to the handler, audit and idempotency", async () => {
    const { registry, seen, events, audit } = harness();
    const stored = row();
    const runAuthority: CapabilityRunAuthority = vi.fn(async (input) => {
      const live = input.liveCheck
        ? await input.liveCheck({
            orgId: ORG,
            runId: input.runId,
            capability: input.capability,
            run: stored,
          })
        : false;
      return live
        ? { allowed: true, run: stored }
        : { allowed: false, reason: "revoked", run: stored };
    });
    const currentPermissions = vi.fn(async () => [PERMISSION]);
    const idempotency = fakeIdempotency();
    const claim = vi.spyOn(idempotency, "claim");

    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-1",
        idempotencyKey: "idem-1",
      },
      { runAuthority, currentPermissions, idempotency, audit },
    );

    expect(result).toEqual({
      ok: true,
      idempotencyKey: "idem-1",
      result: {
        input: { title: "Hello" },
        actor: actor(),
        run: runPosition(),
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.actor).toEqual(actor());
    expect(seen[0]?.run).toEqual(runPosition());
    expect(seen[0]?.actorId).toBe("user-1");
    expect(currentPermissions).toHaveBeenCalledWith(ORG, actor());
    expect(claim).toHaveBeenCalledTimes(1);
    expect(String(claim.mock.calls[0]?.[3])).not.toHaveLength(0);
    expect(events[0]).toMatchObject({
      orgId: ORG,
      actorId: "user-1",
      capability: "notes.create",
      surface: "internal",
      outcome: "allowed",
      status: 200,
      actor: actor(),
      run: runPosition(),
    });
  });

  it("replays only in the same run; the same key in another run is a conflict", async () => {
    const { registry, seen, audit } = harness();
    const stored = row({ id: "run-1" });
    const other = row({ id: "run-2" });
    const runAuthority: CapabilityRunAuthority = vi.fn(async (input) => ({
      allowed: true,
      run: input.runId === "run-2" ? other : stored,
    }));
    const idempotency = fakeIdempotency();
    const deps = {
      runAuthority,
      currentPermissions: async () => [PERMISSION],
      idempotency,
      audit,
    };

    const first = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition("run-1"),
        name: "notes.create",
        input: { title: "same" },
        requestId: "req-1",
        idempotencyKey: "shared-key",
      },
      deps,
    );
    const replay = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition("run-1"),
        name: "notes.create",
        input: { title: "same" },
        requestId: "req-2",
        idempotencyKey: "shared-key",
      },
      deps,
    );
    const crossRun = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition("run-2"),
        name: "notes.create",
        input: { title: "same" },
        requestId: "req-3",
        idempotencyKey: "shared-key",
      },
      deps,
    );

    expect(first.ok).toBe(true);
    expect(replay).toEqual(first);
    expect(crossRun).toMatchObject({
      ok: false,
      denial: { status: 409, message: expect.stringMatching(/different request/) },
    });
    expect(seen).toHaveLength(1);
  });

  it("denies an old run with no authority snapshot and never calls the handler", async () => {
    const { registry, seen, events, audit } = harness();
    const old = row({ effectiveCaps: null });
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-old",
        idempotencyKey: "old-key",
      },
      {
        runAuthority: async () => ({
          allowed: false,
          reason: "authority_snapshot_missing",
          run: old,
        }),
        currentPermissions: async () => [PERMISSION],
        idempotency: fakeIdempotency(),
        audit,
      },
    );

    expect(result).toMatchObject({ ok: false, denial: { status: 403 } });
    expect(seen).toHaveLength(0);
    expect(events[0]).toMatchObject({
      outcome: "denied",
      surface: "internal",
      run: runPosition(),
      reason: "authority_snapshot_missing",
    });
  });

  it("runs the live current-permission check as the revocation hook", async () => {
    const { registry, seen, audit } = harness();
    const stored = row();
    const currentPermissions = vi.fn(async () => [] as string[]);
    const runAuthority: CapabilityRunAuthority = async (input) => {
      const live = input.liveCheck
        ? await input.liveCheck({
            orgId: ORG,
            runId: input.runId,
            capability: input.capability,
            run: stored,
          })
        : false;
      return live
        ? { allowed: true, run: stored }
        : { allowed: false, reason: "revoked", run: stored };
    };
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-revoked",
        idempotencyKey: "revoked-key",
      },
      {
        runAuthority,
        currentPermissions,
        idempotency: fakeIdempotency(),
        audit,
      },
    );

    expect(result).toMatchObject({
      ok: false,
      denial: { status: 403, reason: "revoked" },
    });
    expect(currentPermissions).toHaveBeenCalledWith(ORG, actor());
    expect(seen).toHaveLength(0);
  });

  it("refuses a prepared context that does not match the stored run", async () => {
    const { registry, seen, audit } = harness();
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor({ userId: "user-1" }),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-mismatch",
        idempotencyKey: "mismatch-key",
      },
      {
        runAuthority: async () => ({ allowed: true, run: row({ actorUserId: "someone-else" }) }),
        currentPermissions: async () => [PERMISSION],
        idempotency: fakeIdempotency(),
        audit,
      },
    );

    expect(result).toMatchObject({ ok: false, denial: { status: 403 } });
    expect(seen).toHaveLength(0);
  });

  it("fails closed when the run-authority dependency is not wired", async () => {
    const { registry, seen, audit } = harness();
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-unwired",
        idempotencyKey: "unwired-key",
      },
      { currentPermissions: async () => [PERMISSION], idempotency: fakeIdempotency(), audit },
    );

    expect(result).toMatchObject({ ok: false, denial: { status: 503 } });
    expect(seen).toHaveLength(0);
  });

  it("refuses caller-supplied scopes until a connection grant binds them (B3)", async () => {
    const { registry, seen, audit } = harness();
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor({ scopes: ["commerce:orders_view"] }),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-scopes",
        idempotencyKey: "scopes-key",
      },
      {
        runAuthority: async () => ({ allowed: true, run: row() }),
        currentPermissions: async () => [PERMISSION],
        idempotency: fakeIdempotency(),
        audit,
      },
    );

    expect(result).toMatchObject({
      ok: false,
      denial: { status: 403, reason: "capability scopes are not bound to a stored grant" },
    });
    expect(seen).toHaveLength(0);
  });

  it("returns a 503 with an availability message when the live revocation read fails", async () => {
    const { registry, seen, audit } = harness();
    const stored = row();
    const runAuthority: CapabilityRunAuthority = async (input) => {
      try {
        const live = input.liveCheck
          ? await input.liveCheck({
              orgId: ORG,
              runId: input.runId,
              capability: input.capability,
              run: stored,
            })
          : false;
        return live
          ? { allowed: true, run: stored }
          : { allowed: false, reason: "revoked", run: stored };
      } catch {
        return { allowed: false, reason: "revocation_check_failed", run: stored };
      }
    };
    const result = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: actor(),
        run: runPosition(),
        name: "notes.create",
        input: { title: "Hello" },
        requestId: "req-revocation-failed",
        idempotencyKey: "revocation-failed-key",
      },
      {
        runAuthority,
        currentPermissions: async () => {
          throw new Error("zitadel unavailable");
        },
        idempotency: fakeIdempotency(),
        audit,
      },
    );

    expect(result).toMatchObject({
      ok: false,
      denial: { status: 503, message: "Capability authorization is unavailable" },
    });
    expect(seen).toHaveLength(0);
  });

  it.each([
    ["runId", row({ id: "run-other" })],
    ["rootRunId", row({ rootRunId: "root-other" })],
    ["parentRunId", row({ parentRunId: "parent-other" })],
    ["depth", row({ depth: 1 })],
    ["channel", row({ channel: "http" })],
    ["grantId", row({ grantId: "grant-other" })],
    ["agent kind", row({ actorAgentKind: "external" })],
    ["agent id", row({ actorAgentId: "other-agent" })],
    ["actor user", row({ actorUserId: "other-user" })],
  ])(
    "refuses a prepared context whose %s does not match the stored run",
    async (_label, stored) => {
      const { registry, seen, audit } = harness();
      const result = await invokeCapabilityForRun(
        registry,
        {
          orgId: ORG,
          actor: actor(),
          run: runPosition(),
          name: "notes.create",
          input: { title: "Hello" },
          requestId: `req-mismatch-${_label}`,
          idempotencyKey: `mismatch-key-${_label}`,
        },
        {
          runAuthority: async () => ({ allowed: true, run: stored }),
          currentPermissions: async () => [PERMISSION],
          idempotency: fakeIdempotency(),
          audit,
        },
      );

      expect(result).toMatchObject({ ok: false, denial: { status: 403 } });
      expect(seen).toHaveLength(0);
    },
  );

  it("derives a command key with the run context for an internal agent", async () => {
    const { registry, seen, audit } = harness();
    const stored = row({
      actorUserId: null,
      actorAgentKind: "internal",
      actorAgentId: "site_builder",
      grantId: null,
    });
    const runAuthority: CapabilityRunAuthority = async () => ({ allowed: true, run: stored });
    const idempotency = fakeIdempotency();
    const deps = {
      runAuthority,
      currentPermissions: async () => [] as string[],
      idempotency,
      audit,
    };
    const request = {
      orgId: ORG,
      actor: {
        agent: { kind: "internal" as const, id: "site_builder" },
        channel: "internal" as const,
      },
      run: runPosition(),
      name: "notes.create",
      input: { title: "derived" },
      requestId: "req-derived",
      deriveIdempotencyKey: true,
    };

    const first = await invokeCapabilityForRun(registry, request, deps);
    const second = await invokeCapabilityForRun(registry, request, deps);

    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(seen).toHaveLength(1);
  });
});
