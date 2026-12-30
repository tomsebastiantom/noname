import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import { createInMemoryFlagStorage } from "../../adapters/mock";
import { createFlagService } from "../../service";
import { registerFlagCrudRoutes } from "./crud";

const { denyUnless } = vi.hoisted(() => ({ denyUnless: vi.fn() }));
vi.mock("../../../auth/http/middleware", () => ({ denyUnless }));

const codec = createCursorCodec({
  keys: [{ version: "test", secret: "s".repeat(32) }],
});

function app() {
  const storage = createInMemoryFlagStorage();
  const service = createFlagService(storage, { cursorCodec: codec });
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerFlagCrudRoutes(routes, { service, cursorCodec: codec });
  routes.onError((error, c) =>
    error instanceof DomainError
      ? c.json({ code: error.code, error: error.message }, error.httpStatus)
      : c.json({ code: "UNEXPECTED" }, 500),
  );
  return { routes, storage };
}

async function payload(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(() => {
  denyUnless.mockReset();
  denyUnless.mockResolvedValue(undefined);
});

describe("flags cursor pagination", () => {
  it("walks the tenant flag list by key with an opaque prefix cursor", async () => {
    const { routes } = app();
    for (const key of ["c", "a", "b"]) {
      const created = await routes.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, type: "boolean", defaultValue: true }),
      });
      expect(created.status).toBe(201);
    }

    const first = await routes.request("/?limit=1");
    const page1 = await payload(first);
    expect(first.status).toBe(200);
    const cursor1 = (page1.data as { nextCursor: string }).nextCursor;
    expect(cursor1).toMatch(/^pc1\.test\./);

    const second = await routes.request(`/?limit=1&cursor=${encodeURIComponent(cursor1)}`);
    const page2 = await payload(second);
    expect((page2.data as { items: { key: string }[] }).items.map((row) => row.key)).toEqual(["b"]);
    expect(second.status).toBe(200);
  });

  it("rejects legacy offsets, bad limits and cursors from another query", async () => {
    const { routes } = app();
    await routes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "a", type: "boolean", defaultValue: true }),
    });

    expect((await payload(await routes.request("/?offset=1"))).code).toBe("VALIDATION_ERROR");
    expect((await payload(await routes.request("/?limit=0"))).code).toBe("INVALID_PAGE_LIMIT");
    expect((await payload(await routes.request("/?cursor=bad"))).code).toBe("INVALID_CURSOR");

    const active = await payload(await routes.request("/?status=active&limit=1"));
    const cursor = (active.data as { nextCursor: string }).nextCursor;
    const wrongQuery = await routes.request(
      `/?status=inactive&limit=1&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(wrongQuery.status).toBe(400);
    expect((await payload(wrongQuery)).code).toBe("INVALID_CURSOR");
  });

  it("walks the public serving list with its own cursor binding", async () => {
    const { routes } = app();
    for (const key of ["a", "b"]) {
      const created = await routes.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, type: "boolean", defaultValue: true }),
      });
      expect(created.status).toBe(201);
    }

    const first = await routes.request("/public?limit=1");
    expect(first.status).toBe(200);
    const firstData = (await payload(first)).data as {
      items: { key: string }[];
      nextCursor: string | null;
    };
    expect(firstData.items.map((row) => row.key)).toEqual(["a"]);
    expect(firstData.nextCursor).not.toBeNull();

    const second = await routes.request(
      `/public?limit=1&cursor=${encodeURIComponent(firstData.nextCursor ?? "")}`,
    );
    expect(second.status).toBe(200);
    const secondData = (await payload(second)).data as {
      items: { key: string }[];
      nextCursor: string | null;
    };
    expect(secondData.items.map((row) => row.key)).toEqual(["b"]);
    expect(secondData.nextCursor).toBeNull();
  });

  it("paginates evaluation history newest first with a composite position", async () => {
    const { routes, storage } = app();
    const base = {
      orgId: "org-1",
      value: true,
      matchedRule: null,
      reason: "default",
      schemaId: null,
      variantId: null,
      subjectKind: "account" as const,
    };
    const created = await routes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "a", type: "boolean", defaultValue: true }),
    });
    const id = ((await payload(created)).data as { id: string }).id;
    await storage.recordEvaluations([
      { ...base, id: "e1", flagId: id, evaluatedAt: new Date("2026-11-30T10:00:00.001Z") } as never,
      { ...base, id: "e2", flagId: id, evaluatedAt: new Date("2026-11-30T10:00:00.002Z") } as never,
    ]);

    const first = await payload(await routes.request(`/${id}/evaluations?limit=1`));
    const firstData = first.data as {
      items: { evaluatedAt: string }[];
      nextCursor: string | null;
    };
    expect(firstData.items.map((row) => row.evaluatedAt)).toEqual(["2026-11-30T10:00:00.002Z"]);
    expect(firstData.nextCursor).not.toBeNull();

    const second = await payload(
      await routes.request(
        `/${id}/evaluations?limit=1&cursor=${encodeURIComponent(firstData.nextCursor ?? "")}`,
      ),
    );
    expect(
      (second.data as { items: { evaluatedAt: string }[] }).items.map((row) => row.evaluatedAt),
    ).toEqual(["2026-11-30T10:00:00.001Z"]);
  });
});
