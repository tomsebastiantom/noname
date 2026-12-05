import { describe, expect, it } from "vitest";
import { createReviewShareService, normalizeSharePath, REVIEW_SHARE_DOCUMENT_TYPE } from "./shares";
import { createMemoryDocumentStore, previewDocumentRow, snapshotRow } from "./test-helpers";

/**
 * D2: the review share is a row, not a signed URL.
 *
 * Fails on `675702f1`: the commit has no share type, no approval state and no fingerprint — `shares.ts`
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
    store.snapshots.push(snapshotRow());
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
    expect(shareRows(store)[0]?.data.approvalFingerprint).toBeTruthy();
  });

  it("marks the approval stale when the snapshot is republished", async () => {
    const { store, service, create } = setup();
    const created = await create();
    await service.decide(created.token, "approved");
    expect((await service.status(created.token))?.stale).toBe(false);
    // A republish upserts the changeset's preview rows; the hash of the set changes with them.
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

  it("exposes the snapshot's verdict for the promote guard, decision and staleness apart", async () => {
    const { service, create } = setup();
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toBeNull();

    const created = await create();
    await service.decide(created.token, "changes_requested");
    // A decision is a fact even when it is not an approval: the caller must branch on `decision` too.
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toMatchObject({
      decision: "changes_requested",
      stale: false,
    });

    await service.decide(created.token, "approved");
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toMatchObject({
      decision: "approved",
      stale: false,
    });

    // A different changeset has no approval; a revoked link's decision no longer governs anything.
    expect(
      await service.approvalForSnapshot(ORG, "11111111-1111-4111-8111-111111111111"),
    ).toBeNull();
    await service.revoke(ORG, created.shareId);
    expect(await service.approvalForSnapshot(ORG, SNAPSHOT)).toBeNull();
  });

  it("keeps an expired link's decision governing: expiry ends access, not the review", async () => {
    const { store, create } = setup();
    const created = await create({ expiresInDays: 1 });
    const before = createReviewShareService(store, { now: () => NOW });
    await before.decide(created.token, "approved");
    const later = createReviewShareService(store, { now: () => NOW + 2 * 86_400_000 });
    expect(await later.load(created.token)).toMatchObject({ kind: "expired" });
    expect(await later.approvalForSnapshot(ORG, SNAPSHOT)).toMatchObject({
      decision: "approved",
    });
  });

  it("answers 410 for an expired link and 404 for a revoked one", async () => {
    const { store, create } = setup();
    const shortLived = await create({ expiresInDays: 1 });
    const later = createReviewShareService(store, { now: () => NOW + 2 * 86_400_000 });
    expect(await later.load(shortLived.token)).toMatchObject({ kind: "expired" });
    expect(await later.decide(shortLived.token, "approved")).toMatchObject({ kind: "expired" });

    const { service, create: createSecond } = setup();
    const revoked = await createSecond();
    await service.revoke(ORG, revoked.shareId);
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

  it("fails closed on a row whose stored shape is wrong, including an unparseable expiry", async () => {
    // `documents.data` is free-form JSON: an older build, a manual edit or a bug must not produce a link
    // that never expires.
    const { store, service, create } = setup();
    const created = await create();
    const row = shareRows(store)[0];
    if (!row) throw new Error("share row missing");
    row.data = { ...row.data, expiresAt: "not-a-date" };
    expect(await service.load(created.token)).toMatchObject({ kind: "missing" });
  });

  it("keeps the review target same-origin", () => {
    expect(normalizeSharePath("/products?page=2")).toBe("/products?page=2");
    expect(normalizeSharePath("https://evil.example/")).toBe("/");
    expect(normalizeSharePath("//evil.example/")).toBe("/");
    expect(normalizeSharePath("/\\evil.example")).toBe("/");
    expect(normalizeSharePath("/\\\\evil.example")).toBe("/");
    expect(normalizeSharePath("products")).toBe("/");
    expect(normalizeSharePath("/a\u0000b")).toBe("/");
    // A legitimate absolute path survives, including its query and hash.
    expect(normalizeSharePath("/collections/all?sort=new#top")).toBe(
      "/collections/all?sort=new#top",
    );
    // Preview overrides do not: the share's signed context is authoritative, and an anonymous reviewer
    // asking for `?previewAudience=` would get a 403.
    expect(normalizeSharePath("/?edit=true&previewAudience=vip&locale=fr&page=2")).toBe("/?page=2");
    expect(normalizeSharePath("/products?previewAudience=vip")).toBe("/products");
  });
});
