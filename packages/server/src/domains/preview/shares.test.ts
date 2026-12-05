import { afterEach, describe, expect, it } from "vitest";
import {
  createReviewShareService,
  normalizeSharePath,
  REVIEW_SHARE_DOCUMENT_TYPE,
  snapshotFingerprint,
} from "./shares";
import { createMemoryDocumentStore, previewDocumentRow } from "./test-store";

/**
 * D2: the review share is a row, not a signed URL.
 *
 * Fails on `675702f1`: the commit has no share type, no approval state and no fingerprint â€” `shares.ts`
 * did not exist. These cases are the P3 acceptance list: revocation is immediate, expiry is distinguishable
 * from a bad signature, and a republish makes an approval stale instead of silently keeping it.
 */

const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const ORG = "org-1";
const NOW = Date.parse("2026-12-05T12:00:00.000Z");

/** The share rows among the seeded preview rows — the table holds both, so a test must say which it means. */
function shareRows(store: ReturnType<typeof createMemoryDocumentStore>) {
  return store.rows.filter((row) => row.type === REVIEW_SHARE_DOCUMENT_TYPE);
}

describe("review share service", () => {
  afterEach(() => {
    delete process.env.PREVIEW_SESSION_SECRET;
  });

  function setup() {
    const store = createMemoryDocumentStore();
    store.rows.push(previewDocumentRow());
    const service = createReviewShareService(store, { now: () => NOW });
    const create = (overrides: { expiresInDays?: number; path?: string } = {}) =>
      service.create({
        orgId: ORG,
        createdBy: "editor-1",
        snapshotId: SNAPSHOT,
        audienceKey: "vip",
        locale: "fr",
        path: overrides.path ?? "/",
        expiresInDays: overrides.expiresInDays,
      });
    return { store, service, create };
  }

  it("creates a link whose row is the source of truth", async () => {
    const { store, create } = setup();
    const created = await create();
    expect(created.shareId).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(created.path).toBe("/");
    expect(shareRows(store)).toHaveLength(1);
    expect(shareRows(store)[0]).toMatchObject({
      orgId: ORG,
      type: REVIEW_SHARE_DOCUMENT_TYPE,
      key: created.shareId,
      status: "draft",
    });
    expect(shareRows(store)[0]?.data).toMatchObject({
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
      locale: "fr",
      decision: null,
      revokedAt: null,
    });
  });

  it("loads the share behind the token and reports pending", async () => {
    const { service, create } = setup();
    const created = await create();
    expect(await service.load(created.token)).toMatchObject({ kind: "ok" });
    expect(await service.status(created.token)).toMatchObject({
      shareId: created.shareId,
      state: "pending",
      stale: false,
      snapshotId: SNAPSHOT,
    });
  });

  it("records an approval with the fingerprint of what was approved", async () => {
    const { store, service, create } = setup();
    const created = await create();
    const result = await service.decide(created.token, "approved");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("unreachable");
    expect(result.status).toMatchObject({ state: "approved", stale: false, decision: "approved" });
    expect(shareRows(store)[0]?.data.approvalFingerprint).toBe(
      await snapshotFingerprint(store, ORG, SNAPSHOT),
    );
  });

  it("marks the approval stale when the snapshot is republished", async () => {
    const { store, service, create } = setup();
    const created = await create();
    await service.decide(created.token, "approved");
    expect((await service.status(created.token))?.stale).toBe(false);
    // A republish replaces the changeset's preview rows; the hash of the set changes with them.
    store.rows.push(
      previewDocumentRow({
        id: "preview-2",
        type: "content",
        key: "product",
        data: { title: "New" },
      }),
    );
    expect(await service.status(created.token)).toMatchObject({ state: "approved", stale: true });
  });

  it("exposes the snapshot's approval verdict for the promote guard", async () => {
    const { service, create } = setup();
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toBeNull();

    const created = await create();
    await service.decide(created.token, "changes_requested");
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toMatchObject({
      state: "changes_requested",
    });

    await service.decide(created.token, "approved");
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toMatchObject({
      state: "approved",
      stale: false,
    });

    // A different changeset has no approval; a revoked link's decision no longer governs anything.
    expect(
      await service.approvalForSnapshot(ORG, "11111111-1111-4111-8111-111111111111"),
    ).toBeNull();
    await service.revoke(created.token);
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toBeNull();
  });

  it("answers 410 for an expired link and 404 for a revoked one", async () => {
    const { store, create } = setup();
    const shortLived = await create({ expiresInDays: 1 });
    const later = createReviewShareService(store, { now: () => NOW + 2 * 86_400_000 });
    expect(await later.load(shortLived.token)).toMatchObject({ kind: "expired" });
    expect(await later.decide(shortLived.token, "approved")).toMatchObject({ kind: "expired" });

    const { service, create: createSecond } = setup();
    const revoked = await createSecond();
    await service.revoke(revoked.token);
    expect(await service.load(revoked.token)).toMatchObject({ kind: "revoked" });
    // Revocation is immediate: the decision cannot land after it.
    expect(await service.decide(revoked.token, "approved")).toMatchObject({ kind: "revoked" });
  });

  it("does not accept a token for an org whose row is gone", async () => {
    const { store, service, create } = setup();
    const created = await create();
    store.rows.length = 0;
    expect(await service.load(created.token)).toMatchObject({ kind: "missing" });
  });

  it("rejects a tampered token", async () => {
    const { service, create } = setup();
    const created = await create();
    const [body] = created.token.split(".");
    expect(await service.load(`${body}.forged`)).toMatchObject({ kind: "invalid" });
  });

  it("keeps the review target same-origin", () => {
    expect(normalizeSharePath("/products?page=2")).toBe("/products?page=2");
    expect(normalizeSharePath("https://evil.example/")).toBe("/");
    expect(normalizeSharePath("//evil.example/")).toBe("/");
    expect(normalizeSharePath("products")).toBe("/");
    expect(normalizeSharePath("/a\u0000b")).toBe("/");
  });
});
