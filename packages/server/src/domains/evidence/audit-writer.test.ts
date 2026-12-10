import { describe, expect, it, vi } from "vitest";
import { createEvidenceAuditWriter, createLateBoundAuditWriter } from "./audit-writer";
import type { EvidenceService } from "./ports";

const event = {
  orgId: "org-1",
  action: "auth.avatar_visibility_changed",
  actor: { type: "user" as const, id: "admin-1" },
  subject: { type: "tenant", id: "org-1" },
  before: { avatarVisibility: "team" as const },
  after: { avatarVisibility: "public" as const },
  idempotencyKey: "avatar:visibility:org-1:team:public",
};

function fakeEvidence(overrides: Partial<EvidenceService> = {}): EvidenceService {
  return {
    audit: vi.fn(async () => ({})),
    ...overrides,
  } as unknown as EvidenceService;
}

describe("shared audit writer", () => {
  it("maps the envelope into evidence metadata and joins the caller's transaction", async () => {
    const evidence = fakeEvidence();
    const writer = createEvidenceAuditWriter(evidence);

    await writer.audit(event);
    expect(evidence.audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "auth.avatar_visibility_changed",
      actorType: "user",
      actorId: "admin-1",
      subjectType: "tenant",
      subjectId: "org-1",
      metadata: {
        before: { avatarVisibility: "team" },
        after: { avatarVisibility: "public" },
      },
      idempotencyKey: "avatar:visibility:org-1:team:public",
    });
  });

  it("uses auditInTransaction when the adapter supports it", async () => {
    const auditInTransaction = vi.fn(async () => ({}));
    const writer = createEvidenceAuditWriter(
      fakeEvidence({ auditInTransaction } as Partial<EvidenceService>),
    );

    await writer.auditInTransaction({} as never, event);

    expect(auditInTransaction).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ action: "auth.avatar_visibility_changed" }),
    );
  });

  it("refuses an atomic write when the adapter cannot join a transaction", async () => {
    const writer = createEvidenceAuditWriter(fakeEvidence());

    await expect(writer.auditInTransaction({} as never, event)).rejects.toThrow(
      "cannot join a transaction",
    );
  });

  it("late-binds the evidence service instead of caching a stale sink", async () => {
    let evidence: EvidenceService | undefined;
    const writer = createLateBoundAuditWriter(() => evidence);

    await expect(writer.audit(event)).rejects.toThrow("not mounted");
    evidence = fakeEvidence();
    await writer.audit(event);
    expect(evidence.audit).toHaveBeenCalled();
  });
});
