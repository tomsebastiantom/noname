// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { AudiencesAdmin } from "./AudiencesAdmin";

type AudiencesProps = Parameters<typeof AudiencesAdmin>[0]["props"];

/**
 * P2 (review round 2): the audiences panel bound the wrapper to one `useAdminSession()` and its body to a second one, so
 * one mount issued two `/session` requests. One read now feeds both affordances (edit needs `tenant:manage`, the
 * aggregate metrics need `analytics:view`), and an unavailable read is shown as the shared notice instead of silently
 * hiding the metrics.
 */

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (e: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: async () => undefined }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.reads.push({ resolve, reject });
      }),
  };
});

const LABELS = {
  title: "Audiences",
  description: null,
  loadingLabel: "Loading audiences…",
  forbiddenLabel: "Audiences require the tenant administrator role.",
} as unknown as AudiencesProps;

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<AudiencesAdmin props={LABELS} emit={() => {}} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.reads = [];
  hoisted.state = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  invalidateSessionSnapshot();
});

describe("AudiencesAdmin session read", () => {
  it("issues exactly one session request for a mount", async () => {
    await renderPanel();

    expect(hoisted.reads).toHaveLength(1);
  });

  it("shows the unverified notice instead of a role message when the read fails", async () => {
    await renderPanel();
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.forbiddenLabel);
  });
});
