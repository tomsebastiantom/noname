import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import { createInMemoryFlagStorage } from "../../adapters/mock";
import type { FlagDTO, FlagStorage } from "../../ports";
import { createFlagService } from "../../service";
import { registerFlagCrudRoutes } from "./crud";

const { denyUnless } = vi.hoisted(() => ({ denyUnless: vi.fn() }));
vi.mock("../../../auth/http/middleware", () => ({ denyUnless }));

const codec = createCursorCodec({
  keys: [{ version: "test", secret: "s".repeat(32) }],
});

function makeApp(storage: FlagStorage, orgId: string) {
  const service = createFlagService(storage, { cursorCodec: codec });
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, orgId);
    await next();
  });
  registerFlagCrudRoutes(routes, { service, cursorCodec: codec });
  routes.onError((error, c) =>
    error instanceof DomainError
      ? c.json({ code: error.code, error: error.message }, error.httpStatus)
      : c.json({ code: "UNEXPECTED" }, 500),
  );
  return routes;
}

async function payload(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

async function createFlag(
  storage: FlagStorage,
  orgId: string,
  key: string,
  overrides: Partial<Pick<FlagDTO, "type" | "status" | "description" | "schemaId">> = {},
): Promise<FlagDTO> {
  const created = await storage.create(orgId, {
    key,
    type: overrides.type ?? "boolean",
    description: overrides.description ?? `Flag ${key}`,
    defaultValue: false,
    offValue: false,
    targeting: [],
    schemaId: overrides.schemaId ?? null,
  });
  return overrides.status
    ? storage.update(orgId, created.id, { status: overrides.status })
    : created;
}

async function seedMany(storage: FlagStorage, orgId: string, count: number): Promise<string[]> {
  const keys: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const key = `flag_${String(index).padStart(4, "0")}`;
    keys.push(key);
    await createFlag(storage, orgId, key);
  }
  return keys;
}

beforeEach(() => {
  denyUnless.mockReset();
  denyUnless.mockResolvedValue(undefined);
});

describe("flags list/count at scale", () => {
  it("gates both list and count with the same flags:write permission", async () => {
    const storage = createInMemoryFlagStorage();
    const routes = makeApp(storage, "org-1");

    expect((await routes.request("/")).status).toBe(200);
    expect((await routes.request("/count")).status).toBe(200);
    expect(denyUnless).toHaveBeenNthCalledWith(1, expect.anything(), PERMISSIONS.FLAGS_WRITE);
    expect(denyUnless).toHaveBeenNthCalledWith(2, expect.anything(), PERMISSIONS.FLAGS_WRITE);
  });

  it("walks 1,050 flags exactly once in key order, with count and bounded default/cap pages", async () => {
    const storage = createInMemoryFlagStorage();
    const keys = await seedMany(storage, "org-1", 1050);
    const routes = makeApp(storage, "org-1");

    const defaultPage = await payload(await routes.request("/"));
    expect((defaultPage.data as { items: unknown[] }).items).toHaveLength(50);

    const capped = await payload(await routes.request("/?limit=9999"));
    expect((capped.data as { items: unknown[] }).items).toHaveLength(200);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await routes.request(
        `/?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(response.status).toBe(200);
      const page = await payload(response);
      const data = page.data as { items: { key: string }[]; nextCursor: string | null };
      seen.push(...data.items.map((row) => row.key));
      cursor = data.nextCursor;
    } while (cursor);

    expect(seen).toEqual(keys);
    expect(new Set(seen).size).toBe(1050);

    const count = await payload(await routes.request("/count"));
    expect(count.data).toEqual({ total: 1050 });
  });

  it("counts and lists the same search, status, type and scope filters", async () => {
    const storage = createInMemoryFlagStorage();
    const schemaId = "00000000-0000-4000-8000-000000000001";
    await createFlag(storage, "org-1", "alpha_checkout", {
      description: "Alpha rollout",
      schemaId,
    });
    await createFlag(storage, "org-1", "beta", {
      description: "ALPHA description",
      type: "multivariate",
      status: "inactive",
    });
    await createFlag(storage, "org-1", "literal_50", {
      description: "50% of_matches\\here",
      type: "percentage",
    });
    await createFlag(storage, "org-1", "gamma", { description: "Gamma" });
    const routes = makeApp(storage, "org-1");

    const alphaList = await payload(await routes.request("/?q=ALPHA"));
    expect((alphaList.data as { items: { key: string }[] }).items.map((row) => row.key)).toEqual([
      "alpha_checkout",
      "beta",
    ]);
    expect((await payload(await routes.request("/count?q=ALPHA"))).data).toEqual({ total: 2 });

    const combined = await payload(
      await routes.request("/?q=alpha&status=inactive&type=multivariate"),
    );
    expect((combined.data as { items: { key: string }[] }).items.map((row) => row.key)).toEqual([
      "beta",
    ]);
    expect(
      (await payload(await routes.request("/count?q=alpha&status=inactive&type=multivariate")))
        .data,
    ).toEqual({ total: 1 });

    const literal = await payload(await routes.request("/?q=50%25"));
    expect((literal.data as { items: { key: string }[] }).items.map((row) => row.key)).toEqual([
      "literal_50",
    ]);
    expect(
      (await payload(await routes.request("/?q=of_matches%5Chere"))).data as {
        items: { key: string }[];
      },
    ).toMatchObject({ items: [{ key: "literal_50" }] });

    const scoped = await payload(await routes.request(`/?schemaId=${schemaId}`));
    expect((scoped.data as { items: { key: string }[] }).items.map((row) => row.key)).toEqual([
      "alpha_checkout",
    ]);
    const unscoped = await payload(await routes.request("/count?schemaId="));
    expect(unscoped.data).toEqual({ total: 3 });

    expect((await payload(await routes.request("/count?q=%20%20%20"))).data).toEqual({
      total: 4,
    });
  });

  it("rejects a cursor from another q/filter and malformed list/count queries", async () => {
    const storage = createInMemoryFlagStorage();
    await createFlag(storage, "org-1", "alpha_one", { description: "alpha" });
    await createFlag(storage, "org-1", "alpha_two", { description: "alpha" });
    await createFlag(storage, "org-1", "beta", { description: "beta" });
    const routes = makeApp(storage, "org-1");

    const first = await payload(await routes.request("/?q=alpha&limit=1"));
    const cursor = (first.data as { nextCursor: string | null }).nextCursor;
    expect(cursor).not.toBeNull();
    const wrongQ = await routes.request(
      `/?q=beta&limit=1&cursor=${encodeURIComponent(cursor ?? "")}`,
    );
    expect(wrongQ.status).toBe(400);
    expect((await payload(wrongQ)).code).toBe("INVALID_CURSOR");

    const unfiltered = await payload(await routes.request("/?limit=1"));
    const unfilteredCursor = (unfiltered.data as { nextCursor: string | null }).nextCursor;
    const blankQuery = await routes.request(
      `/?limit=1&q=%20%20%20&cursor=${encodeURIComponent(unfilteredCursor ?? "")}`,
    );
    expect(blankQuery.status).toBe(200);

    for (const query of [
      "?schemaId=not-a-uuid",
      `?q=${"a".repeat(101)}`,
      "?limit=0",
      "?limit=-1",
      "?limit=1.5",
      "?limit=abc",
      "?offset=1",
    ]) {
      const response = await routes.request(`/${query}`);
      expect(response.status, query).toBe(400);
    }
    expect((await routes.request("/count?q=not-a-uuid-schema&schemaId=bad")).status).toBe(400);
    expect((await routes.request(`/count?q=${"a".repeat(101)}`)).status).toBe(400);
    expect((await routes.request("/count?limit=50")).status).toBe(400);
  });

  it("keeps rows and counts inside each tenant", async () => {
    const storage = createInMemoryFlagStorage();
    await seedMany(storage, "org-1", 5);
    for (let index = 0; index < 7; index += 1) {
      await createFlag(storage, "org-2", `other_${index}`, { description: "shared match" });
    }
    const first = makeApp(storage, "org-1");
    const second = makeApp(storage, "org-2");

    expect((await payload(await first.request("/count"))).data).toEqual({ total: 5 });
    expect((await payload(await second.request("/count"))).data).toEqual({ total: 7 });
    expect(
      (await payload(await first.request("/?q=shared"))).data as { items: unknown[] },
    ).toMatchObject({ items: [] });
    expect((await payload(await first.request("/count?q=shared"))).data).toEqual({ total: 0 });
    expect((await payload(await second.request("/count?q=shared"))).data).toEqual({ total: 7 });
  });
});
