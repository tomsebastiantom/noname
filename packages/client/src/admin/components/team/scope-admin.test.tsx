// @vitest-environment happy-dom
import { adminAccessSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus, TeamUser } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { ScopeAdminForm } from "./ScopeAdminForm";

/**
 * Content access (ADMIN-ACCESS §5.1/§5.6; L59): the page renders because the server projected it in. Only the write
 * surface is gated, and an unverifiable session gets "we couldn't check" + Retry — never the old forbidden role page.
 */
const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return {
    ...actual,
    fetchTeamMembers: async () => ({ items: [], nextCursor: null }),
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

function scopeSpecProps(section: "teams" | "folder-access"): Record<string, unknown> {
  const spec = adminAccessSpec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find(
    (element) => element.type === "ScopeAdminForm" && element.props?.section === section,
  );
  if (!panel?.props) throw new Error(`the admin_access ${section} element has no props`);
  return panel.props;
}

let container: HTMLDivElement;
let root: Root;

async function renderPage(
  section: "teams" | "folder-access" = "teams",
  overrides: Record<string, unknown> = {},
): Promise<void> {
  hoisted.state = {
    "/admin/scope/collections": [],
    "/admin/scope/teams": [],
    "/admin/scope/bindings": [],
    "/admin/scope/agentBindings": [],
    "/admin/scope/loading": false,
    "/admin/scope/error": null,
    "/admin/team/users": [],
    ...overrides,
  };
  await act(async () => {
    root.render(<ScopeAdminForm props={scopeSpecProps(section) as never} emit={() => {}} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l59-token-csrf; Path=/; Secure";
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.dispatches = [];
  hoisted.reads = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  invalidateSessionSnapshot();
});

describe("ScopeAdminForm access split", () => {
  it("renders the page and a retry when the session cannot be verified, not a role message", async () => {
    await renderPage("teams");
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Teams");
    expect(container.textContent).toContain("Team membership");
    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).toContain("Retry");
    expect(container.textContent).not.toContain(
      "Content access requires store admin or access manager",
    );
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
  });

  it("keeps the write controls for a session that holds the capability", async () => {
    await renderPage("teams");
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
          avatarVisibility: "team",
          expiresAt: 1_800_000_000_000,
        });
      await Promise.resolve();
    });

    expect(container.querySelector("fieldset")?.disabled).toBe(false);
    expect(container.textContent).not.toContain("We couldn't check your access.");
  });

  it("keeps folder creation and folder access off the Teams tab, and membership off Folder access", async () => {
    await renderPage("folder-access");
    expect(container.textContent).toContain("Folder access");
    expect(container.textContent).toContain("Folders");
    expect(container.textContent).not.toContain("Team membership");
  });
});

const PERSON_ONE: TeamUser = {
  userId: "user-1",
  email: "maya@example.com",
  displayName: "Maya Marketing",
  state: "USER_STATE_ACTIVE",
  role: "editor",
  mfaEnrolled: false,
};

const PERSON_TWO: TeamUser = {
  userId: "user-2",
  email: "ada@example.com",
  displayName: "Ada Admin",
  state: "USER_STATE_ACTIVE",
  role: "admin",
  mfaEnrolled: false,
};

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function click(target: HTMLElement | null): Promise<void> {
  await act(async () => {
    target?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("ScopeAdminForm roster search and selection safety", () => {
  it("submits the roster search to the server and clears any prior selection", async () => {
    await renderPage("teams", {
      [ADMIN_STATE.team.users]: [PERSON_ONE, PERSON_TWO],
      [ADMIN_STATE.team.query]: "",
      [ADMIN_STATE.team.nextCursor]: "cursor-2",
      [ADMIN_STATE.team.pageCursors]: [null],
    });
    const options = [...container.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
    expect(options).toHaveLength(2);
    await click(options[0] ?? null);
    await click(options[1] ?? null);
    expect(container.textContent).toContain("2 selected");

    const input = container.querySelector<HTMLInputElement>("#scope-add-person");
    if (!input) throw new Error("the roster search input is missing");
    await act(async () => {
      typeInto(input, "  Marketing  ");
      await Promise.resolve();
    });
    const form = input.closest("form");
    if (!form) throw new Error("the roster search form is missing");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hoisted.dispatches).toContainEqual({
      action: "searchTeamUsers",
      params: { q: "Marketing" },
    });
    expect(container.textContent).not.toContain("2 selected");
    const grant = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("people to team"),
    );
    expect(grant?.disabled).toBe(true);
  });

  it("clears the selected ids before moving the roster to another page", async () => {
    await renderPage("teams", {
      [ADMIN_STATE.team.users]: [PERSON_ONE],
      [ADMIN_STATE.team.query]: "",
      [ADMIN_STATE.team.nextCursor]: "cursor-2",
      [ADMIN_STATE.team.pageCursors]: [null],
    });
    const option = container.querySelector<HTMLButtonElement>('button[role="option"]');
    await click(option);
    expect(container.textContent).toContain("1 selected");

    const next = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Next" && !button.disabled,
    );
    if (!next) throw new Error("the roster Next button is missing");
    await click(next);

    expect(hoisted.dispatches).toContainEqual({
      action: "changeTeamUsersPage",
      params: { direction: "next" },
    });
    expect(container.textContent).not.toContain("1 selected");
    const grant = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("people to team"),
    );
    expect(grant?.disabled).toBe(true);
  });
});
