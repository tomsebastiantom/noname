import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createZitadelProvisioner, isAlreadyExists } from "./zitadel";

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
  const SEARCH = "http://zitadel.test/v2/organizations/_search";
  const CREATE = "http://zitadel.test/v2/organizations";

  beforeEach(() => {
    process.env.ZITADEL_ISSUER = "http://zitadel.test";
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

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
 * The real first-attempt `identity` failure was not `ensureOrg`: the grant POST commits, then the
 * immediate `grants/_search` read-back runs before ZITADEL's search index catches up, so it sees the
 * grant absent (or without `grantedRoleKeys`) and throws `ContractError ... active but carries no
 * role: eval_reader`; the BullMQ retry 2 s later succeeds. These pin the bounded read-back retry:
 * one create, poll only on absent/missing roles, immediate throw on real read errors, and the same
 * ContractError naming the missing roles when the lag never clears.
 */
describe("createZitadelProvisioner.ensureProjectGrant", () => {
  const SEARCH = "http://zitadel.test/management/v1/projects/test-project/grants/_search";
  const GRANT = "http://zitadel.test/management/v1/projects/test-project/grants";
  const ROLES = "http://zitadel.test/management/v1/projects/test-project/roles";

  beforeEach(() => {
    process.env.ZITADEL_ISSUER = "http://zitadel.test";
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  function grantServer(options: {
    /** One entry per read-back; the last entry repeats once exhausted. */
    search: Array<Array<{ grantedOrgId?: string; grantedRoleKeys?: string[] }>>;
    roleAlreadyExists?: boolean;
    grantAlreadyExists?: boolean;
    searchStatus?: number;
  }) {
    let searches = 0;
    let grants = 0;
    const roleBodies: Array<Record<string, unknown>> = [];
    const grantBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === ROLES && method === "POST") {
        roleBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return options.roleAlreadyExists
          ? jsonResponse({ code: 6, message: "Role already exists" }, 409)
          : jsonResponse({}, 200);
      }
      if (url === GRANT && method === "POST") {
        grants += 1;
        grantBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return options.grantAlreadyExists
          ? jsonResponse({ code: 6, message: "Grant already exists" }, 409)
          : jsonResponse({}, 200);
      }
      if (url === SEARCH && method === "POST") {
        const result =
          options.search[Math.min(searches, options.search.length - 1)] ??
          options.search[options.search.length - 1] ??
          [];
        searches += 1;
        return jsonResponse({ result }, options.searchStatus ?? 200);
      }
      return jsonResponse({ message: `unexpected ${method} ${url}` }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      fetchMock,
      roleBodies,
      grantBodies,
      searches: () => searches,
      grants: () => grants,
    };
  }

  it("retries the read-back until the lagging grant appears with its roles: one create, no throw", async () => {
    const api = grantServer({
      search: [[], [{ grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }]],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).resolves.toBeUndefined();

    expect(api.grants()).toBe(1);
    expect(api.searches()).toBe(2);
    // Role creation and the grant POST payloads are unchanged.
    expect(api.roleBodies).toEqual([
      { roleKey: "eval_reader", displayName: "eval reader", group: "Tenant" },
    ]);
    expect(api.grantBodies).toEqual([
      { projectId: "test-project", grantedOrgId: "org-1", roleKeys: ["eval_reader"] },
    ]);
  });

  it("retries when the grant exists but its grantedRoleKeys have not caught up yet", async () => {
    const api = grantServer({
      search: [
        [{ grantedOrgId: "org-1", grantedRoleKeys: [] }],
        [{ grantedOrgId: "org-1", grantedRoleKeys: [] }],
        [{ grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }],
      ],
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).resolves.toBeUndefined();
    expect(api.grants()).toBe(1);
    expect(api.searches()).toBe(3);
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
    expect(api.grants()).toBe(1);
    // 1 initial read-back + 6 bounded retries.
    expect(api.searches()).toBe(7);
  });

  it("throws the ContractError naming only the roles that never appear", async () => {
    const api = grantServer({
      search: [[{ grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }]],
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
    expect(api.grants()).toBe(1);
    expect(api.searches()).toBe(3);
    expect(api.roleBodies.map((body) => body.roleKey)).toEqual(["eval_reader", "other_role"]);
  });

  it("does not retry a real read-back error (non-consistency failure is immediate)", async () => {
    const api = grantServer({ search: [[]], searchStatus: 500 });
    const provisioner = createZitadelProvisioner({
      grantReadbackRetries: 6,
      grantReadbackRetryMs: 0,
    });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(api.grants()).toBe(1);
    expect(api.searches()).toBe(1);
  });

  it("is idempotent when the role and grant already exist (already-exists tolerated, one create attempt)", async () => {
    const api = grantServer({
      search: [[{ grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader"] }]],
      roleAlreadyExists: true,
      grantAlreadyExists: true,
    });
    const provisioner = createZitadelProvisioner({ grantReadbackRetryMs: 0 });

    await expect(provisioner.ensureProjectGrant("org-1", ["eval_reader"])).resolves.toBeUndefined();
    expect(api.grants()).toBe(1);
    expect(api.searches()).toBe(1);
  });
});
