import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { createZitadelProvisioner, isAlreadyExists } from "./zitadel";

vi.mock("../../../../kernel/auth/zitadel/management", () => ({
  connectRequest: vi.fn(),
}));

import { connectRequest } from "../../../../kernel/auth/zitadel/management";

const connectMock = vi.mocked(connectRequest);
const ISSUER = "http://zitadel.test";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * SRV-ID-08: provisioning classified a retry by matching the error's **prose** — `/already exists|409|Conflict/i` — so a wording change in ZITADEL, or a tenant name
 * containing "conflict", reclassified a real failure as success. The status and ZITADEL's gRPC code are carried as data now, and this predicate reads only those.
 */
const errorWith = (details: unknown) => Object.assign(new Error("boom"), { details });

describe("isAlreadyExists", () => {
  it("treats HTTP 409 as already-exists", () => {
    expect(isAlreadyExists(errorWith({ status: 409 }))).toBe(true);
  });

  it("treats ZITADEL's gRPC code 6 as already-exists, whatever the HTTP status", () => {
    // Some management endpoints report Already Exists as a 400 with code 6 in the body.
    expect(isAlreadyExists(errorWith({ status: 400, code: 6 }))).toBe(true);
  });

  it("does not classify by prose any more", () => {
    // The old behaviour would have said true here. A tenant named "Conflict Ltd" must not make a failure look like success.
    const cause = Object.assign(new Error("org Conflict Ltd already exists"), {
      details: { status: 500 },
    });
    expect(isAlreadyExists(cause)).toBe(false);
  });

  it("is false for anything that is not a classified adaptor error", () => {
    expect(isAlreadyExists(new Error("already exists"))).toBe(false);
    expect(isAlreadyExists(null)).toBe(false);
    expect(isAlreadyExists({ details: {} })).toBe(false);
  });
});

/**
 * `ensureOrg` races the request thread's own org creation: ZITADEL's org search is eventually
 * consistent, so the first search can miss the org the request thread just created and the create
 * then answers Already Exists. The live walk saw exactly that (attempts=2, identity failed on the
 * first run). The adapter must re-search briefly and return the existing org as `created:false` —
 * never retry the create, and never report `${created:true}` (compensation would retire a live org).
 */
describe("createZitadelProvisioner.ensureOrg", () => {
  const SEARCH = `${ISSUER}/v2/organizations/_search`;
  const CREATE = `${ISSUER}/v2/organizations`;

  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  function searchResult(rows: Array<{ id: string; name: string }>) {
    return jsonResponse({ result: rows });
  }

  it("on a create conflict, re-searches and returns the existing org as created:false", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(searchResult([])) // initial search: index has not caught up
      .mockResolvedValueOnce(jsonResponse({ code: 6, message: "Org already exists" }, 409))
      .mockResolvedValueOnce(searchResult([])) // first retry: still lagging
      .mockResolvedValueOnce(searchResult([{ id: "org-existing", name: "acme" }]));
    vi.stubGlobal("fetch", fetchMock);

    const provisioner = createZitadelProvisioner({ orgConflictRetryMs: 0 });
    const outcome = await provisioner.ensureOrg("acme");

    expect(outcome).toEqual({ orgId: "org-existing", created: false });
    // One create attempt only — the org already exists; the retry is a search, not a second create.
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toEqual([SEARCH, CREATE, SEARCH, SEARCH]);
  });

  it("rethrows the conflict when the org never becomes searchable", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === CREATE) {
        return jsonResponse({ code: 6, message: "Org already exists" }, 409);
      }
      return searchResult([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const provisioner = createZitadelProvisioner({
      orgConflictRetries: 5,
      orgConflictRetryMs: 0,
    });
    await expect(provisioner.ensureOrg("ghost-org")).rejects.toMatchObject({ httpStatus: 503 });

    const searches = fetchMock.mock.calls.filter(([input]) => String(input) === SEARCH).length;
    const creates = fetchMock.mock.calls.filter(([input]) => String(input) === CREATE).length;
    expect(creates).toBe(1);
    expect(searches).toBe(1 + 5);
  });

  it("does not retry a create failure that is not an already-exists conflict", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(searchResult([]))
      .mockResolvedValueOnce(jsonResponse({ message: "boom" }, 500));
    vi.stubGlobal("fetch", fetchMock);

    const provisioner = createZitadelProvisioner({ orgConflictRetries: 5, orgConflictRetryMs: 0 });
    await expect(provisioner.ensureOrg("acme")).rejects.toMatchObject({ httpStatus: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns a found org without creating it", async () => {
    const fetchMock = vi.fn(async () => searchResult([{ id: "org-found", name: "acme" }]));
    vi.stubGlobal("fetch", fetchMock);

    const provisioner = createZitadelProvisioner({ orgConflictRetryMs: 0 });
    await expect(provisioner.ensureOrg("acme")).resolves.toEqual({
      orgId: "org-found",
      created: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * Loopback stub ZITADEL (a real HTTP server on 127.0.0.1, no external IdP): the adapter's retry path
 * is exercised through the real `fetch` → `call` → status/code classification, not a mocked fetch.
 * The stub's search index lags its create exactly like the live walk: the first search misses the
 * org the request thread already created, the create answers gRPC Already-Exists (code 6), and the
 * re-search then finds it.
 */
describe("createZitadelProvisioner.ensureOrg against a local stub ZITADEL over HTTP", () => {
  beforeEach(() => {
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });
  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
  });

  it("re-searches after a real HTTP 409 and returns the existing org as created:false", async () => {
    let searches = 0;
    let creates = 0;
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        response.setHeader("content-type", "application/json");
        if (request.url === "/v2/organizations/_search") {
          searches += 1;
          // Search index catches up only after the create attempt.
          response.statusCode = 200;
          response.end(
            JSON.stringify({
              result: creates > 0 ? [{ id: "org-stub", name: "stub-tenant" }] : [],
            }),
          );
          return;
        }
        if (request.url === "/v2/organizations" && request.method === "POST") {
          creates += 1;
          response.statusCode = 409;
          response.end(JSON.stringify({ code: 6, message: "Organisation already exists" }));
          return;
        }
        response.statusCode = 500;
        response.end(
          JSON.stringify({
            message: `unexpected request ${request.method} ${request.url} ${body}`,
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    process.env.ZITADEL_ISSUER = `http://127.0.0.1:${port}`;
    try {
      const provisioner = createZitadelProvisioner({
        orgConflictRetries: 5,
        orgConflictRetryMs: 10,
      });
      await expect(provisioner.ensureOrg("stub-tenant")).resolves.toEqual({
        orgId: "org-stub",
        created: false,
      });
      expect(searches).toBe(2);
      expect(creates).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

/**
 * B1/D3 grant maintenance (RFC §7.2): the tenant project grant is searched before it is written, created
 * only when absent, and **union-updated** when present — an existing narrow grant (`["eval_reader"]`) is
 * expanded without dropping a role and without a second create. The read-back stays bounded; the grant
 * search index lags both creates and updates.
 */
describe("createZitadelProvisioner.ensureProjectGrant", () => {
  const SEARCH = `${ISSUER}/management/v1/projects/test-project/grants/_search`;
  const GRANT = `${ISSUER}/management/v1/projects/test-project/grants`;
  const ROLES = `${ISSUER}/management/v1/projects/test-project/roles`;
  const ROLE_KEYS = ["admin", "editor", "eval_reader"] as const;

  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  type GrantRow = {
    grantId?: string;
    grantedOrgId?: string;
    grantedRoleKeys?: readonly string[];
  };

  function grantServer(options: {
    /** One entry per grants/_search call; the last entry repeats once exhausted. */
    search: GrantRow[][];
    /** `details.totalResult` per grants/_search call; the last repeats. */
    totals?: Array<string | undefined>;
    roleAlreadyExists?: boolean;
    roleFailure?: boolean;
    createAlreadyExists?: boolean;
    /** One status per grants/_search call; the last repeats. */
    searchStatuses?: number[];
  }) {
    let searches = 0;
    let creates = 0;
    const callOrder: string[] = [];
    const searchBodies: Array<Record<string, unknown>> = [];
    const roleBodies: Array<Record<string, unknown>> = [];
    const createBodies: Array<Record<string, unknown>> = [];
    const putBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      if (url === ROLES && method === "POST") {
        roleBodies.push(body);
        if (options.roleFailure) return jsonResponse({ message: "role create failed" }, 500);
        return options.roleAlreadyExists
          ? jsonResponse({ code: 6, message: "Role already exists" }, 409)
          : jsonResponse({}, 200);
      }
      if (url === GRANT && method === "POST") {
        creates += 1;
        callOrder.push("create");
        createBodies.push(body);
        return options.createAlreadyExists
          ? jsonResponse({ code: 6, message: "Grant already exists" }, 409)
          : jsonResponse({}, 200);
      }
      if (url.startsWith(`${GRANT}/`) && method === "PUT") {
        callOrder.push("update");
        putBodies.push({ url, body });
        return jsonResponse({}, 200);
      }
      if (url === SEARCH && method === "POST") {
        callOrder.push("search");
        searchBodies.push(body);
        const status =
          options.searchStatuses?.[Math.min(searches, options.searchStatuses.length - 1)];
        const result = options.search[Math.min(searches, options.search.length - 1)] ?? [];
        const total = options.totals?.[Math.min(searches, options.totals.length - 1)];
        searches += 1;
        return jsonResponse(
          { result, ...(total === undefined ? {} : { details: { totalResult: total } }) },
          status ?? 200,
        );
      }
      return jsonResponse({ message: `unexpected ${method} ${url}` }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      fetchMock,
      callOrder,
      searchBodies,
      roleBodies,
      createBodies,
      putBodies,
      searches: () => searches,
      creates: () => creates,
      puts: () => putBodies.length,
    };
  }

  it("searches before creating a fresh grant, creates it once with every requested role, and reads it back", async () => {
    const api = grantServer({
      search: [[], [{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ROLE_KEYS }]],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ROLE_KEYS)).resolves.toBeUndefined();

    // Search-before-create is the create-or-update decision: the parent POSTed first and only read back.
    expect(api.callOrder).toEqual(["search", "create", "search"]);
    expect(api.creates()).toBe(1);
    expect(api.puts()).toBe(0);
    expect(api.searches()).toBe(2);
    // The create-vs-update decision reads page 0 with the only pagination shape v1 honours
    // (`query: { limit, offset }`; a top-level limit/offset is ignored — live probe 2026-12-24).
    expect(api.searchBodies).toEqual([
      { query: { limit: 1000, offset: 0 } },
      { query: { limit: 1000, offset: 0 } },
    ]);
    expect(api.roleBodies.map((body) => body.roleKey)).toEqual([...ROLE_KEYS]);
    expect(api.roleBodies[0]).toEqual({
      roleKey: "admin",
      displayName: "Admin",
      group: "Team",
    });
    expect(api.createBodies).toEqual([
      { projectId: "test-project", grantedOrgId: "org-1", roleKeys: [...ROLE_KEYS] },
    ]);
  });

  it("finds a tenant grant on page 2 of the paginated grants search and creates no duplicate", async () => {
    const otherA: GrantRow = {
      grantId: "g-other-a",
      grantedOrgId: "org-other-a",
      grantedRoleKeys: ["eval_reader"],
    };
    const otherB: GrantRow = {
      grantId: "g-other-b",
      grantedOrgId: "org-other-b",
      grantedRoleKeys: ["eval_reader"],
    };
    const requested = ["admin", "eval_reader"] as const;
    const narrow: GrantRow = {
      grantId: "grant-page2",
      grantedOrgId: "org-1",
      grantedRoleKeys: ["eval_reader"],
    };
    const expanded: GrantRow = {
      grantId: "grant-page2",
      grantedOrgId: "org-1",
      grantedRoleKeys: ["eval_reader", "admin"],
    };
    const api = grantServer({
      search: [
        [otherA, otherB], // decision page 0: full page, the tenant grant is not on it
        [narrow], // decision page 1: the tenant grant (narrow)
        [otherA, otherB], // readback page 0
        [expanded], // readback page 1: the union is visible
      ],
      totals: ["3", "3", "3", "3"],
    });
    const provisioner = createZitadelProvisioner({
      grantSearchPageSize: 2,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", requested)).resolves.toBeUndefined();

    // No create attempt at all — the grant was found on page 2, then union-updated on the same grantId.
    expect(api.createBodies).toEqual([]);
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(1);
    expect(api.putBodies[0]?.url).toBe(`${GRANT}/grant-page2`);
    expect(api.putBodies[0]?.body).toEqual({ roleKeys: ["eval_reader", "admin"] });
    expect(api.callOrder).toEqual(["search", "search", "update", "search", "search"]);
    expect(api.searches()).toBe(4);
    expect(api.searchBodies).toEqual([
      { query: { limit: 2, offset: 0 } },
      { query: { limit: 2, offset: 2 } },
      { query: { limit: 2, offset: 0 } },
      { query: { limit: 2, offset: 2 } },
    ]);
  });

  it("stops paging at details.totalResult instead of scanning past the last page", async () => {
    const otherA: GrantRow = {
      grantId: "g-other-a",
      grantedOrgId: "org-other-a",
      grantedRoleKeys: ["eval_reader"],
    };
    const otherB: GrantRow = {
      grantId: "g-other-b",
      grantedOrgId: "org-other-b",
      grantedRoleKeys: ["eval_reader"],
    };
    const api = grantServer({
      // A full page every time, with totalResult=2: the finder must stop after page 0 and never ask page 1+.
      search: [[otherA, otherB]],
      totals: ["2"],
    });
    const provisioner = createZitadelProvisioner({
      grantSearchPageSize: 2,
      grantReadbackRetries: 1,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      details: { issues: ["active but carries no role: eval_reader"] },
    });
    // 1 create-decision page + 1 initial readback page + 1 bounded retry page; each find stops at page 0.
    expect(api.searches()).toBe(3);
    expect(api.creates()).toBe(1);
    expect(api.puts()).toBe(0);
    expect(
      api.searchBodies.every(
        (body) => JSON.stringify(body) === JSON.stringify({ query: { limit: 2, offset: 0 } }),
      ),
    ).toBe(true);
  });

  it("fails closed when an existing grant carries a malformed grantedRoleKeys instead of treating it as empty", async () => {
    const api = grantServer({
      search: [
        [
          {
            grantId: "grant-malformed",
            grantedOrgId: "org-1",
            // External payload: a string where the response contracts for an array.
            grantedRoleKeys: "eval_reader" as unknown as string[],
          },
        ],
      ],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(
      provisioner.ensureProjectGrant("org-1", ["eval_reader", "admin"]),
    ).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      details: {
        issues: [
          "grant has a malformed grantedRoleKeys; refusing to treat it as an empty role set",
        ],
      },
    });
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(0);
    expect(api.searches()).toBe(1);
  });

  it("unions the requested roles into an existing narrow grant with PUT, keeping every existing role and no duplicate create", async () => {
    const requested = ["admin", "editor", "commerce:operator", "eval_reader"] as const;
    const existing = ["eval_reader"];
    const union = ["eval_reader", "admin", "editor", "commerce:operator"];
    const api = grantServer({
      search: [
        [{ grantId: "grant-narrow", grantedOrgId: "org-1", grantedRoleKeys: existing }],
        [
          {
            grantId: "grant-narrow",
            grantedOrgId: "org-1",
            grantedRoleKeys: union,
          },
        ],
      ],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", requested)).resolves.toBeUndefined();

    expect(api.createBodies).toEqual([]);
    expect(api.creates()).toBe(0);
    expect(api.putBodies).toHaveLength(1);
    expect(api.putBodies[0]?.url).toBe(`${GRANT}/grant-narrow`);
    expect(api.putBodies[0]?.body).toEqual({ roleKeys: union });
    // Never drop an existing role: the union carries eval_reader plus every requested role.
    const sent = (api.putBodies[0]?.body.roleKeys ?? []) as string[];
    for (const key of [...existing, ...requested]) expect(sent).toContain(key);
    expect(api.callOrder).toEqual(["search", "update", "search"]);
    expect(api.searches()).toBe(2);
  });

  it("does not write when the existing grant already carries every requested role", async () => {
    const api = grantServer({
      search: [[{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ROLE_KEYS }]],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ROLE_KEYS)).resolves.toBeUndefined();

    // The search that found the grant already read every role back; a re-run is a no-op.
    expect(api.callOrder).toEqual(["search"]);
    expect(api.searches()).toBe(1);
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(0);
  });

  it("retries the read-back after a create until the lagging grant appears with its roles", async () => {
    const api = grantServer({
      search: [[], [], [{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ROLE_KEYS }]],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ROLE_KEYS)).resolves.toBeUndefined();

    expect(api.callOrder).toEqual(["search", "create", "search", "search"]);
    expect(api.creates()).toBe(1);
    expect(api.puts()).toBe(0);
    expect(api.searches()).toBe(3);
  });

  it("retries the read-back after a union update until the new roles are visible", async () => {
    const requested = ["admin", "eval_reader"] as const;
    const api = grantServer({
      search: [
        [{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }],
        [{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }],
        [{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader", "admin"] }],
      ],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", requested)).resolves.toBeUndefined();

    expect(api.callOrder).toEqual(["search", "update", "search", "search"]);
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(1);
    expect(api.searches()).toBe(3);
  });

  it("tolerates Already-Exists on every role create (idempotent re-run, no grant writes)", async () => {
    const api = grantServer({
      search: [[{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ROLE_KEYS }]],
      roleAlreadyExists: true,
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ROLE_KEYS)).resolves.toBeUndefined();

    expect(api.roleBodies.map((body) => body.roleKey)).toEqual([...ROLE_KEYS]);
    expect(api.callOrder).toEqual(["search"]);
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(0);
  });

  it("expands a race-created grant after an Already-Exists create instead of posting a second grant", async () => {
    const requested = ["admin", "eval_reader"] as const;
    const api = grantServer({
      search: [
        [],
        [{ grantId: "grant-race", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }],
        [
          {
            grantId: "grant-race",
            grantedOrgId: "org-1",
            grantedRoleKeys: ["eval_reader", "admin"],
          },
        ],
      ],
      createAlreadyExists: true,
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", requested)).resolves.toBeUndefined();

    expect(api.creates()).toBe(1);
    expect(api.puts()).toBe(1);
    expect(api.putBodies[0]?.url).toBe(`${GRANT}/grant-race`);
    expect(api.putBodies[0]?.body).toEqual({ roleKeys: ["eval_reader", "admin"] });
    expect(api.callOrder).toEqual(["search", "create", "search", "update", "search"]);
  });

  it("throws the ContractError after bounded attempts when the grant stays absent, with one create", async () => {
    const api = grantServer({ search: [[]] });
    const provisioner = createZitadelProvisioner({
      grantReadbackRetries: 6,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      details: { issues: ["active but carries no role: eval_reader"] },
    });
    expect(api.creates()).toBe(1);
    // 1 create-decision search + 1 initial read-back + 6 bounded retries.
    expect(api.searches()).toBe(8);
  });

  it("throws the ContractError naming only the roles that never appear after the update", async () => {
    const api = grantServer({
      search: [[{ grantId: "grant-1", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }]],
    });
    const provisioner = createZitadelProvisioner({
      grantReadbackRetries: 2,
      grantReadbackRetryMs: 0,
    });

    await expect(
      provisioner.ensureProjectGrant("org-1", ["eval_reader", "other_role"]),
    ).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      details: { issues: ["active but carries no role: other_role"] },
    });
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(1);
    expect(api.roleBodies.map((body) => body.roleKey)).toEqual(["eval_reader", "other_role"]);
    // 1 create-decision search + 1 initial read-back + 2 bounded retries.
    expect(api.searches()).toBe(4);
  });

  it("propagates a real read error on the decision search immediately, without creating a grant", async () => {
    const api = grantServer({ search: [[]], searchStatuses: [500] });
    const provisioner = createZitadelProvisioner({
      grantReadbackRetries: 6,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(api.searches()).toBe(1);
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(0);
  });

  it("propagates a real read-back error after the create immediately (not a consistency lag)", async () => {
    const api = grantServer({ search: [[], []], searchStatuses: [200, 500] });
    const provisioner = createZitadelProvisioner({
      grantReadbackRetries: 6,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(api.searches()).toBe(2);
    expect(api.creates()).toBe(1);
    expect(api.puts()).toBe(0);
  });

  it("does not tolerate a role-create failure that is not Already-Exists", async () => {
    const api = grantServer({ search: [[]], roleFailure: true });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(api.searches()).toBe(0);
    expect(api.creates()).toBe(0);
  });

  it("fails typed when an existing grant that must be expanded carries no grantId", async () => {
    const api = grantServer({
      search: [[{ grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }]],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(
      provisioner.ensureProjectGrant("org-1", ["eval_reader", "admin"]),
    ).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      details: { issues: ["existing grant for org-1 has no grantId; cannot expand roles: admin"] },
    });
    expect(api.creates()).toBe(0);
    expect(api.puts()).toBe(0);
  });
});

/**
 * B1/D1/D4/D9 — the first-admin path.
 *
 * The old `ensureHumanAdmin` POSTed a passwordless `INITIAL` human and added only `ORG_OWNER`, so the
 * first admin could neither sign in nor reset a password, and held no project roles. The new path creates
 * an **ACTIVE** human in the tenant org with a 32-byte in-memory bootstrap password + verified email,
 * adds `ORG_OWNER` (unioned on an existing org member), and assigns `admin` + `commerce:operator` through
 * the existing AuthorizationService writer (unioned with the user's current roles).
 */
type RecordedRequest = {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  orgHeader: string | null;
  authorization: string | null;
};

function recordRequest(
  requests: RecordedRequest[],
  input: RequestInfo | URL,
  init?: RequestInit,
): RecordedRequest {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const entry: RecordedRequest = {
    url: String(input),
    method: init?.method ?? "GET",
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    orgHeader: headers["x-zitadel-orgid"] ?? null,
    authorization: headers.Authorization ?? null,
  };
  requests.push(entry);
  return entry;
}

const USERS_SEARCH = `${ISSUER}/management/v1/users/_search`;
const USERS_V2_HUMAN = `${ISSUER}/v2/users/human`;
const USERS_V1_HUMAN = `${ISSUER}/management/v1/users/human`;
const MEMBERS = `${ISSUER}/management/v1/orgs/me/members`;
const MEMBERS_SEARCH = `${ISSUER}/management/v1/orgs/me/members/_search`;

type UserRow = { id: string; state?: string };
type MemberRow = { userId: string; roles?: string[] };

function firstAdminFetch(options: {
  /** One entry per org-scoped user search; the last repeats. */
  userSearches?: UserRow[][];
  createResponse?: { status: number; body: unknown };
  memberSearches?: MemberRow[][];
  memberPostResponse?: { status: number; body: unknown };
  memberPutResponse?: { status: number; body: unknown };
}) {
  let userSearchIndex = 0;
  let memberSearchIndex = 0;
  const requests: RecordedRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const entry = recordRequest(requests, input, init);
    if (entry.url === USERS_SEARCH && entry.method === "POST") {
      const rows =
        options.userSearches?.[
          Math.min(userSearchIndex, (options.userSearches?.length ?? 1) - 1)
        ] ?? [];
      userSearchIndex += 1;
      return jsonResponse({ result: rows });
    }
    if (entry.url === USERS_V2_HUMAN && entry.method === "POST") {
      const response = options.createResponse ?? { status: 200, body: { userId: "user-new" } };
      return jsonResponse(response.body, response.status);
    }
    if (entry.url === MEMBERS_SEARCH && entry.method === "POST") {
      const rows =
        options.memberSearches?.[
          Math.min(memberSearchIndex, (options.memberSearches?.length ?? 1) - 1)
        ] ?? [];
      memberSearchIndex += 1;
      return jsonResponse({ result: rows });
    }
    if (entry.url === MEMBERS && entry.method === "POST") {
      const response = options.memberPostResponse ?? { status: 200, body: {} };
      return jsonResponse(response.body, response.status);
    }
    if (entry.url.startsWith(`${MEMBERS}/`) && entry.method === "PUT") {
      const response = options.memberPutResponse ?? { status: 200, body: {} };
      return jsonResponse(response.body, response.status);
    }
    return jsonResponse({ message: `unexpected ${entry.method} ${entry.url}` }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, requests };
}

type AuthorizationRow = {
  id?: string;
  user?: { id?: string };
  project?: { id?: string };
  organization?: { id?: string };
  roles?: Array<{ key?: string }>;
};

function authorizationRow(userId: string, roles: string[], id = "auth-1"): AuthorizationRow {
  return {
    id,
    user: { id: userId },
    project: { id: "test-project" },
    organization: { id: "org-1" },
    roles: roles.map((key) => ({ key })),
  };
}

function authorizationsConnect(options: {
  rows?: AuthorizationRow[];
  /** Number of UpdateAuthorization attempts that answer a transient Project role not found. */
  updateFailures?: number;
  updateErrorMessage?: string;
}) {
  const calls: Array<{ orgId: string; path: string; body: unknown }> = [];
  let updates = 0;
  connectMock.mockImplementation(async (orgId, path, body) => {
    calls.push({ orgId, path, body });
    if (path.endsWith("/ListAuthorizations")) {
      return { authorizations: options.rows ?? [] };
    }
    if (path.endsWith("/CreateAuthorization")) {
      return { id: "auth-new" };
    }
    if (path.endsWith("/UpdateAuthorization")) {
      updates += 1;
      if (options.updateFailures !== undefined && updates <= options.updateFailures) {
        throw new ServiceUnavailableError(
          `ZITADEL connect ${path} → 400: ${options.updateErrorMessage ?? "Project role not found"}`,
        );
      }
      return {};
    }
    throw new Error(`unexpected connect ${path}`);
  });
  return {
    calls,
    updates: () => updates,
    listCalls: () => calls.filter((call) => call.path.endsWith("/ListAuthorizations")),
    creates: () => calls.filter((call) => call.path.endsWith("/CreateAuthorization")),
    updateCalls: () => calls.filter((call) => call.path.endsWith("/UpdateAuthorization")),
  };
}

type CapturedError = Error & {
  code?: string;
  httpStatus?: number;
  details?: Record<string, unknown>;
};

/**
 * Await a promise that must reject and return its typed error. A resolved promise fails the test, and the
 * return type is just the error (no `{userId} | Error` union for TS to fight in the assertions).
 */
async function captureError(promise: Promise<unknown>): Promise<CapturedError> {
  try {
    await promise;
  } catch (cause) {
    return cause as CapturedError;
  }
  throw new Error("expected the operation to reject");
}

describe("createZitadelProvisioner first-admin path (B1/D1/D4/D9)", () => {
  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
    connectMock.mockReset();
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
    connectMock.mockReset();
  });

  it("creates an ACTIVE first admin with a bootstrap password, verified email, ORG_OWNER and the first-admin roles", async () => {
    const api = firstAdminFetch({
      userSearches: [[]],
      createResponse: { status: 200, body: { userId: "user-new" } },
      memberSearches: [[]],
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      newPassword: () => "bootstrap-password-value",
      roleGrantRetries: 2,
      roleGrantRetryMs: 0,
    });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-new" });

    // The classify lookup is org-scoped management v1; the create is v2 `/users/human` with the admin PAT.
    const searches = api.requests.filter((r) => r.url === USERS_SEARCH && r.method === "POST");
    expect(searches).toHaveLength(1);
    expect(searches[0]?.orgHeader).toBe("org-1");
    expect(api.requests.filter((r) => r.url === USERS_V1_HUMAN)).toEqual([]);
    const created = api.requests.filter((r) => r.url === USERS_V2_HUMAN && r.method === "POST");
    expect(created).toHaveLength(1);
    expect(created[0]?.orgHeader).toBe("org-1");
    expect(created[0]?.authorization).toBe("Bearer test-pat");
    expect(created[0]?.body).toEqual({
      organization: { orgId: "org-1" },
      username: "owner@example.test",
      profile: { givenName: "Tenant", familyName: "Owner", displayName: "Tenant Owner" },
      email: { email: "owner@example.test", isVerified: true },
      password: { password: "bootstrap-password-value", changeRequired: false },
    });

    // ORG_OWNER via the org-member POST when the user is not yet a member.
    const memberPosts = api.requests.filter((r) => r.url === MEMBERS && r.method === "POST");
    expect(memberPosts).toHaveLength(1);
    expect(memberPosts[0]?.body).toEqual({ userId: "user-new", roles: ["ORG_OWNER"] });
    expect(api.requests.filter((r) => r.method === "PUT")).toEqual([]);

    // Project roles via the existing AuthorizationService writer (create: the user had no authorization).
    expect(connect.creates()).toHaveLength(1);
    expect(connect.creates()[0]?.orgId).toBe("org-1");
    expect(connect.creates()[0]?.body).toEqual({
      userId: "user-new",
      projectId: "test-project",
      organizationId: "org-1",
      roleKeys: ["admin", "commerce:operator"],
    });
    expect(connect.updateCalls()).toEqual([]);
  });

  it("generates a ZITADEL-complex bootstrap password by default and passes it only to AddHumanUser", async () => {
    const api = firstAdminFetch({ userSearches: [[]], memberSearches: [[]] });
    authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 1, roleGrantRetryMs: 0 });

    await provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" });

    const created = api.requests.find((r) => r.url === USERS_V2_HUMAN);
    const password = ((created?.body?.password as { password?: string } | undefined)?.password ??
      "") as string;
    // 32 random bytes in base64url (43 chars of [A-Za-z0-9_-]) plus an explicit "Aa1!" tail: ZITADEL
    // rejects a base64url-only draw when it happens to contain no symbol it accepts ("Password must
    // contain symbol" — live probe 2026-12-25, W2 signup owner invite).
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}Aa1!$/);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[!@#$%^&*()]/);
    // Passed once; no other request body carries the bootstrap secret.
    const carrying = api.requests.filter((r) => JSON.stringify(r.body ?? {}).includes(password));
    expect(carrying.map((r) => r.url)).toEqual([USERS_V2_HUMAN]);
  });

  it("does not echo the bootstrap password when the create fails with a generic error body", async () => {
    const api = firstAdminFetch({
      userSearches: [[]],
      createResponse: { status: 500, body: { message: "internal failure" } },
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      newPassword: () => "secret-bootstrap-password",
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.message).not.toContain("secret-bootstrap-password");
    // Nothing past the failed create ran: no membership read/write and no role assignment.
    expect(api.requests.filter((r) => r.url.startsWith(MEMBERS))).toEqual([]);
    expect(connect.calls).toEqual([]);
  });

  it("redacts a reflecting IdP error body so the bootstrap password never reaches errors or stored step text", async () => {
    const secret = "reflected-secret-bootstrap-password";
    const api = firstAdminFetch({
      userSearches: [[]],
      // A gateway/proxy that reflects the request: the raw response body contains the password.
      createResponse: {
        status: 500,
        body: {
          message: `AddHumanUser rejected password ${secret}`,
          echo: { password: { password: secret, changeRequired: false } },
        },
      },
    });
    authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      newPassword: () => secret,
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain("AddHumanUser rejected");
    // Status and the numeric code stay as data; the body is replaced by a redaction marker.
    expect(error.message).toContain("response body redacted");
    expect((error as ServiceUnavailableError).details).toMatchObject({ status: 500 });
    // The password was passed to the create request (once) and to nothing else.
    const carrying = api.requests.filter((r) => JSON.stringify(r.body ?? {}).includes(secret));
    expect(carrying.map((r) => r.url)).toEqual([USERS_V2_HUMAN]);
  });

  it("reuses an existing ACTIVE user, unions its project roles, and never creates a duplicate account", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["editor"])],
    });
    const newPassword = vi.fn(() => "must-not-be-generated");
    const provisioner = createZitadelProvisioner({
      newPassword,
      roleGrantRetries: 2,
      roleGrantRetryMs: 0,
    });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-existing" });

    // Reuse: no password generated, no duplicate human, no duplicate membership.
    expect(newPassword).not.toHaveBeenCalled();
    expect(api.requests.filter((r) => r.url === USERS_V2_HUMAN)).toEqual([]);
    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toEqual([]);
    expect(api.requests.filter((r) => r.method === "PUT")).toEqual([]);
    // Union: existing `editor` survives; `admin` + `commerce:operator` are added; no duplicate create.
    expect(connect.creates()).toEqual([]);
    expect(connect.updateCalls()).toHaveLength(1);
    expect(connect.updateCalls()[0]?.body).toEqual({
      id: "auth-1",
      roleKeys: ["editor", "admin", "commerce:operator"],
    });
  });

  it("adds ORG_OWNER to an existing org member with another role without dropping that role", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER_VIEWER"] }]],
    });
    authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 2, roleGrantRetryMs: 0 });

    await provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" });

    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toEqual([]);
    const puts = api.requests.filter((r) => r.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toBe(`${MEMBERS}/user-existing`);
    expect(puts[0]?.body).toEqual({ roles: ["ORG_OWNER_VIEWER", "ORG_OWNER"] });
  });

  it("unions ORG_OWNER when the member POST races the membership write, re-reading while the member index lags", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      // Initial read misses the member; the POST then answers Already-Exists; the first re-read still lags,
      // the second finds it and the owner role is unioned — never treat the conflict as proof of ownership.
      memberSearches: [[], [], [{ userId: "user-existing", roles: ["ORG_OWNER_VIEWER"] }]],
      memberPostResponse: { status: 409, body: { code: 6, message: "Member already exists" } },
    });
    authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      userConflictRetries: 2,
      userConflictRetryMs: 0,
      roleGrantRetries: 2,
      roleGrantRetryMs: 0,
    });

    await provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" });

    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toHaveLength(1);
    expect(api.requests.filter((r) => r.url === MEMBERS_SEARCH)).toHaveLength(3);
    const puts = api.requests.filter((r) => r.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toBe(`${MEMBERS}/user-existing`);
    expect(puts[0]?.body).toEqual({ roles: ["ORG_OWNER_VIEWER", "ORG_OWNER"] });
  });

  it("fails closed when the member never becomes readable after an Already-Exists add: no ORG_OWNER, no project roles, no success", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      // Every member read stays empty; the POST answers Already-Exists; the bounded re-read never sees it.
      memberSearches: [[]],
      memberPostResponse: { status: 409, body: { code: 6, message: "Member already exists" } },
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["editor"])],
    });
    const provisioner = createZitadelProvisioner({
      userConflictRetries: 2,
      userConflictRetryMs: 0,
      roleGrantRetries: 2,
      roleGrantRetryMs: 0,
    });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.httpStatus).toBe(503);
    expect(error.details).toMatchObject({
      reason: "MEMBER_ROLES_UNVERIFIED",
      userId: "user-existing",
      orgId: "org-1",
    });
    expect(error.message).toContain("could not be read to add ORG_OWNER");
    // 1 initial member read + 2 bounded re-reads + 1 POST attempt; never a PUT, never a project-role write.
    expect(api.requests.filter((r) => r.url === MEMBERS_SEARCH)).toHaveLength(3);
    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toHaveLength(1);
    expect(api.requests.filter((r) => r.method === "PUT")).toHaveLength(0);
    expect(connect.calls).toEqual([]);
  });

  it("fails closed instead of PUTing when a found org member row has no readable roles list", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      // External payload without `roles`: defaulting to [] would replace existing org roles with ORG_OWNER.
      memberSearches: [[{ userId: "user-existing" }]],
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 2, roleGrantRetryMs: 0 });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );
    expect(error.code).toBe("CONTRACT_VIOLATION");
    expect(error.details).toMatchObject({
      issues: [
        "member user-existing has no readable roles list; refusing to replace its org roles with ORG_OWNER",
      ],
    });
    expect(api.requests.filter((r) => r.method === "PUT")).toEqual([]);
    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toEqual([]);
    expect(connect.calls).toEqual([]);
  });

  it("is a no-op when the existing ACTIVE user already owns the org and holds every first-admin role", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["admin", "commerce:operator", "editor"])],
    });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 2, roleGrantRetryMs: 0 });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-existing" });

    expect(api.requests.filter((r) => r.url === USERS_V2_HUMAN)).toEqual([]);
    expect(api.requests.filter((r) => r.url === MEMBERS && r.method === "POST")).toEqual([]);
    expect(api.requests.filter((r) => r.method === "PUT")).toEqual([]);
    // Only the role read; no writer call at all when the required roles are already present.
    expect(connect.listCalls()).toHaveLength(1);
    expect(connect.creates()).toEqual([]);
    expect(connect.updateCalls()).toEqual([]);
  });

  it("fails typed for an existing INITIAL user, naming INITIAL and the repair command, without delete or create", async () => {
    const api = firstAdminFetch({
      userSearches: [[{ id: "user-initial", state: "USER_STATE_INITIAL" }]],
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 2, roleGrantRetryMs: 0 });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );

    expect(error.name).toBe("FirstAdminUserStateError");
    expect(error.code).toBe("FIRST_ADMIN_INITIAL_USER");
    expect(error.httpStatus).toBe(409);
    expect(error.details).toMatchObject({
      reason: "INITIAL_USER",
      email: "owner@example.test",
      userId: "user-initial",
      state: "USER_STATE_INITIAL",
      repairCommand: "bun run platform:repair-first-admins --apply",
    });
    expect(error.message).toContain("USER_STATE_INITIAL");
    expect(error.message).toContain("bun run platform:repair-first-admins --apply");
    // Never delete/recreate in the request path: the only call is the org-scoped classification search.
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.url).toBe(USERS_SEARCH);
    expect(api.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(connect.calls).toEqual([]);
  });

  it("refuses any other non-ACTIVE state instead of reusing it", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-locked", state: "USER_STATE_INACTIVE" }]],
    });
    authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 1, roleGrantRetryMs: 0 });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );

    expect(error.name).toBe("FirstAdminUserStateError");
    expect(error.code).toBe("FIRST_ADMIN_USER_NOT_ACTIVE");
    expect(error.details).toMatchObject({ state: "USER_STATE_INACTIVE" });
  });

  it("treats an Already-Exists create with no user in this org as a typed cross-org email conflict", async () => {
    const api = firstAdminFetch({
      userSearches: [[]],
      createResponse: { status: 409, body: { code: 6, message: "User already exists" } },
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      userConflictRetries: 2,
      userConflictRetryMs: 0,
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    const error = await captureError(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    );

    // ZITADEL usernames are instance-wide: never treat Already-Exists as success or adopt another org's user.
    expect(error.code).toBe("CONFLICT");
    expect(error.httpStatus).toBe(409);
    expect(error.details).toMatchObject({
      reason: "EMAIL_IN_ANOTHER_ORGANIZATION",
      email: "owner@example.test",
      orgId: "org-1",
      reSearches: 2,
    });
    // Truthful wording: says what was observed, not that another org certainly owns the email (a same-org
    // user whose search index lags past the bound is still possible — review F5/P3-3).
    expect(error.message).toMatch(
      /no user with that email was found in organization org-1 after 2 bounded re-search\(es\)/,
    );
    expect(error.message).toMatch(/likely already registered in another organization/);
    // 1 initial search + 2 bounded re-searches in THIS org; one create attempt; nothing else touched.
    expect(api.requests.filter((r) => r.url === USERS_SEARCH)).toHaveLength(3);
    expect(api.requests.filter((r) => r.url === USERS_V2_HUMAN)).toHaveLength(1);
    expect(api.requests.filter((r) => r.url.startsWith(MEMBERS))).toEqual([]);
    expect(connect.calls).toEqual([]);
  });

  it("reuses a user in this org that appears after an Already-Exists create (search-index race)", async () => {
    const api = firstAdminFetch({
      userSearches: [[], [{ id: "user-raced", state: "USER_STATE_ACTIVE" }]],
      createResponse: { status: 409, body: { code: 6, message: "User already exists" } },
      memberSearches: [[{ userId: "user-raced", roles: ["ORG_OWNER_VIEWER"] }]],
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      userConflictRetries: 2,
      userConflictRetryMs: 0,
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-raced" });

    // One create attempt; the re-search found the user in this org, so it is reused, not a conflict.
    expect(api.requests.filter((r) => r.url === USERS_V2_HUMAN)).toHaveLength(1);
    expect(api.requests.filter((r) => r.url === USERS_SEARCH)).toHaveLength(2);
    const puts = api.requests.filter((r) => r.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toBe(`${MEMBERS}/user-raced`);
    expect(puts[0]?.body).toEqual({ roles: ["ORG_OWNER_VIEWER", "ORG_OWNER"] });
    expect(connect.creates()[0]?.body).toMatchObject({
      userId: "user-raced",
      roleKeys: ["admin", "commerce:operator"],
    });
  });

  it("retries the project-role grant on a transient Project role not found after the grant readback", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["editor"])],
      updateFailures: 1,
    });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 3, roleGrantRetryMs: 0 });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-existing" });

    // First update answered `Project role not found`; the retry re-listed and updated the same union.
    expect(connect.updates()).toBe(2);
    expect(connect.updateCalls()).toHaveLength(2);
    for (const call of connect.updateCalls()) {
      expect(call.body).toEqual({
        id: "auth-1",
        roleKeys: ["editor", "admin", "commerce:operator"],
      });
    }
  });

  it("stops retrying Project role not found after the bounded attempts and fails the invite", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["editor"])],
      updateFailures: 99,
    });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 2, roleGrantRetryMs: 0 });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).rejects.toMatchObject({ httpStatus: 503 });
    expect(connect.updates()).toBe(2);
  });

  it("does not retry a role-grant failure that is not Project role not found", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({
      rows: [authorizationRow("user-existing", ["editor"])],
      updateFailures: 99,
      updateErrorMessage: "internal failure",
    });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 4, roleGrantRetryMs: 0 });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).rejects.toMatchObject({ httpStatus: 503 });
    expect(connect.updates()).toBe(1);
  });

  it("treats roleGrantRetries: 0 as one role-reconciliation attempt instead of silently skipping roles", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-existing", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-existing", roles: ["ORG_OWNER"] }]],
    });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({ roleGrantRetries: 0, roleGrantRetryMs: 0 });

    await expect(
      provisioner.ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-existing" });

    // A zero seam must still make the one attempt; silently returning without roles is the footgun.
    expect(connect.creates()).toHaveLength(1);
    expect(connect.creates()[0]?.body).toEqual({
      userId: "user-existing",
      projectId: "test-project",
      organizationId: "org-1",
      roleKeys: ["admin", "commerce:operator"],
    });
  });

  it("works when ensureFirstAdmin/ensureActiveHumanAdmin are destructured from the provisioner (no receiver binding)", async () => {
    firstAdminFetch({
      userSearches: [[{ id: "user-detached", state: "USER_STATE_ACTIVE" }]],
      memberSearches: [[{ userId: "user-detached", roles: ["ORG_OWNER"] }]],
    });
    authorizationsConnect({ rows: [] });
    const { ensureActiveHumanAdmin, ensureFirstAdmin } = createZitadelProvisioner({
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    await expect(
      ensureActiveHumanAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-detached" });
    await expect(
      ensureFirstAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-detached" });
  });

  it("ensureActiveHumanAdmin creates only the ACTIVE human (ORG_OWNER and project roles stay in ensureFirstAdmin)", async () => {
    const api = firstAdminFetch({ userSearches: [[]] });
    const connect = authorizationsConnect({ rows: [] });
    const provisioner = createZitadelProvisioner({
      newPassword: () => "split-path-password",
      roleGrantRetries: 1,
      roleGrantRetryMs: 0,
    });

    await expect(
      provisioner.ensureActiveHumanAdmin({ orgId: "org-1", email: "owner@example.test" }),
    ).resolves.toEqual({ userId: "user-new" });

    expect(api.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST ${USERS_SEARCH}`,
      `POST ${USERS_V2_HUMAN}`,
    ]);
    expect(connect.calls).toEqual([]);
  });
});

/**
 * RFC §4 non-goal: the platform-operator invite path is deliberately untouched. Platform humans are still
 * created on the old INITIAL path by the private helper; D1 changes tenant first admins only. This test also
 * guards that the old public `ensureHumanAdmin` is no longer on the port.
 */
describe("createZitadelProvisioner.ensurePlatformOperator keeps its separate INITIAL path", () => {
  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
    process.env.ZITADEL_PLATFORM_PROJECT_ID = "platform-project";
    connectMock.mockReset();
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    vi.unstubAllGlobals();
    connectMock.mockReset();
  });

  it("creates a passwordless INITIAL human, makes it ORG_OWNER and grants platform_operator only", async () => {
    const requests: RecordedRequest[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const entry = recordRequest(requests, input, init);
      if (entry.url === USERS_SEARCH) return jsonResponse({ result: [] });
      if (entry.url === USERS_V1_HUMAN) return jsonResponse({ userId: "op-1" });
      if (entry.url === MEMBERS) return jsonResponse({});
      if (entry.url === `${ISSUER}/management/v1/users/op-1/grants`) return jsonResponse({});
      return jsonResponse({ message: `unexpected ${entry.method} ${entry.url}` }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
    const provisioner = createZitadelProvisioner();

    await expect(
      provisioner.ensurePlatformOperator({ orgId: "platform-org", email: "operator@example.test" }),
    ).resolves.toEqual({ userId: "op-1" });

    const created = requests.find((r) => r.url === USERS_V1_HUMAN);
    expect(created?.orgHeader).toBe("platform-org");
    // Unchanged INITIAL shape: v1 AddHumanUser with no password and no verified-email flag.
    expect(created?.body).toEqual({
      userName: "operator@example.test",
      email: { email: "operator@example.test" },
      profile: { firstName: "Tenant", lastName: "Owner" },
    });
    expect(created?.body).not.toHaveProperty("password");
    expect(requests.filter((r) => r.url === USERS_V2_HUMAN)).toEqual([]);
    expect(requests.find((r) => r.url === MEMBERS)?.body).toEqual({
      userId: "op-1",
      roles: ["ORG_OWNER"],
    });
    expect(
      requests.find((r) => r.url === `${ISSUER}/management/v1/users/op-1/grants`)?.body,
    ).toEqual({ projectId: "platform-project", roleKeys: ["platform_operator"] });
    // The platform path does not touch project authorizations through the first-admin writer.
    expect(connectMock).not.toHaveBeenCalled();
    // The old INITIAL helper is no longer on the public port; the first-admin operation is.
    expect("ensureHumanAdmin" in provisioner).toBe(false);
    expect("ensureFirstAdmin" in provisioner).toBe(true);
  });
});

describe("createZitadelProvisioner.ensureEvalAccount idempotency", () => {
  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  it("reuses an existing machine account reported under `machine` instead of POSTing /users/machine", async () => {
    // Live shape (2026-12-25, reused legacy org): management v1 users/_search returns the machine row
    // with a `machine` object; there is no `aggregate` field, so the old filter never matched and a
    // re-run created a duplicate -> 409.
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (url === `${ISSUER}/management/v1/users/_search`) {
          return jsonResponse({
            result: [
              {
                id: "eval-existing",
                userName: "eval-runner-org-1",
                machine: { name: "eval-runner-org-1" },
              },
            ],
          });
        }
        if (url === `${ISSUER}/management/v1/users/eval-existing/grants`) {
          return jsonResponse({});
        }
        return jsonResponse({ message: `unexpected ${method} ${url}` }, 500);
      }),
    );
    const provisioner = createZitadelProvisioner({});

    await expect(
      provisioner.ensureEvalAccount({
        orgId: "org-1",
        roleKey: "eval_reader",
        accountName: "eval-runner-org-1",
      }),
    ).resolves.toEqual({ userId: "eval-existing" });

    expect(calls.some((call) => call.url === `${ISSUER}/management/v1/users/machine`)).toBe(false);
  });
});
