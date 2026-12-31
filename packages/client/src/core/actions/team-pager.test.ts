// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { teamActions } from "./team";
import { reloadTeamUsersPage, resetTeamUsersPagerForTests } from "./team-pager";

/**
 * Roster search is a server query, not a filter of the current page: q is part of the pager query,
 * so a new term resets to page one and Next/Previous replay cursors with the same q.
 */

vi.mock("../../auth/org", () => ({
  requireStoreSlug: () => "yogastore",
}));

const USER = {
  userId: "u-1",
  email: "maya@example.com",
  displayName: "Maya Marketing",
  state: "USER_STATE_ACTIVE",
  role: "editor",
  mfaEnrolled: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let urls: string[];

function stubRoster(
  answer: (url: URL, index: number) => { items: unknown[]; nextCursor: string | null },
): void {
  urls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input), "http://noname.invalid");
      urls.push(String(input));
      return jsonResponse({ data: answer(url, urls.length - 1) });
    }),
  );
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetTeamUsersPagerForTests();
  document.cookie = "__Host-nn_csrf=team-pager-token-csrf; Path=/; Secure";
});

afterEach(() => {
  resetTeamUsersPagerForTests();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  vi.unstubAllGlobals();
});

describe("team roster server search paging", () => {
  it("sends q to the server, resets to page one on a new search, and replays cursor history", async () => {
    stubRoster((url) => {
      if (url.searchParams.get("q") === "Finance") {
        return { items: [], nextCursor: null };
      }
      if (url.searchParams.get("q") === "Marketing") {
        return url.searchParams.get("cursor") === "c2"
          ? { items: [USER, { ...USER, userId: "u-2" }], nextCursor: null }
          : { items: [USER], nextCursor: "c2" };
      }
      return { items: [USER], nextCursor: "all-c2" };
    });
    const { state, setState } = harness();

    await reloadTeamUsersPage(setState, "reload");
    expect(new URL(urls[0]!, "http://noname.invalid").searchParams.has("q")).toBe(false);

    await teamActions.searchTeamUsers({ q: "  Marketing  " }, setState);
    let parsed = new URL(urls[1]!, "http://noname.invalid");
    expect(parsed.searchParams.get("q")).toBe("Marketing");
    expect(parsed.searchParams.has("cursor")).toBe(false);
    expect(state[ADMIN_STATE.team.users]).toEqual([USER]);
    expect(state[ADMIN_STATE.team.nextCursor]).toBe("c2");
    expect(state[ADMIN_STATE.team.query]).toBe("Marketing");
    expect(state[ADMIN_STATE.team.pageCursors]).toEqual([null]);

    await teamActions.changeTeamUsersPage({ direction: "next" }, setState);
    parsed = new URL(urls[2]!, "http://noname.invalid");
    expect(parsed.searchParams.get("q")).toBe("Marketing");
    expect(parsed.searchParams.get("cursor")).toBe("c2");
    expect(state[ADMIN_STATE.team.users]).toHaveLength(2);
    expect(state[ADMIN_STATE.team.pageCursors]).toEqual([null, "c2"]);

    await teamActions.changeTeamUsersPage({ direction: "previous" }, setState);
    parsed = new URL(urls[3]!, "http://noname.invalid");
    expect(parsed.searchParams.get("q")).toBe("Marketing");
    expect(parsed.searchParams.has("cursor")).toBe(false);
    expect(state[ADMIN_STATE.team.pageCursors]).toEqual([null]);

    await teamActions.searchTeamUsers({ q: "Finance" }, setState);
    parsed = new URL(urls[4]!, "http://noname.invalid");
    expect(parsed.searchParams.get("q")).toBe("Finance");
    expect(parsed.searchParams.has("cursor")).toBe(false);
    expect(state[ADMIN_STATE.team.users]).toEqual([]);
    expect(state[ADMIN_STATE.team.pageCursors]).toEqual([null]);
    expect(state[ADMIN_STATE.team.query]).toBe("Finance");
  });

  it("keeps the search query when a mutation reconciles the current roster page", async () => {
    stubRoster((url) => {
      if (url.pathname.endsWith("/role")) return { items: [], nextCursor: null };
      return { items: [USER], nextCursor: "c2" };
    });
    const { state, setState } = harness();

    await teamActions.searchTeamUsers({ q: "Marketing" }, setState);
    await teamActions.updateTeamUserRole({ userId: "u-1", role: "publisher" }, setState);

    expect(urls[0]).toContain("q=Marketing");
    const refresh = new URL(urls[2]!, "http://noname.invalid");
    expect(refresh.pathname).toBe("/api/auth/yogastore/users");
    expect(refresh.searchParams.get("q")).toBe("Marketing");
    expect(refresh.searchParams.has("cursor")).toBe(false);
    expect(state[ADMIN_STATE.team.query]).toBe("Marketing");
  });
});
