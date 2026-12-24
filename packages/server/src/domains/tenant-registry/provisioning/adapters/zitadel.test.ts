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
