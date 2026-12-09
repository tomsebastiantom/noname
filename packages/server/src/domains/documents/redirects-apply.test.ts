import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createAgentDraftAppliers } from "../agent/draft/appliers";
import type { AgentDraftDTO, AgentDraftStorage } from "../agent/draft/ports";
import { createAgentDraftService } from "../agent/draft/service";
import { createDocumentsService } from "./service";
import { memoryDocumentStorage, ORG } from "./test-helpers";
import { contentValidator } from "./validation/validator";

/**
 * The applier path for the redirect map (F4 D7 / L44, brief item 2).
 *
 * The agent's propose tool (`generateRedirectMapDraft`, L36) writes a `content` draft whose payload is
 * `{ operation: "create", contentType: "redirect", data: { rules } }`. This proves the **existing** content applier
 * applies that payload through the human service — no redirect-specific applier was needed — and that the reviewer's
 * audit is what lands in the op log, so an agent apply is not a privileged shortcut around the human write path.
 */

const REVIEWER_AUDIT: WriteAudit = { actorType: "human", actorId: "user-reviewer" };
const ACTOR = { userId: "user-reviewer", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] };

/** The exact payload the L36 tool proposes (`draft-tools.ts`, generateRedirectMapDraft). */
function redirectDraftPayload(rules: unknown) {
  return { operation: "create", contentType: "redirect", data: { rules } };
}

function memoryDraftStorage(): AgentDraftStorage & { rows: Map<string, AgentDraftDTO> } {
  const rows = new Map<string, AgentDraftDTO>();
  const claims = new Map<string, { claimId: string; at: Date }>();
  const clone = (row: AgentDraftDTO): AgentDraftDTO => ({ ...row, payload: { ...row.payload } });

  return {
    rows,
    async createDraft(_orgId, input) {
      rows.set(input.id, clone(input));
      return clone(input);
    },
    async findDraftById(orgId, id) {
      const row = rows.get(id);
      return row && row.orgId === orgId ? clone(row) : null;
    },
    async listDrafts(orgId) {
      return [...rows.values()].filter((row) => row.orgId === orgId).map(clone);
    },
    async updateDraft(_orgId, id, patch, expected) {
      const row = rows.get(id);
      if (!row || !expected.statuses.includes(row.status)) return null;
      if (expected.unclaimed && claims.has(id)) return null;
      const next = { ...row, ...patch, updatedAt: new Date() };
      rows.set(id, next);
      return clone(next);
    },
    async claimDraftApply(_orgId, id, claimId) {
      const row = rows.get(id);
      if (row?.status !== "approved") return null;
      if (claims.has(id)) return null;
      claims.set(id, { claimId, at: new Date() });
      return clone(row);
    },
    async completeDraftApply(_orgId, id, claimId, patch) {
      const row = rows.get(id);
      if (!row || claims.get(id)?.claimId !== claimId) return null;
      claims.delete(id);
      const next = {
        ...row,
        status: "applied" as const,
        appliedRef: patch.appliedRef,
        appliedBy: patch.appliedBy,
        applyClaimedAt: null,
        updatedAt: new Date(),
      };
      rows.set(id, next);
      return clone(next);
    },
    async releaseDraftApply(_orgId, id, claimId) {
      if (claims.get(id)?.claimId === claimId) claims.delete(id);
    },
    async rejectOpenDraftsForTask() {
      return 0;
    },
  };
}

function harness() {
  const documents = memoryDocumentStorage();
  const docs = createDocumentsService(documents.storage, contentValidator);
  const drafts = memoryDraftStorage();
  const service = createAgentDraftService({
    storage: drafts,
    appliers: createAgentDraftAppliers({ content: docs.content }),
  });
  return { documents, service };
}

async function proposeAndApply(payload: Record<string, unknown>) {
  const { documents, service } = harness();
  const draft = await service.create(
    ORG,
    {
      taskId: null,
      registeredAgentId: null,
      kind: "content",
      // The migration agent is the catalogue type that proposes this map (F4 §5.2).
      agentType: "migration",
      summary: "Redirect map (2 rules)",
      payload,
    },
    REVIEWER_AUDIT,
  );
  await service.approve(ORG, draft.id, ACTOR, REVIEWER_AUDIT);
  const applied = await service.apply(ORG, draft.id, ACTOR, REVIEWER_AUDIT);
  return { documents, applied, draftId: draft.id };
}

describe("a redirect map draft applies through the human service", () => {
  it("writes the singleton redirect row and audits the reviewer", async () => {
    const { documents, applied } = await proposeAndApply(
      redirectDraftPayload([
        { from: "/old-home/", to: "/", status: 301 },
        { from: "/old-about", to: "/about", status: 308 },
      ]),
    );

    const rows = [...documents.rows.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe("redirect");
    expect(rows[0]?.key).toBe("main");
    expect(rows[0]?.status).toBe("draft");
    expect(rows[0]?.data).toEqual({
      rules: [
        { from: "/old-home", to: "/", status: 301, enabled: true },
        { from: "/old-about", to: "/about", status: 308, enabled: true },
      ],
    });

    // `appliedRef` is the document the apply produced, so the review surface can link it.
    expect(applied.status).toBe("applied");
    expect(applied.appliedRef).toBe(rows[0]?.id);

    // The op log carries the person who applied, not the agent: apply is the human's write.
    expect(documents.ops).toHaveLength(1);
    expect(documents.ops[0]?.operation).toBe("create");
    expect(documents.ops[0]?.audit?.actorId).toBe("user-reviewer");
    expect(documents.ops[0]?.audit?.actorType).toBe("human");
  });

  it("refuses an agent map with an open-redirect target at apply time", async () => {
    // Propose-time validation (D4) should have caught this; apply must not be the weaker gate if a hand-built draft
    // reached the review queue.
    const { documents, service } = harness();
    const draft = await service.create(
      ORG,
      {
        taskId: null,
        registeredAgentId: null,
        kind: "content",
        agentType: "migration",
        summary: "Bad redirect map",
        payload: redirectDraftPayload([
          { from: "/old-home", to: "https://evil.example/", status: 301 },
        ]),
      },
      REVIEWER_AUDIT,
    );
    await service.approve(ORG, draft.id, ACTOR, REVIEWER_AUDIT);

    await expect(service.apply(ORG, draft.id, ACTOR, REVIEWER_AUDIT)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect([...documents.rows.values()]).toHaveLength(0);
    // The claim is released, so the draft can be rejected or fixed rather than being stuck "in progress".
    expect((await service.get(ORG, draft.id))?.status).toBe("approved");
  });

  it("keeps the draft kind at the five fixed kinds: the map is a content draft", async () => {
    const { service } = harness();
    const draft = await service.create(
      ORG,
      {
        taskId: null,
        registeredAgentId: null,
        kind: "content",
        agentType: "migration",
        summary: "Redirect map",
        payload: redirectDraftPayload([{ from: "/a", to: "/b", status: 301 }]),
      },
      REVIEWER_AUDIT,
    );
    expect(draft.kind).toBe("content");
    expect(await service.permissionFor("content")).toBe(PERMISSIONS.CONTENT_DRAFT_WRITE);
  });
});
