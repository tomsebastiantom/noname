import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { platformAuditFingerprint } from "../../evidence/pagination";
import type { EvidenceAuditInput, EvidenceService } from "../../evidence/ports";
import { CREDENTIAL_ACTIONS } from "./actions";
import { CREDENTIAL_RECONCILE_CURSOR_KIND, credentialReconcileFingerprint } from "./pagination";
import {
  readRecordedGrants,
  reconcileGrants,
  reconcileGrantsPage,
  recordCredentialEvent,
} from "./service";

const ORG = "platform-org";

function evidence(rows: EvidenceAuditInput[] = []) {
  const audit = vi.fn(async (input: EvidenceAuditInput) => {
    rows.push(input);
    return { ...input, id: `ev-${rows.length}`, recordedAt: new Date() };
  });
  return {
    service: {
      audit,
      listAuditAcross: vi.fn(async () => rows),
      listAuditAcrossPage: vi.fn(async () => ({ items: rows, nextCursor: null })),
    } as unknown as EvidenceService,
    audit,
  };
}

beforeEach(() => {
  process.env.PLATFORM_ORG_ID = ORG;
});
afterEach(() => {
  delete process.env.PLATFORM_ORG_ID;
});

describe("recordCredentialEvent", () => {
  it("writes a platform-scoped row with the actor who made the change", async () => {
    const { service, audit } = evidence();
    await recordCredentialEvent(service, {
      action: CREDENTIAL_ACTIONS.GRANTED,
      accountId: "sa-1",
      accountName: "release-operator",
      role: "platform_operator",
      projectId: "proj-1",
      actorType: "service",
      actorId: "operator-1",
    });

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        action: "platform.credential.granted",
        actorType: "service",
        actorId: "operator-1",
        subjectType: "platform.service_account",
        subjectId: "sa-1",
        metadata: expect.objectContaining({ role: "platform_operator", projectId: "proj-1" }),
      }),
    );
  });

  it("never stores key material, only the key id", async () => {
    const { service, audit } = evidence();
    await recordCredentialEvent(service, {
      action: CREDENTIAL_ACTIONS.KEY_ADDED,
      accountId: "sa-1",
      keyId: "key-9",
      actorType: "service",
      actorId: "operator-1",
    });

    const row = audit.mock.calls[0]?.[0] as EvidenceAuditInput;
    expect(row.metadata).toEqual({ keyId: "key-9" });
    expect(JSON.stringify(row)).not.toMatch(/BEGIN RSA PRIVATE KEY/);
  });

  it("writes a tenant-scoped row for a tenant-owned credential", async () => {
    const { service, audit } = evidence();
    await recordCredentialEvent(service, {
      action: CREDENTIAL_ACTIONS.GRANTED,
      orgId: "tenant-org",
      accountId: "eval-runner-tenant",
      role: "eval_reader",
      actorType: "service",
      actorId: "provisioner-1",
    });

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ orgId: "tenant-org" }));
  });

  it("fails closed when the platform org is not configured", async () => {
    delete process.env.PLATFORM_ORG_ID;
    const { service } = evidence();
    await expect(
      recordCredentialEvent(service, {
        action: CREDENTIAL_ACTIONS.CREATED,
        accountId: "sa-1",
        actorType: "system",
        actorId: "system",
      }),
    ).rejects.toThrow(/PLATFORM_ORG_ID/);
  });
});

describe("readRecordedGrants", () => {
  it("treats a later revoke as removing an earlier grant", async () => {
    const rows: EvidenceAuditInput[] = [
      {
        orgId: ORG,
        action: CREDENTIAL_ACTIONS.GRANTED,
        actorType: "service",
        actorId: "o",
        subjectType: "platform.service_account",
        subjectId: "sa-1",
        metadata: { role: "platform_operator" },
      },
      {
        orgId: ORG,
        action: CREDENTIAL_ACTIONS.GRANTED,
        actorType: "service",
        actorId: "o",
        subjectType: "platform.service_account",
        subjectId: "sa-2",
        metadata: { role: "eval_operator" },
      },
      {
        orgId: ORG,
        action: CREDENTIAL_ACTIONS.REVOKED,
        actorType: "service",
        actorId: "o",
        subjectType: "platform.service_account",
        subjectId: "sa-2",
        metadata: { role: "eval_operator" },
      },
    ];
    const { service } = evidence(rows);
    // listAuditAcrossPage returns newest-first in the adapter; the service reverses it.
    (service.listAuditAcrossPage as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [...rows].reverse(),
      nextCursor: null,
    });

    await expect(readRecordedGrants(service, ORG)).resolves.toEqual([
      { accountId: "sa-1", role: "platform_operator" },
    ]);
  });

  it("walks every audit cursor page instead of a fixed 1000-row window", async () => {
    const pageOne: EvidenceAuditInput = {
      orgId: ORG,
      action: CREDENTIAL_ACTIONS.GRANTED,
      actorType: "service",
      actorId: "o",
      subjectType: "platform.service_account",
      subjectId: "sa-older",
      metadata: { role: "platform_operator" },
    };
    const pageTwo: EvidenceAuditInput = {
      orgId: ORG,
      action: CREDENTIAL_ACTIONS.GRANTED,
      actorType: "service",
      actorId: "o",
      subjectType: "platform.service_account",
      subjectId: "sa-newer",
      metadata: { role: "platform_operator" },
    };
    const codec = createCursorCodec({ keys: [{ version: "test", secret: "55".repeat(32) }] });
    const nextPosition = [
      "2026-01-01T00:00:00.000000",
      "00000000-0000-4000-8000-000000000001",
    ] as const;
    const nextCursor = codec.encode({
      kind: "platform.audit",
      fingerprint: platformAuditFingerprint({
        orgId: ORG,
        subjectType: "platform.service_account",
      }),
      position: nextPosition,
    });
    const listAuditAcrossPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [pageTwo], nextCursor })
      .mockResolvedValueOnce({ items: [pageOne], nextCursor: null });
    const service = {
      audit: vi.fn(),
      listAuditAcrossPage,
      listAuditAcross: vi.fn(),
    } as unknown as EvidenceService;
    await expect(readRecordedGrants(service, ORG, { cursorCodec: codec })).resolves.toEqual([
      { accountId: "sa-older", role: "platform_operator" },
      { accountId: "sa-newer", role: "platform_operator" },
    ]);
    expect(listAuditAcrossPage).toHaveBeenCalledTimes(2);
    expect(listAuditAcrossPage).toHaveBeenNthCalledWith(
      1,
      { orgId: ORG, subjectType: "platform.service_account" },
      { limit: 100, position: null },
    );
    expect(listAuditAcrossPage).toHaveBeenNthCalledWith(
      2,
      { orgId: ORG, subjectType: "platform.service_account" },
      { limit: 100, position: nextPosition },
    );
    expect(
      (service as unknown as { listAuditAcross: ReturnType<typeof vi.fn> }).listAuditAcross,
    ).not.toHaveBeenCalled();
  });
});

describe("reconcileGrants", () => {
  it("is clean when both sides agree", () => {
    const report = reconcileGrants({
      liveGrants: [{ accountId: "sa-1", role: "platform_operator" }],
      recordedGrants: [{ accountId: "sa-1", role: "platform_operator" }],
    });
    expect(report).toMatchObject({ live: 1, recorded: 1, clean: true });
  });

  it("reports a console grant as unrecorded", () => {
    const report = reconcileGrants({
      liveGrants: [
        { accountId: "sa-1", role: "platform_operator" },
        { accountId: "sa-handmade", role: "platform_operator" },
      ],
      recordedGrants: [{ accountId: "sa-1", role: "platform_operator" }],
    });
    expect(report.clean).toBe(false);
    expect(report.unrecorded).toEqual([{ accountId: "sa-handmade", role: "platform_operator" }]);
    expect(report.stale).toEqual([]);
  });

  it("reports a revocation nobody recorded", () => {
    const report = reconcileGrants({
      liveGrants: [],
      recordedGrants: [{ accountId: "sa-1", role: "platform_operator" }],
    });
    expect(report.stale).toEqual([{ accountId: "sa-1", role: "platform_operator" }]);
  });
});

describe("reconcileGrantsPage", () => {
  const codec = createCursorCodec({ keys: [{ version: "test", secret: "66".repeat(32) }] });
  const options = {
    codec,
    kind: CREDENTIAL_RECONCILE_CURSOR_KIND,
    fingerprint: credentialReconcileFingerprint(),
  };

  it("pages drift entries deterministically and keeps the complete counts", async () => {
    const input = {
      liveGrants: [
        { accountId: "sa-b", role: "platform_operator" },
        { accountId: "sa-a", role: "platform_operator" },
        { accountId: "sa-c", role: "platform_operator" },
      ],
      recordedGrants: [
        { accountId: "sa-c", role: "platform_operator" },
        { accountId: "sa-old", role: "platform_operator" },
      ],
    };
    const first = reconcileGrantsPage(input, { limit: 1, position: null }, options);
    expect(first.items).toEqual([
      { kind: "unrecorded", grant: { accountId: "sa-a", role: "platform_operator" } },
    ]);
    expect(first).toMatchObject({ live: 3, recorded: 2, clean: false });
    expect(first.nextCursor).not.toBeNull();

    const position = codec.decode<readonly string[]>(first.nextCursor!, {
      kind: CREDENTIAL_RECONCILE_CURSOR_KIND,
      fingerprint: credentialReconcileFingerprint(),
    });
    const second = reconcileGrantsPage(input, { limit: 1, position }, options);
    expect(second.items).toEqual([
      { kind: "unrecorded", grant: { accountId: "sa-b", role: "platform_operator" } },
    ]);
    const thirdPosition = codec.decode<readonly string[]>(second.nextCursor!, {
      kind: CREDENTIAL_RECONCILE_CURSOR_KIND,
      fingerprint: credentialReconcileFingerprint(),
    });
    const third = reconcileGrantsPage(input, { limit: 2, position: thirdPosition }, options);
    expect(third.items).toEqual([
      { kind: "stale", grant: { accountId: "sa-old", role: "platform_operator" } },
    ]);
    expect(third.nextCursor).toBeNull();
  });
});
