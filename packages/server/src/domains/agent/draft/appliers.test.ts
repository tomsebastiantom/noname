import type { WriteAudit } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError } from "../../../kernel/errors/domain-error";
import { createAgentDraftAppliers } from "./appliers";
import type { AgentDraftDTO } from "./ports";

/**
 * Appliers call the same domain service methods the human routes call, with the reviewer's audit (F1).
 *
 * On `13b0ca44` these modules do not exist and the generators wrote live state directly, so each expectation below
 * is a behaviour that could not be asserted before this change.
 */
const AUDIT: WriteAudit = { actorType: "human", actorId: "user-1" };

function draft(overrides: Partial<AgentDraftDTO>): AgentDraftDTO {
  return {
    id: "draft-1",
    orgId: "org-1",
    taskId: "task-1",
    registeredAgentId: "agent-1",
    agentType: "site_builder",
    kind: "layout",
    status: "draft",
    summary: "s",
    payload: {},
    baseHash: null,
    appliedRef: null,
    applyClaimedAt: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

describe("layout applier", () => {
  it("creates through layout.create with the human audit", async () => {
    const create = vi.fn(async () => ({ id: "layout-1" }));
    const applier = createAgentDraftAppliers({
      layout: { create, update: vi.fn(), get: vi.fn(async () => null) } as never,
    }).layout!;

    const result = await applier.apply({
      orgId: "org-1",
      audit: AUDIT,
      draft: draft({
        kind: "layout",
        payload: { operation: "create", templateName: "hero", spec: { root: "r" } },
      }),
    });

    expect(create).toHaveBeenCalledWith("org-1", {
      templateName: "hero",
      spec: { root: "r" },
      audit: AUDIT,
    });
    expect(result.appliedRef).toBe("layout-1");
  });

  it("updates an existing layout with the human route's If-Match and takes its base from the live spec", async () => {
    const update = vi.fn(async () => ({ id: "layout-1" }));
    const updatedAt = new Date("2026-12-05T00:00:00.000Z");
    const get = vi.fn(async () => ({ id: "layout-1", data: { spec: { root: "old" } }, updatedAt }));
    const applier = createAgentDraftAppliers({
      layout: { create: vi.fn(), update, get } as never,
    }).layout!;
    const subject = draft({
      kind: "layout",
      payload: { operation: "update", documentId: "layout-1", spec: { root: "new" } },
    });

    expect(await applier.snapshot("org-1", subject)).toEqual({ root: "old" });
    expect(applier.targetDocumentId(subject)).toBe("layout-1");

    await applier.apply({ orgId: "org-1", audit: AUDIT, draft: subject });
    expect(update).toHaveBeenCalledWith(
      "org-1",
      "layout-1",
      { spec: { root: "new" } },
      // The human route's optimistic concurrency: apply passes the timestamp of the row it just read.
      { audit: AUDIT, ifMatchUpdatedAt: updatedAt.toISOString() },
    );
  });
});

describe("content and template appliers", () => {
  it("applies a template as a content entry through content.create", async () => {
    const create = vi.fn(async () => ({ id: "content-1" }));
    const applier = createAgentDraftAppliers({
      content: { create, updateById: vi.fn(), findById: vi.fn(async () => null) } as never,
    }).template!;

    const result = await applier.apply({
      orgId: "org-1",
      audit: AUDIT,
      draft: draft({
        kind: "template",
        payload: { contentType: "notification-email", data: { subject: "Hi" } },
      }),
    });

    expect(create).toHaveBeenCalledWith(
      "org-1",
      "notification-email",
      { subject: "Hi" },
      { audit: AUDIT },
    );
    expect(result.appliedRef).toBe("content-1");
  });
});

describe("aggregate applier", () => {
  const definition = {
    name: "receipt-flow",
    initial: "idle",
    states: { idle: { on: { start: { target: "done" } } }, done: { final: true } },
  };

  it("defines the aggregate only when applied", async () => {
    const define = vi.fn(async () => definition);
    const load = vi.fn(async () => {
      throw new NotFoundError("AggregateTypeDefinition", "receipt-flow");
    });
    const applier = createAgentDraftAppliers({ runtime: { define, load } as never })
      .aggregate_type!;
    const subject = draft({ kind: "aggregate_type", payload: definition });

    // The generator used to call define directly; a new aggregate has no base, so a proposal does not.
    expect(await applier.snapshot("org-1", subject)).toBeNull();
    expect(define).not.toHaveBeenCalled();

    // `AggregateRuntime.define` takes no audit: for runtime the trail is the draft row (who approved/applied) plus
    // the `agent.draft.applied` evidence row, not a domain write-audit. That is a known limit, not an omission here.
    const result = await applier.apply({ orgId: "org-1", audit: AUDIT, draft: subject });
    expect(define).toHaveBeenCalledWith("org-1", definition);
    expect(result.appliedRef).toBe("receipt-flow");
  });

  it("does not read a storage failure as 'this aggregate does not exist'", async () => {
    const applier = createAgentDraftAppliers({
      runtime: {
        define: vi.fn(),
        load: vi.fn(async () => {
          throw new Error("connection reset");
        }),
      },
    }).aggregate_type!;

    await expect(
      applier.snapshot("org-1", draft({ kind: "aggregate_type", payload: definition })),
    ).rejects.toThrow(/connection reset/);
  });
});

describe("audience applier", () => {
  it("creates the definition when missing, then a draft version", async () => {
    const createDefinition = vi.fn(async () => ({ key: "repeat-buyers" }));
    const createVersion = vi.fn(async () => ({ version: 3 }));
    const applier = createAgentDraftAppliers({
      audiences: {
        createDefinition,
        createVersion,
        getDefinition: vi.fn(async () => null),
      } as never,
    }).audience!;

    const result = await applier.apply({
      orgId: "org-1",
      audit: AUDIT,
      draft: draft({
        kind: "audience",
        payload: { audienceKey: "repeat-buyers", activityType: "order.paid", activityVersion: 1 },
      }),
    });

    expect(createDefinition).toHaveBeenCalledWith("org-1", "repeat-buyers", "user-1");
    expect(createVersion).toHaveBeenCalledWith(
      "org-1",
      "repeat-buyers",
      expect.objectContaining({ activityType: "order.paid", activityVersion: 1 }),
    );
    expect(result.appliedRef).toBe("repeat-buyers@v3");
  });
});

describe("unwired kinds", () => {
  it("reports no applier rather than inventing a write path", () => {
    const appliers = createAgentDraftAppliers({});
    expect(appliers.layout).toBeUndefined();
    expect(appliers.aggregate_type).toBeUndefined();
  });
});
