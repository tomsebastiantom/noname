// @vitest-environment happy-dom
import { layoutEntry } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthSessionStatus, TeamUser } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { UsersAdminForm } from "./UsersAdminForm";

/**
 * Team members (ADMIN-ACCESS §5.5; L59): a row opens a person's detail, and every lifecycle control is an affordance
 * over L57's server rules — the server remains the authority, the client only disables what the server would refuse.
 *
 * The panel renders for a page the server projected in; a failed session read is "we couldn't check", never a role
 * message. Server refusals (409 already deactivated, 400 last admin) reach the operator verbatim.
 */
const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
  execute: undefined as
    | ((binding: { action: string; params?: Record<string, unknown> }) => Promise<void>)
    | undefined,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
      await hoisted.execute?.(binding);
    },
  }),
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

function usersSpecProps(): Record<string, unknown> {
  const layout = layoutEntry("admin_users");
  if (!layout) throw new Error('the layout catalogue has no "admin_users" entry');
  const spec = layout.spec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find((element) => element.type === "UsersAdminForm");
  if (!panel?.props) throw new Error("the admin_users panel element has no props");
  return panel.props;
}

const ADMIN_SESSION: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["auth:manage", "scope:manage"],
  teamRole: "admin",
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarUrl: null,
};

function member(
  userId: string,
  role: TeamUser["role"],
  state = "USER_STATE_ACTIVE",
  overrides: Partial<TeamUser> = {},
): TeamUser {
  return {
    userId,
    email: `${userId}@example.com`,
    displayName: userId.toUpperCase(),
    state,
    role,
    mfaEnrolled: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function renderPanel(users: TeamUser[]): Promise<void> {
  hoisted.state = {
    [ADMIN_STATE.team.users]: users,
    [ADMIN_STATE.team.loading]: false,
    [ADMIN_STATE.team.error]: null,
  };
  await act(async () => {
    root.render(<UsersAdminForm props={usersSpecProps() as never} emit={() => {}} />);
  });
}

async function settle(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

async function failRead(): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
    await Promise.resolve();
  });
}

function buttonByText(text: string): HTMLButtonElement | null {
  return (
    ([...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined) ?? null
  );
}

async function click(button: HTMLElement | null): Promise<void> {
  await act(async () => {
    button?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function openDrawer(userId: string): Promise<void> {
  const rows = [...container.querySelectorAll("tbody tr")];
  const row = rows.find((candidate) =>
    (candidate.textContent ?? "").includes(`${userId}@example.com`),
  );
  expect(row, `row for ${userId}`).toBeTruthy();
  await click(row as HTMLElement);
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l59-token");
  hoisted.dispatches = [];
  hoisted.reads = [];
  hoisted.execute = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
});

describe("UsersAdminForm page affords the read surface", () => {
  it("renders the team table when the session cannot be verified, with a retry instead of a role message", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await failRead();

    expect(container.textContent).toContain("user-1@example.com");
    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).toContain("Retry");
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
  });

  it("marks the current user with a You badge", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);

    expect(container.textContent).toContain("You");
  });
});

describe("UsersAdminForm detail drawer", () => {
  it("opens on a row click with identity, role, access summary and the deferred-delete notice", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain("E1");
    expect(dialog?.textContent).toContain("e1@example.com");
    expect(dialog?.textContent).toContain("active");
    expect(dialog?.textContent).toContain("Open Content access");
    expect(dialog?.textContent).toContain("Deactivate");
    expect(dialog?.textContent).toContain("Reset MFA");
    expect(dialog?.textContent).toContain("Send password reset");
    expect(dialog?.textContent).toContain("Remove from store");
    expect(dialog?.textContent).toContain("Deleting an account is not available yet");
    // No delete control at all.
    expect(buttonByText("Delete")).toBeNull();
  });

  it("changes a role through the L57 role route", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    const select = container.querySelector('[role="dialog"] select') as HTMLSelectElement | null;
    expect(select).toBeTruthy();
    await act(async () => {
      if (select) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
        setter?.call(select, "publisher");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });

    expect(hoisted.dispatches).toContainEqual({
      action: "updateTeamUserRole",
      params: { userId: "e1", role: "publisher" },
    });
  });

  it("deactivates, resets MFA and sends a password reset for a member", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Deactivate"));
    await click(buttonByText("Reset MFA"));
    await click(buttonByText("Send password reset"));

    expect(hoisted.dispatches).toContainEqual({
      action: "deactivateTeamUser",
      params: { userId: "e1" },
    });
    expect(hoisted.dispatches).toContainEqual({
      action: "resetTeamUserMfa",
      params: { userId: "e1" },
    });
    expect(hoisted.dispatches).toContainEqual({
      action: "sendTeamUserPasswordReset",
      params: { userId: "e1" },
    });
  });

  it("removes a member from the store and edits a display name", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Remove from store"));
    expect(hoisted.dispatches).toContainEqual({
      action: "removeTeamUserFromStore",
      params: { userId: "e1" },
    });

    const input = container.querySelector('[role="dialog"] input') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    await act(async () => {
      if (input) typeInto(input, "Eve Editor");
      await Promise.resolve();
    });
    await click(buttonByText("Save name"));
    expect(hoisted.dispatches).toContainEqual({
      action: "updateTeamUserProfile",
      params: { userId: "e1", displayName: "Eve Editor" },
    });
  });

  it("reactivates an inactive member", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor", "USER_STATE_INACTIVE")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Reactivate"));
    expect(hoisted.dispatches).toContainEqual({
      action: "reactivateTeamUser",
      params: { userId: "e1" },
    });
  });
});

describe("UsersAdminForm guardrails", () => {
  it("disables self-deactivation and self-demotion for the last active admin with the reason", async () => {
    await renderPanel([member("user-1", "admin")]);
    await settle(ADMIN_SESSION);
    await openDrawer("user-1");

    const deactivate = buttonByText("Deactivate");
    expect(deactivate?.disabled).toBe(true);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Add another admin first",
    );

    const select = container.querySelector('[role="dialog"] select') as HTMLSelectElement | null;
    expect(select?.disabled).toBe(true);
  });

  it("allows self-demotion when another active admin remains", async () => {
    await renderPanel([member("user-1", "admin"), member("admin-2", "admin")]);
    await settle(ADMIN_SESSION);
    await openDrawer("user-1");

    const select = container.querySelector('[role="dialog"] select') as HTMLSelectElement | null;
    expect(select?.disabled).toBe(false);
    expect(buttonByText("Deactivate")?.disabled).toBe(false);
  });

  it("surfaces the server's 409 message verbatim", async () => {
    hoisted.execute = async (binding) => {
      if (binding.action === "deactivateTeamUser") {
        throw new Error("User is already deactivated");
      }
    };
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Deactivate"));

    expect(container.textContent).toContain("User is already deactivated");
  });
});
