// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeAccessState, useAdminRouteState } from "./admin-access";
import { invalidateSessionSnapshot } from "./session-snapshot";
import type { AuthSessionStatus } from "./team-users";

/**
 * AUTH-03 / ADMIN-ACCESS §5.1: "may not" and "could not establish what you may do" are different answers.
 *
 * A boolean affordance made an unavailable session read (the `/session` request failed, timed out or came back empty)
 * indistinguishable from a denial, and the panel printed a role message for a page the server had already projected
 * in. The state graph below must report the unknown as `unavailable`, and the retry must actually re-issue the read.
 * The read itself is shared (H2): every consumer on the page gets one `/session` answer.
 */

const hoisted = vi.hoisted(() => ({
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
}));

vi.mock("./team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.reads.push({ resolve, reject });
      }),
  };
});

const GRANTED: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["flags:write"],
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

const DENIED: AuthSessionStatus = {
  ...GRANTED,
  roles: [],
  permissions: [],
};

type ProbeResult = { state: string; allowed: boolean; session: AuthSessionStatus | null };

let container: HTMLDivElement;
let root: Root;
let latest: ProbeResult | null = null;

function Probe({ retryRef }: { retryRef: { current: (() => void) | null } }) {
  const result = useAdminRouteState("flags");
  retryRef.current = result.retry;
  latest = { state: result.state, allowed: result.allowed, session: result.session };
  return <span data-testid="state">{result.state}</span>;
}

async function render(retryRef: { current: (() => void) | null }): Promise<void> {
  await act(async () => {
    root.render(<Probe retryRef={retryRef} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l58-csrf; Path=/; Secure";
  // The shared snapshot is module state: every test starts from an invalidated read, like a fresh document.
  invalidateSessionSnapshot();
  hoisted.reads = [];
  latest = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  sessionStorage.clear();
  invalidateSessionSnapshot();
});

describe("useAdminRouteState", () => {
  it("is loading until the session read settles", async () => {
    const retryRef: { current: (() => void) | null } = { current: null };
    await render(retryRef);

    expect(latest?.state).toBe("loading");
    expect(latest?.allowed).toBe(false);
  });

  it("is allowed when the session satisfies the route rule", async () => {
    const retryRef: { current: (() => void) | null } = { current: null };
    await render(retryRef);
    await act(async () => {
      for (const read of hoisted.reads) read.resolve(GRANTED);
      await Promise.resolve();
    });

    expect(latest?.state).toBe("allowed");
    expect(latest?.allowed).toBe(true);
  });

  it("is denied when a verified session does not satisfy the rule", async () => {
    const retryRef: { current: (() => void) | null } = { current: null };
    await render(retryRef);
    await act(async () => {
      for (const read of hoisted.reads) read.resolve(DENIED);
      await Promise.resolve();
    });

    expect(latest?.state).toBe("denied");
    expect(latest?.allowed).toBe(false);
  });

  it("is unavailable — not denied — when the read fails", async () => {
    const retryRef: { current: (() => void) | null } = { current: null };
    await render(retryRef);
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(latest?.state).toBe("unavailable");
    expect(latest?.allowed).toBe(false);
  });

  it("retries the read and reports the retried answer", async () => {
    const retryRef: { current: (() => void) | null } = { current: null };
    await render(retryRef);
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });
    expect(latest?.state).toBe("unavailable");
    const readsBefore = hoisted.reads.length;

    await act(async () => {
      retryRef.current?.();
    });
    // A retry is a new request, not a re-render of the old one.
    expect(hoisted.reads.length).toBeGreaterThan(readsBefore);

    await act(async () => {
      for (const read of hoisted.reads.slice(readsBefore)) read.resolve(GRANTED);
      await Promise.resolve();
    });

    expect(latest?.state).toBe("allowed");
  });

  it("shares one /session request between two consumers on the same page", async () => {
    // Two panels (or the page loader plus a panel) are two consumers of one authority. They used to read the endpoint
    // independently — two requests, and a window in which the shell and the panel disagreed.
    const retryRef: { current: (() => void) | null } = { current: null };
    await act(async () => {
      root.render(
        <div>
          <Probe retryRef={retryRef} />
          <Probe retryRef={{ current: null }} />
        </div>,
      );
    });

    expect(hoisted.reads).toHaveLength(1);

    await act(async () => {
      for (const read of hoisted.reads) read.resolve(GRANTED);
      await Promise.resolve();
    });
    expect(latest?.state).toBe("allowed");
  });
});

describe("platform route affordance", () => {
  it("does not grant the platform route from a tenant admin's permissions", () => {
    // Platform authority is a platform-project grant, not a tenant permission. A tenant admin session must not
    // satisfy the platform route rule even if it guesses the URL. The server's projection and the platform guard
    // are the enforcement; this is the client affordance reading the same route table.
    expect(routeAccessState("platform", false, GRANTED)).toBe("denied");
    expect(routeAccessState("platform", false, DENIED)).toBe("denied");
  });
});
