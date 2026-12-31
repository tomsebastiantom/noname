// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { teamActions, UNCONFIRMED_MUTATION_CODE, unconfirmedReconcileOf } from "./team";

/**
 * BUG-ADMIN-1, client half: a failed lifecycle mutation must reconcile the roster, not report a bare failure.
 *
 * The edge gives an origin call 10 s and then answers `503 {"error":"Upstream unavailable","code":"origin_timeout"}`
 * (`packages/workers/src/routes/proxy.ts`) while the origin keeps running — so an awaited mutation that rejects may
 * well have committed. Before the fix each action was `await mutate(); await refreshTeamUsers(...)`: the rejection
 * skipped the re-read, leaving an `active` row for a deactivated user *and* the edge's generic message.
 *
 * These are wire tests with `fetch` stubbed at the action boundary, the same shape as the other action suites.
 */

vi.mock("../../auth/org", () => ({
  requireStoreSlug: () => "yogastore",
}));

const ROSTER = [
  {
    userId: "e1",
    email: "e1@example.com",
    displayName: "Eve Editor",
    state: "USER_STATE_INACTIVE",
    role: "editor",
    mfaEnrolled: false,
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The edge's 10 s origin timeout, exactly as the walk saw it. */
const ORIGIN_TIMEOUT = () =>
  jsonResponse({ error: "Upstream unavailable", code: "origin_timeout" }, 503);

interface Call {
  url: string;
  method: string;
}

let calls: Call[];

/** Answers every request through `answer`, recording the URL and verb so the refresh count is assertable. */
function stubWire(answer: (call: Call, index: number) => Response | Promise<Response>): void {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = { url: String(url), method: (init.method ?? "GET").toUpperCase() };
      const index = calls.length;
      calls.push(call);
      return answer(call, index);
    }),
  );
}

function refreshedReads(): Call[] {
  return calls.filter((call) => call.method === "GET" && call.url === "/api/auth/yogastore/users");
}

function recorder(): {
  writes: Array<{ path: string; value: unknown }>;
  setState: (path: string, value: unknown) => void;
} {
  const writes: Array<{ path: string; value: unknown }> = [];
  return {
    writes,
    setState: (path, value) => {
      writes.push({ path, value });
    },
  };
}

beforeEach(() => {
  document.cookie = "__Host-nn_csrf=lane-l62-token-csrf; Path=/; Secure";
});

afterEach(() => {
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  vi.unstubAllGlobals();
});

describe("deactivateTeamUser outcome handling (BUG-ADMIN-1)", () => {
  it("503 origin_timeout: refreshes the roster anyway and reports an unknown outcome, never a failure", async () => {
    stubWire((call) =>
      call.method === "POST"
        ? ORIGIN_TIMEOUT()
        : jsonResponse({ data: { items: ROSTER, nextCursor: null } }),
    );
    const { writes, setState } = recorder();

    const failure = await teamActions
      .deactivateTeamUser({ userId: "e1" }, setState)
      .catch((err: unknown) => err);

    // The mutation was rejected... and the list was still re-read — once.
    expect(refreshedReads()).toHaveLength(1);
    expect(writes).toContainEqual({ path: ADMIN_STATE.team.users, value: ROSTER });
    // ...and the outcome is "couldn't confirm", carrying the reconcile state the drawer turns into copy.
    expect(failure).toBeInstanceOf(Error);
    expect(unconfirmedReconcileOf(failure)).toBe("refreshed");
    expect((failure as { code: string }).code).toBe(UNCONFIRMED_MUTATION_CODE);
    // The error carries a machine message; the drawer substitutes the spec's copy from `reconcile`. The
    // upstream status is not what the operator is shown.
    expect((failure as Error).message).toBe(`${UNCONFIRMED_MUTATION_CODE}:refreshed`);
    expect((failure as Error).message).not.toContain("Upstream unavailable");
  });

  it("409 refusal: shows the server's message verbatim, after the same single re-read", async () => {
    const refusal = "User is already deactivated";
    stubWire((call) =>
      call.method === "POST"
        ? jsonResponse({ error: refusal, code: "CONFLICT" }, 409)
        : jsonResponse({ data: { items: ROSTER, nextCursor: null } }),
    );
    const { setState } = recorder();

    const failure = await teamActions
      .deactivateTeamUser({ userId: "e1" }, setState)
      .catch((err: unknown) => err);

    expect(refreshedReads()).toHaveLength(1);
    // A refusal is known: no "couldn't confirm" wrapper, the server's own words reach the operator.
    expect(unconfirmedReconcileOf(failure)).toBeNull();
    expect((failure as Error).message).toBe(refusal);
  });

  it("success is unchanged: the mutation, then the roster re-read that confirms it", async () => {
    stubWire((call) =>
      call.method === "POST"
        ? jsonResponse({ data: { ok: true } })
        : jsonResponse({ data: { items: ROSTER, nextCursor: null } }),
    );
    const { writes, setState } = recorder();

    await expect(
      teamActions.deactivateTeamUser({ userId: "e1" }, setState),
    ).resolves.toBeUndefined();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/auth/yogastore/users/e1/deactivate",
      "GET /api/auth/yogastore/users",
    ]);
    expect(writes).toContainEqual({ path: ADMIN_STATE.team.users, value: ROSTER });
  });

  it("5xx and a failed re-read: says the outcome is unknown *and* that the list could not be read", async () => {
    stubWire((call) =>
      call.method === "POST"
        ? jsonResponse({ error: "Upstream unavailable", code: "origin_unavailable" }, 502)
        : jsonResponse({ error: "HTTP 500", code: "HTTP_500" }, 500),
    );
    const { setState } = recorder();

    const failure = await teamActions
      .deactivateTeamUser({ userId: "e1" }, setState)
      .catch((err: unknown) => err);

    expect(unconfirmedReconcileOf(failure)).toBe("unreadable");
    expect((failure as Error).message).toBe(`${UNCONFIRMED_MUTATION_CODE}:unreadable`);
  });

  it("a transport failure (no status at all) is an unknown outcome too, not a refusal", async () => {
    stubWire((call) => {
      if (call.method === "POST") throw new TypeError("Failed to fetch");
      return jsonResponse({ data: { items: ROSTER, nextCursor: null } });
    });
    const { setState } = recorder();

    const failure = await teamActions
      .reactivateTeamUser({ userId: "e1" }, setState)
      .catch((err: unknown) => err);

    expect(refreshedReads()).toHaveLength(1);
    expect(unconfirmedReconcileOf(failure)).toBe("refreshed");
  });
});

describe("every roster mutation reconciles (BUG-ADMIN-1)", () => {
  it.each([
    ["inviteTeamUser", { email: "new@example.com", role: "editor" }],
    ["updateTeamUserRole", { userId: "e1", role: "publisher" }],
    ["reactivateTeamUser", { userId: "e1" }],
    ["unlockTeamUser", { userId: "e1" }],
    ["removeTeamUserFromStore", { userId: "e1" }],
    ["resetTeamUserMfa", { userId: "e1" }],
    ["sendTeamUserPasswordReset", { userId: "e1" }],
    ["updateTeamUserProfile", { userId: "e1", displayName: "Eve Editor" }],
  ] as const)("%s re-reads the roster after an unanswered mutation", async (action, params) => {
    stubWire((call) =>
      call.method === "GET"
        ? jsonResponse({ data: { items: ROSTER, nextCursor: null } })
        : ORIGIN_TIMEOUT(),
    );
    const { setState } = recorder();

    const failure = await teamActions[action](params, setState).catch((err: unknown) => err);

    expect(refreshedReads()).toHaveLength(1);
    expect(unconfirmedReconcileOf(failure)).toBe("refreshed");
  });
});

describe("invite warning surfacing (D-034)", () => {
  it("parses the typed warnings from the invite response and writes them for the roster page", async () => {
    stubWire((call) =>
      call.method === "POST"
        ? jsonResponse({
            data: {
              userId: "user-new-1",
              warnings: [
                {
                  code: "WELCOME_TEMPLATE_MISSING",
                  message: "The welcome email was not queued: no published welcome template.",
                },
              ],
            },
          })
        : jsonResponse({ data: { items: ROSTER, nextCursor: null } }),
    );
    const { writes, setState } = recorder();

    await teamActions.inviteTeamUser({ email: "new@example.com", role: "editor" }, setState);

    expect(writes).toContainEqual({ path: ADMIN_STATE.team.inviteWarnings, value: [] });
    expect(writes).toContainEqual({
      path: ADMIN_STATE.team.inviteWarnings,
      value: ["The welcome email was not queued: no published welcome template."],
    });
  });
});
