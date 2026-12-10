// @vitest-environment happy-dom
import { layoutEntry } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ScopeAdminForm } from "./ScopeAdminForm";

/**
 * Content access (ADMIN-ACCESS §5.1/§5.6; L59): the page renders because the server projected it in. Only the write
 * surface is gated, and an unverifiable session gets "we couldn't check" + Retry — never the old forbidden role page.
 */
const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: async () => {} }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return {
    ...actual,
    fetchTeamMembers: async () => [],
  };
});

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

function scopeSpecProps(): Record<string, unknown> {
  const layout = layoutEntry("admin_scope");
  if (!layout) throw new Error('the layout catalogue has no "admin_scope" entry');
  const spec = layout.spec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find((element) => element.type === "ScopeAdminForm");
  if (!panel?.props) throw new Error("the admin_scope panel element has no props");
  return panel.props;
}

let container: HTMLDivElement;
let root: Root;

async function renderPage(): Promise<void> {
  hoisted.state = {
    "/admin/scope/collections": [],
    "/admin/scope/teams": [],
    "/admin/scope/bindings": [],
    "/admin/scope/agentBindings": [],
    "/admin/scope/loading": false,
    "/admin/scope/error": null,
    "/admin/team/users": [],
  };
  await act(async () => {
    root.render(<ScopeAdminForm props={scopeSpecProps() as never} emit={() => {}} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l59-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.reads = [];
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

describe("ScopeAdminForm access split", () => {
  it("renders the page and a retry when the session cannot be verified, not a role message", async () => {
    await renderPage();
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Folders");
    expect(container.textContent).toContain("Teams");
    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).toContain("Retry");
    expect(container.textContent).not.toContain(
      "Content access requires store admin or access manager",
    );
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
  });

  it("keeps the write controls for a session that holds the capability", async () => {
    await renderPage();
    await act(async () => {
      for (const read of hoisted.reads)
        read.resolve({
          userId: "user-1",
          requireMfaForAdmin: false,
          mfaEnrolled: false,
          roles: ["admin"],
          permissions: ["auth:manage", "scope:manage"],
          teamRole: "admin",
          email: "admin@example.com",
          displayName: "Ada Admin",
          avatarUrl: null,
          avatarVersion: null,
          avatarVisibility: "team",
        });
      await Promise.resolve();
    });

    expect(container.querySelector("fieldset")?.disabled).toBe(false);
    expect(container.textContent).not.toContain("We couldn't check your access.");
  });
});
