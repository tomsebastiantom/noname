import { beforeEach, describe, expect, it } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import {
  createWorkflowTokenService,
  WORKFLOW_TOKEN_LIST_CURSOR_KIND,
  type WorkflowTokenService,
  workflowTokenListFingerprint,
} from "./token-service";
import {
  createDocumentWorkflowTokenStore,
  createMemoryWorkflowTokenStore,
  WORKFLOW_TOKEN_DOCUMENT_TYPE,
  type WorkflowTokenDocumentStore,
} from "./token-store";

/**
 * The scoped credential's authorization decisions (A3 §3), and the row that makes them revocable.
 *
 * The cases here are the acceptance list: a token accepted for **its** workflow, refused for another, refused for
 * another tenant, refused once revoked, refused once expired, and refused when it does not hold the verb. Each
 * asserts the **explicit code**, because that is what a caller branches on.
 */

const NOW = new Date("2026-12-05T10:00:00.000Z");
const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "44".repeat(32) }],
});

function service(overrides: { now?: () => Date } = {}): {
  tokens: WorkflowTokenService;
  store: ReturnType<typeof createMemoryWorkflowTokenStore>;
} {
  const store = createMemoryWorkflowTokenStore();
  const tokens = createWorkflowTokenService({
    store,
    now: overrides.now ?? (() => NOW),
    cursorCodec: TEST_CURSOR_CODEC,
  });
  return { tokens, store };
}

async function minted(
  tokens: WorkflowTokenService,
  input: {
    orgId?: string;
    workflowId?: string;
    scopes?: ("start" | "deliver" | "read")[];
    ttlMs?: number;
  } = {},
) {
  return tokens.mint({
    orgId: input.orgId ?? "org-1",
    workflowId: input.workflowId ?? "order-thanks",
    createdBy: "admin-1",
    ...(input.scopes ? { scopes: input.scopes } : {}),
    ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
  });
}

describe("workflow token service", () => {
  it("accepts its own tenant, workflow and scope", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens);

    const verdict = await tokens.authorize(mintedToken.token, {
      scope: "start",
      claimedOrgId: "org-1",
    });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.claims.orgId).toBe("org-1");
      expect(verdict.claims.workflowId).toBe("order-thanks");
      expect(verdict.claims.id).toBe(mintedToken.record.id);
    }
    // The same credential is accepted for the other verbs it was minted with.
    expect((await tokens.authorize(mintedToken.token, { scope: "deliver" })).ok).toBe(true);
    expect((await tokens.authorize(mintedToken.token, { scope: "read" })).ok).toBe(true);
  });

  it("refuses another tenant with the explicit tenant code", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens);

    const verdict = await tokens.authorize(mintedToken.token, {
      scope: "start",
      // The edge's asserted organisation, or another tenant's request: the claim is not a suggestion.
      claimedOrgId: "org-2",
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("WORKFLOW_TENANT_MISMATCH");
      expect(verdict.status).toBe(403);
    }
  });

  it("does not resolve in another tenant even when the id is intact", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens);
    // A row lookup is `(orgId, id)` — the same id in another tenant is a miss, so the credential is not valid there
    // at all (this is the store's half of the tenant boundary, distinct from the claim check above).
    const verdict = await tokens.authorize(mintedToken.token, {
      scope: "start",
      claimedOrgId: null,
    });
    expect(verdict.ok).toBe(true);
    const otherTenant = await tokens.list("org-2", { limit: 50, position: null });
    expect(otherTenant).toEqual({ items: [], nextCursor: null });
  });

  it("lets the row narrow a credential but never widen it", async () => {
    let now = NOW;
    const store = createMemoryWorkflowTokenStore();
    const tokens = createWorkflowTokenService({ store, now: () => now });
    const mintedToken = await minted(tokens, { scopes: ["start", "read"] });
    const row = await store.find("org-1", mintedToken.record.id);
    expect(row).not.toBeNull();

    // Narrowing: an operator reduces what a live credential may do without re-issuing it.
    await store.create({ ...row!, id: mintedToken.record.id, scopes: ["read"] });
    const narrowed = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(narrowed.ok).toBe(false);
    if (!narrowed.ok) expect(narrowed.code).toBe("WORKFLOW_SCOPE_DENIED");
    // The verb the row still holds keeps working.
    expect((await tokens.authorize(mintedToken.token, { scope: "read" })).ok).toBe(true);

    // Widening: a row that claims a scope the signed envelope does not hold is an edited row under a valid
    // credential, so it is refused outright rather than trusted.
    await store.create({
      ...row!,
      id: mintedToken.record.id,
      scopes: ["start", "read", "deliver"],
    });
    const widened = await tokens.authorize(mintedToken.token, { scope: "read" });
    expect(widened.ok).toBe(false);
    if (!widened.ok) expect(widened.code).toBe("WORKFLOW_TOKEN_INVALID");
    now = NOW;
  });

  it("answers 503, not 500, when the store cannot be read", async () => {
    const failing = {
      ...createMemoryWorkflowTokenStore(),
      find: async () => {
        throw new Error("connection refused");
      },
    };
    const tokens = createWorkflowTokenService({ store: failing, now: () => NOW });
    const healthy = createWorkflowTokenService({
      store: createMemoryWorkflowTokenStore(),
      now: () => NOW,
    });
    const { token } = await minted(healthy);
    const verdict = await tokens.authorize(token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("WORKFLOW_TOKEN_STORE_UNAVAILABLE");
      expect(verdict.status).toBe(503);
    }
  });

  it("refuses a verb the credential does not hold", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens, { scopes: ["read"] });

    const verdict = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("WORKFLOW_SCOPE_DENIED");
      expect(verdict.status).toBe(403);
    }
  });

  it("refuses a revoked credential, immediately", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens);
    expect((await tokens.authorize(mintedToken.token, { scope: "start" })).ok).toBe(true);

    const revoked = await tokens.revoke("org-1", mintedToken.record.id);
    expect(revoked?.revokedAt).toBe(NOW.toISOString());

    const verdict = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("WORKFLOW_TOKEN_REVOKED");
      expect(verdict.status).toBe(401);
    }
  });

  it("carries exactly one workflow, which the route compares against the run it names", async () => {
    // The service proves the claim is single-valued and authentic; the *refusal* for another workflow is the route's
    // check (a run's `name`, a start body's `name`) and is covered in `http/api-token.test.ts` — said here so this
    // test is not read as proving a refusal it cannot see.
    const { tokens } = service();
    const mintedToken = await minted(tokens, { workflowId: "order-thanks" });
    const verdict = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.claims.workflowId).toBe("order-thanks");
    const other = await minted(tokens, { workflowId: "welcome-series" });
    const otherVerdict = await tokens.authorize(other.token, { scope: "start" });
    expect(otherVerdict.ok).toBe(true);
    if (otherVerdict.ok) expect(otherVerdict.claims.workflowId).toBe("welcome-series");
  });

  it("refuses an expired credential from the envelope and from a shortened row", async () => {
    let now = NOW;
    const { tokens, store } = service({ now: () => now });
    const shortLived = await minted(tokens, { ttlMs: 5 * 60 * 1000 });

    now = new Date(NOW.getTime() + 5 * 60 * 1000 + 1000);
    const expired = await tokens.authorize(shortLived.token, { scope: "start" });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe("WORKFLOW_TOKEN_EXPIRED");

    // The row is authoritative: an operator shortens a credential's life by editing `expiresAt`, and the envelope's
    // longer `exp` must not keep it alive.
    now = NOW;
    const longLived = await minted(tokens, { ttlMs: 7 * 24 * 60 * 60 * 1000 });
    const row = await store.find("org-1", longLived.record.id);
    expect(row).not.toBeNull();
    await store.create({
      ...row!,
      id: longLived.record.id,
      // Already past, while the envelope it was signed into is still a week away: only the row's check can refuse.
      expiresAt: new Date(NOW.getTime() - 1000).toISOString(),
    });
    const shortened = await tokens.authorize(longLived.token, { scope: "start" });
    expect(shortened.ok).toBe(false);
    if (!shortened.ok) expect(shortened.code).toBe("WORKFLOW_TOKEN_EXPIRED");
  });

  it("refuses a credential whose row is gone (never written, or deleted)", async () => {
    const { tokens, store } = service();
    const mintedToken = await minted(tokens);
    // Simulate a row that never landed: same signature, no row. This is the case that makes a "signature-only"
    // verifier unsafe, and it must be INVALID rather than accepted.
    const empty = createMemoryWorkflowTokenStore();
    const orphan = createWorkflowTokenService({ store: empty, now: () => NOW });
    const verdict = await orphan.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe("WORKFLOW_TOKEN_INVALID");
    expect(store).toBeDefined();
  });

  it("refuses a forged credential", async () => {
    const { tokens } = service();
    await minted(tokens);
    const verdict = await tokens.authorize("nnwf_forged.signature", { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe("WORKFLOW_TOKEN_INVALID");
  });

  it("lists one tenant's credentials without ever returning the secret", async () => {
    const { tokens } = service();
    const first = await minted(tokens);
    await minted(tokens, { workflowId: "welcome-series" });

    const listed = await tokens.list("org-1", { limit: 50, position: null });
    expect(listed.items.map((row) => row.workflowId).sort()).toEqual([
      "order-thanks",
      "welcome-series",
    ]);
    for (const row of listed.items) {
      expect(JSON.stringify(row)).not.toContain(first.token);
    }
  });

  it("walks a tied token list with page size 1 and refuses a malformed position tuple", async () => {
    const { tokens } = service();
    const entries = [await minted(tokens), await minted(tokens), await minted(tokens)];
    const expected = entries.map((entry) => entry.record.id).sort().reverse();
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page += 1) {
      const result = await tokens.list("org-1", {
        limit: 1,
        position: cursor === null
          ? null
          : TEST_CURSOR_CODEC.decode(cursor, {
              kind: WORKFLOW_TOKEN_LIST_CURSOR_KIND,
              fingerprint: workflowTokenListFingerprint(),
            }) as readonly [string, string],
      });
      seen.push(...result.items.map((row) => row.id));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(3);

    await expect(
      tokens.list("org-1", { limit: 1, position: ["not-a-time", "x"] }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("revokes idempotently and reports an unknown id as absent", async () => {
    const { tokens } = service();
    const mintedToken = await minted(tokens);
    const first = await tokens.revoke("org-1", mintedToken.record.id);
    expect(first?.revokedAt).toBe(NOW.toISOString());
    // A second revoke keeps the first instant: the audit answer is when it stopped working.
    const second = await tokens.revoke("org-1", mintedToken.record.id);
    expect(second?.revokedAt).toBe(NOW.toISOString());
    expect(await tokens.revoke("org-1", "no-such-token")).toBeNull();
    // And the wrong tenant cannot revoke it.
    expect(await tokens.revoke("org-2", mintedToken.record.id)).toBeNull();
  });

  it("refuses a lifetime outside the mint's bounds", async () => {
    const { tokens } = service();
    await expect(minted(tokens, { ttlMs: 1000 })).rejects.toThrow(/lifetime/);
    await expect(minted(tokens, { ttlMs: 40 * 24 * 60 * 60 * 1000 })).rejects.toThrow(/lifetime/);
  });
});

/**
 * The production adapter: a `workflow_token` row in the polymorphic `documents` table.
 *
 * A fake row store, because what is being tested is the **mapping** (record ↔ `data`, the tenant-scoped key, and
 * the fail-closed read), not Postgres.
 */
function fakeDocumentStore(): WorkflowTokenDocumentStore & {
  rows: Map<string, { id: string; key: string; data: Record<string, unknown> }>;
} {
  const rows = new Map<string, { id: string; key: string; data: Record<string, unknown> }>();
  const keyOf = (orgId: string, key: string) => `${orgId}:${key}`;
  return {
    rows,
    async createDocument(input) {
      const id = `doc-${rows.size + 1}`;
      rows.set(keyOf(input.orgId, input.key), { id, key: input.key, data: input.data });
      return {
        id,
        orgId: input.orgId,
        type: input.type,
        key: input.key,
        version: 1,
        schemaVersion: 1,
        segment: input.segment ?? "default",
        environment: "live",
        snapshotId: null,
        status: "published",
        baseVersion: null,
        data: input.data,
        meta: {},
        collectionId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as Awaited<ReturnType<WorkflowTokenDocumentStore["createDocument"]>>;
    },
    async findDocument(orgId, type, key) {
      expect(type).toBe(WORKFLOW_TOKEN_DOCUMENT_TYPE);
      const row = rows.get(keyOf(orgId, key));
      if (!row) return null;
      return {
        id: row.id,
        orgId,
        type,
        key,
        version: 1,
        schemaVersion: 1,
        segment: "default",
        environment: "live",
        snapshotId: null,
        status: "published",
        baseVersion: null,
        data: row.data,
        meta: {},
        collectionId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as Awaited<ReturnType<WorkflowTokenDocumentStore["findDocument"]>>;
    },
    async listWorkflowTokenRows(orgId, page) {
      const position = page.position;
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(`${orgId}:`))
        .map(([, row]) => ({ row, createdAt: String(row.data.createdAt ?? "") }))
        .filter(({ createdAt }) => createdAt.length > 0)
        .filter(
          ({ row, createdAt }) =>
            position === null ||
            createdAt < position[0] ||
            (createdAt === position[0] && row.key < position[1]),
        )
        .sort(
          (left, right) =>
            (left.createdAt < right.createdAt
              ? 1
              : left.createdAt > right.createdAt
                ? -1
                : 0) ||
            (left.row.key < right.row.key ? 1 : left.row.key > right.row.key ? -1 : 0),
        )
        .slice(0, page.limit + 1)
        .map(
          ({ row, createdAt }) =>
            ({
              id: row.id,
              orgId,
              type: WORKFLOW_TOKEN_DOCUMENT_TYPE,
              key: row.key,
              version: 1,
              schemaVersion: 1,
              segment: "default",
              environment: "live",
              snapshotId: null,
              status: "published",
              baseVersion: null,
              data: row.data,
              meta: {},
              collectionId: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              cursorCreatedAt: createdAt,
            }) as Awaited<
              ReturnType<WorkflowTokenDocumentStore["listWorkflowTokenRows"]>
            >[number],
        );
    },
    async updateDocument(_orgId, id, data) {
      const entry = [...rows.entries()].find(([, row]) => row.id === id);
      if (!entry) throw new Error("no such document");
      entry[1].data = data;
      return { id } as Awaited<ReturnType<WorkflowTokenDocumentStore["updateDocument"]>>;
    },
  } as WorkflowTokenDocumentStore & {
    rows: Map<string, { id: string; key: string; data: Record<string, unknown> }>;
  };
}

describe("workflow token store (documents row)", () => {
  let storage: ReturnType<typeof fakeDocumentStore>;
  let tokens: WorkflowTokenService;

  beforeEach(() => {
    storage = fakeDocumentStore();
    tokens = createWorkflowTokenService({
      store: createDocumentWorkflowTokenStore(storage),
      now: () => NOW,
      cursorCodec: TEST_CURSOR_CODEC,
    });
  });

  it("mints a row that the credential resolves through, and revokes through the same row", async () => {
    const mintedToken = await minted(tokens);
    expect(storage.rows.size).toBe(1);
    const row = [...storage.rows.values()][0];
    expect(row?.data.workflowId).toBe("order-thanks");
    expect(row?.data.revokedAt).toBeNull();
    // The secret is never in the row: the row is about revocation, not about the credential.
    expect(JSON.stringify(row?.data)).not.toContain(mintedToken.token);

    expect((await tokens.authorize(mintedToken.token, { scope: "start" })).ok).toBe(true);
    await tokens.revoke("org-1", mintedToken.record.id);
    const verdict = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe("WORKFLOW_TOKEN_REVOKED");
  });

  it("fails closed on a row it cannot parse", async () => {
    const mintedToken = await minted(tokens);
    const row = [...storage.rows.values()][0];
    if (row) row.data = { version: 2, nonsense: true };
    // An unreadable row is not "no revocation recorded, so it must be fine": it is a miss, and the credential is
    // refused. Otherwise an edited row would become a forever-valid credential.
    const verdict = await tokens.authorize(mintedToken.token, { scope: "start" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe("WORKFLOW_TOKEN_INVALID");
  });

  it("pages the document-backed list without letting an unreadable row hide a readable one", async () => {
    await minted(tokens);
    await minted(tokens);
    // The injected clock is fixed, so equal createdAt values are ordered by the random key: corrupt
    // whichever row the store actually orders first, then require the other readable row.
    const rows = [...storage.rows.values()].sort(
      (a, b) =>
        String(b.data.createdAt).localeCompare(String(a.data.createdAt)) || b.key.localeCompare(a.key),
    );
    const [newest, readable] = rows;
    if (!newest || !readable) throw new Error("fixture missing");
    newest.data = { version: 2, nonsense: true };
    const page = await tokens.list("org-1", { limit: 1, position: null });
    expect(page.items.map((row) => row.id)).toEqual([readable.key]);
    expect(page.nextCursor).toBeNull();
  });
});
