import { describe, expect, it, vi } from "vitest";
import { createKetoAuthorizationAdapter } from "../adapters/keto/authorization";
import { scopedId, slugOrThrow } from "./helpers";

/**
 * `SRV-ID-02` regression: two organisations with the same collection slug must not share a Keto object.
 *
 * The flaw was structural — tuple ids were tenant-local slugs, so `products` in org A and `products` in org B were the same Keto object and a team
 * binding in one granted on the other. These tests pin both halves of the fix: the ids the scope layer builds are org-scoped, and the adapter
 * refuses an unscoped slug-keyed id rather than writing a tuple that would collide.
 */
describe("tenant isolation of Keto tuples", () => {
  it("scopes the same slug differently for two organisations", () => {
    expect(scopedId("org-a", "products")).toBe("org-a:products");
    expect(scopedId("org-b", "products")).toBe("org-b:products");
    expect(scopedId("org-a", "products")).not.toBe(scopedId("org-b", "products"));
  });

  it("is idempotent, so the rewrite and the request path agree", () => {
    expect(scopedId("org-a", "org-a:products")).toBe("org-a:products");
  });

  it("rejects a slug that already carries another organization's prefix", () => {
    expect(() => scopedId("org-a", "org-b:products")).toThrow(/different organization/);
    expect(() => slugOrThrow("org-b:products", "slug")).toThrow(/may not contain/);
  });

  it("writes a grant for org A that org B's tuple does not satisfy", async () => {
    const written: { namespace: string; object: string; subject_id?: string }[] = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.body) written.push(JSON.parse(String(init.body)));
      return { ok: true, text: async () => "" } as unknown as Response;
    }) as unknown as typeof fetch;

    const authz = createKetoAuthorizationAdapter({
      readUrl: "http://keto-read",
      writeUrl: "http://keto-write",
      fetchImpl,
    });

    await authz.grant({
      namespace: "Collection",
      objectId: scopedId("org-a", "products"),
      relation: "editors",
      subject: { type: "Team", id: scopedId("org-a", "marketing") },
    });
    await authz.grant({
      namespace: "Collection",
      objectId: scopedId("org-b", "products"),
      relation: "editors",
      subject: { type: "Team", id: scopedId("org-b", "marketing") },
    });

    expect(written.map((tuple) => tuple.object)).toEqual(["org-a:products", "org-b:products"]);
    // Nothing wrote the bare slug, which is what used to collide.
    expect(written.some((tuple) => tuple.object === "products")).toBe(false);
  });

  it("refuses an unscoped Collection tuple instead of writing it", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      text: async () => "",
    })) as unknown as typeof fetch;
    const authz = createKetoAuthorizationAdapter({
      readUrl: "http://keto-read",
      writeUrl: "http://keto-write",
      fetchImpl,
    });

    await expect(
      authz.grant({
        namespace: "Collection",
        objectId: "products",
        relation: "editors",
        subject: { type: "User", id: "user-1" },
      }),
    ).rejects.toThrow(/org-scoped/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an unscoped Collection check instead of reading a bare object", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ allowed: true }),
    })) as unknown as typeof fetch;
    const authz = createKetoAuthorizationAdapter({
      readUrl: "http://keto-read",
      writeUrl: "http://keto-write",
      fetchImpl,
    });

    await expect(
      authz.check({
        namespace: "Collection",
        objectId: "products",
        permission: "edit",
        subject: { type: "User", id: "user-1" },
      }),
    ).rejects.toThrow(/org-scoped/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an unscoped Team/Collection subject instead of writing it", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      text: async () => "",
    })) as unknown as typeof fetch;
    const authz = createKetoAuthorizationAdapter({
      readUrl: "http://keto-read",
      writeUrl: "http://keto-write",
      fetchImpl,
    });

    await expect(
      authz.grant({
        namespace: "Collection",
        objectId: "org-a:products",
        relation: "editors",
        subject: { type: "Team", id: "marketing" },
      }),
    ).rejects.toThrow(/org-scoped/);
    await expect(
      authz.grant({
        namespace: "Collection",
        objectId: "org-a:products",
        relation: "parents",
        subject: { type: "Collection", id: "marketing" },
      }),
    ).rejects.toThrow(/org-scoped/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an unscoped Document tuple, so every namespace has one id shape", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      text: async () => "",
    })) as unknown as typeof fetch;
    const authz = createKetoAuthorizationAdapter({
      readUrl: "http://keto-read",
      writeUrl: "http://keto-write",
      fetchImpl,
    });

    // A UUID is globally unique, but a second id shape would be invisible to scoped reads — the decision keeps one shape everywhere.
    await expect(
      authz.grant({
        namespace: "Document",
        objectId: "8f14e45f-ceea-467a-9a3b-1f0a1a2b3c4d",
        relation: "editors",
        subject: { type: "User", id: "user-bob" },
      }),
    ).rejects.toThrow(/org-scoped/);
  });
});
