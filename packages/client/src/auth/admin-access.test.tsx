// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminRouteAccess, useAdminRouteState } from "./admin-access";
import type { AuthSessionStatus } from "./team-users";

/**
 * AUTH-03 / ADMIN-ACCESS §5.1: "may not" and "could not establish what you may do" are different answers.
 *
 * `useAdminRouteAccess` returned a boolean, so an unavailable session read (the `/session` request failed, timed out or
 * came back empty) was indistinguishable from a denial and the panel printed a role message for a page the server had
 * already projected in. The state graph below must report the unknown as `unavailable`, and the retry must actually
 * re-issue the read.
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
  avatarUrl: null,
  avatarVersion: null,
  avatarVisibility: "team",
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
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  hoisted.reads = [];
  latest = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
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
});

/**
 * P2 (review round 2): the deprecated boolean helper reported `true` for an **unavailable** session, so the team panels
 * (still L59's) rendered the full management UI with no notice whenever `/session` failed — a grant invented from an
 * unknown. Until L59 replaces them, `null` (the panels' loading branch) is the interim truth.
 */
function LegacyProbe({ valueRef }: { valueRef: { current: boolean | null | undefined } }) {
  valueRef.current = useAdminRouteAccess("users");
  return <span data-testid="legacy">{String(valueRef.current)}</span>;
}

async function renderLegacy(valueRef: { current: boolean | null | undefined }): Promise<void> {
  await act(async () => {
    root.render(<LegacyProbe valueRef={valueRef} />);
  });
}

describe("useAdminRouteAccess (deprecated, team panels)", () => {
  it("is null while loading", async () => {
    const valueRef: { current: boolean | null | undefined } = { current: undefined };
    await renderLegacy(valueRef);

    expect(valueRef.current).toBeNull();
  });

  it("is null — not a grant — when the session cannot be verified", async () => {
    const valueRef: { current: boolean | null | undefined } = { current: undefined };
    await renderLegacy(valueRef);
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(valueRef.current).toBeNull();
  });

  it("is true only when a verified session holds the capability", async () => {
    const valueRef: { current: boolean | null | undefined } = { current: undefined };
    await renderLegacy(valueRef);
    await act(async () => {
      for (const read of hoisted.reads) read.resolve({ ...GRANTED, permissions: ["auth:manage"] });
      await Promise.resolve();
    });

    expect(valueRef.current).toBe(true);
  });

  it("is false for a verified session without the capability", async () => {
    const valueRef: { current: boolean | null | undefined } = { current: undefined };
    await renderLegacy(valueRef);
    await act(async () => {
      for (const read of hoisted.reads) read.resolve(DENIED);
      await Promise.resolve();
    });

    expect(valueRef.current).toBe(false);
  });
});
