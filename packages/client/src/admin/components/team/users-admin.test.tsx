// @vitest-environment happy-dom
import { adminAccessSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus, TeamUser } from "../../../auth/team-users";
import { UnconfirmedTeamMutationError } from "../../../core/actions/team";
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
    ((binding: { action: string; params?: Record<string, unknown> }) => Promise<void>) | undefined,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  accessPage: { items: [], nextCursor: null } as {
    items: Array<Record<string, unknown>>;
    nextCursor: string | null;
  },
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
    fetchTeamUserAccess: async () => hoisted.accessPage as never,
  };
});

function usersSpecProps(): Record<string, unknown> {
  const spec = adminAccessSpec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find((element) => element.type === "UsersAdminForm");
  if (!panel?.props) throw new Error("the admin_access People element has no props");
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
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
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

async function renderPanel(
  users: TeamUser[],
  overrides: Record<string, unknown> = {},
  state: Record<string, unknown> = {},
): Promise<void> {
  hoisted.state = {
    [ADMIN_STATE.team.users]: users,
    [ADMIN_STATE.team.loading]: false,
    [ADMIN_STATE.team.error]: null,
    [ADMIN_STATE.team.inviteWarnings]: [],
    ...state,
  };
  await act(async () => {
    root.render(
      <UsersAdminForm props={{ ...usersSpecProps(), ...overrides } as never} emit={() => {}} />,
    );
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

function rowFor(userId: string): HTMLTableRowElement {
  const row = [...container.querySelectorAll("tbody tr")].find((candidate) =>
    (candidate.textContent ?? "").includes(`${userId}@example.com`),
  );
  if (!row) throw new Error(`no table row for ${userId}`);
  return row as HTMLTableRowElement;
}

async function openDrawer(userId: string): Promise<void> {
  await click(rowFor(userId));
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l59-token-csrf; Path=/; Secure";
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.dispatches = [];
  hoisted.reads = [];
  hoisted.execute = undefined;
  hoisted.accessPage = { items: [], nextCursor: null };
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

describe("UsersAdminForm invite action", () => {
  it("shows the typed welcome warning beside the roster when the invite response warned", async () => {
    await renderPanel(
      [member("user-1", "admin")],
      {},
      {
        [ADMIN_STATE.team.inviteWarnings]: [
          "The welcome email was not queued: this tenant has no published welcome notification template.",
        ],
      },
    );

    expect(container.textContent).toContain(
      "The welcome email was not queued: this tenant has no published welcome notification template.",
    );
  });

  it("opens the invite drawer from a button, submits, closes it and reports success on the page", async () => {
    await renderPanel([member("user-1", "admin")]);
    await settle(ADMIN_SESSION);
    const opener = buttonByText("Invite member");
    expect(opener).toBeTruthy();
    opener?.focus();
    await click(opener);

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Invite team member");
    expect(document.activeElement?.id).toBe("invite-email");

    const email = container.querySelector<HTMLInputElement>("#invite-email");
    if (!email) throw new Error("the invite email field is missing");
    await act(async () => {
      typeInto(email, "new@example.com");
      await Promise.resolve();
    });
    await click(buttonByText("Send invite"));

    expect(hoisted.dispatches).toContainEqual({
      action: "inviteTeamUser",
      params: {
        email: "new@example.com",
        givenName: undefined,
        familyName: undefined,
        role: "editor",
      },
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain(
      "Invite sent — they will receive an email to set their password.",
    );
    expect(document.activeElement).toBe(opener);
  });

  it("keeps the drawer open and shows a server refusal instead of closing it", async () => {
    hoisted.execute = async (binding) => {
      if (binding.action === "inviteTeamUser") throw new Error("User already exists");
    };
    await renderPanel([member("user-1", "admin")]);
    await settle(ADMIN_SESSION);
    await click(buttonByText("Invite member"));
    const email = container.querySelector<HTMLInputElement>("#invite-email");
    if (!email) throw new Error("the invite email field is missing");
    await act(async () => {
      typeInto(email, "new@example.com");
      await Promise.resolve();
    });
    await click(buttonByText("Send invite"));

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain("User already exists");
  });

  it("closes the invite drawer with Escape and restores focus to the opener", async () => {
    await renderPanel([member("user-1", "admin")]);
    await settle(ADMIN_SESSION);
    const opener = buttonByText("Invite member");
    opener?.focus();
    await click(opener);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("wraps Tab focus inside the invite drawer", async () => {
    await renderPanel([member("user-1", "admin")]);
    await settle(ADMIN_SESSION);
    await click(buttonByText("Invite member"));
    const dialog = container.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("the invite drawer did not open");
    const focusables = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ];
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(first);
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
    expect(dialog?.textContent).toContain("Open Folder access");
    expect(dialog?.textContent).toContain("Deactivate");
    expect(dialog?.textContent).toContain("Reset MFA");
    expect(dialog?.textContent).toContain("Send password reset");
    expect(dialog?.textContent).toContain("Remove from store");
    expect(dialog?.textContent).toContain("Deleting an account is not available yet");
    // No delete control at all.
    expect(buttonByText("Delete")).toBeNull();
  });

  it("shows a direct document grant and says where direct document access is managed", async () => {
    hoisted.accessPage = {
      items: [
        { kind: "team", slug: "alpha", label: "Alpha" },
        { kind: "collection", id: "col-1", slug: "alpha-folder", label: "Alpha folder" },
        { kind: "document", id: "doc-1", slug: "welcome", label: "Welcome guide" },
      ],
      nextCursor: null,
    };
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");
    await act(async () => {
      await Promise.resolve();
    });

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain("Teams, folders & documents");
    expect(dialog.textContent).toContain("Documents");
    expect(dialog.textContent).toContain("Welcome guide");
    expect(dialog.textContent).toContain("direct document access on the document");
    expect(dialog.textContent).not.toContain("Object access is managed in Access → Folder access.");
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

  it("edits a display name and removes a member from the store", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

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

    // Remove last: it closes the drawer (and the next test covers the page-level outcome).
    await click(buttonByText("Remove from store"));
    expect(hoisted.dispatches).toContainEqual({
      action: "removeTeamUserFromStore",
      params: { userId: "e1" },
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

describe("UsersAdminForm unknown outcomes (BUG-ADMIN-1)", () => {
  it("says it couldn't confirm when the mutation never answered — and never claims success", async () => {
    hoisted.execute = async (binding) => {
      if (binding.action === "deactivateTeamUser") {
        // What the action throws after it re-read the roster: the edge timed out, the write may have happened.
        throw new UnconfirmedTeamMutationError("refreshed");
      }
    };
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Deactivate"));

    expect(container.textContent).toContain("Couldn't confirm — list refreshed.");
    expect(container.textContent).not.toContain("Member deactivated.");
  });

  it("asks for a reload when the re-read failed too, instead of faking an outcome", async () => {
    hoisted.execute = async () => {
      throw new UnconfirmedTeamMutationError("unreadable");
    };
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Deactivate"));

    expect(container.textContent).toContain("Couldn't confirm — reload the page.");
    expect(container.textContent).not.toContain("Member deactivated.");
  });

  it("takes both sentences from the spec, not from the component", async () => {
    hoisted.execute = async () => {
      throw new UnconfirmedTeamMutationError("refreshed");
    };
    await renderPanel([member("user-1", "admin"), member("e1", "editor")], {
      actionUnconfirmedRefreshedMessage: "Unclear — press reload.",
    });
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Deactivate"));

    expect(container.textContent).toContain("Unclear — press reload.");
    expect(container.textContent).not.toContain("Couldn't confirm — list refreshed.");
  });
});

describe("UsersAdminForm lifecycle states", () => {
  it.each(["USER_STATE_INITIAL", "USER_STATE_SUSPENDED"])(
    "offers no lifecycle control for %s and says why",
    async (state) => {
      await renderPanel([member("user-1", "admin"), member("e1", "editor", state)]);
      await settle(ADMIN_SESSION);
      await openDrawer("e1");

      const dialog = container.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain(state.replace("USER_STATE_", "").toLowerCase());
      expect(buttonByText("Deactivate")).toBeNull();
      expect(buttonByText("Reactivate")).toBeNull();
      expect(dialog?.textContent).toContain("can't be deactivated, reactivated, or unlocked");
      expect(dialog?.textContent).toContain("unlocked");
    },
  );

  it("offers Unlock for a LOCKED member and dispatches the unlock action", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor", "USER_STATE_LOCKED")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("locked");
    expect(buttonByText("Deactivate")).toBeNull();
    expect(buttonByText("Reactivate")).toBeNull();

    await click(buttonByText("Unlock"));
    expect(hoisted.dispatches).toContainEqual({
      action: "unlockTeamUser",
      params: { userId: "e1" },
    });
  });

  it("renders unknown MFA state as Unknown, never Off", async () => {
    await renderPanel([
      member("user-1", "admin"),
      member("e1", "editor", "USER_STATE_ACTIVE", { mfaEnrolled: null }),
    ]);
    await settle(ADMIN_SESSION);

    expect(rowFor("e1").textContent).toContain("Unknown");
    expect(rowFor("e1").textContent).not.toContain("Off");

    await openDrawer("e1");
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Unknown");
    expect(dialog?.textContent).not.toContain("Off");
  });
});

describe("UsersAdminForm copy comes from the spec", () => {
  it("renders the spec's last-admin reason instead of component copy", async () => {
    await renderPanel([member("user-1", "admin")], {
      lastAdminReason: "Promote a second admin first.",
    });
    await settle(ADMIN_SESSION);
    await openDrawer("user-1");

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Promote a second admin first.");
    expect(dialog?.textContent).not.toContain("Add another admin first.");
  });

  it("shows a page-level success notice when remove-from-store closes the drawer", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    await openDrawer("e1");

    await click(buttonByText("Remove from store"));

    // Removing the member refreshes the roster, so the drawer must not be the only place the outcome lives.
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("Member removed from the store.");
  });
});

describe("UsersAdminForm keyboard path", () => {
  it("makes an onRowClick row focusable, names it, and opens the drawer with Enter and Space", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);

    const row = rowFor("e1");
    expect(row.tabIndex).toBe(0);
    expect(row.getAttribute("aria-label")).toContain("e1@example.com");
    // The row opens a dialog and says so before activation.
    expect(row.getAttribute("aria-haspopup")).toBe("dialog");

    await act(async () => {
      row.focus();
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();

    await click(buttonByText("Close"));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    // Closing returns the keyboard user to the row they opened, not to the top of the document.
    expect(document.activeElement).toBe(row);

    await act(async () => {
      row.focus();
      row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it("focuses Close on open and returns focus to the row when Escape closes the drawer", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    const row = rowFor("e1");
    await openDrawer("e1");

    const close = buttonByText("Close");
    expect(close).toBeTruthy();
    expect(document.activeElement).toBe(close);

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("returns focus to the row after the mouse path too", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await settle(ADMIN_SESSION);
    const row = rowFor("e1");
    await openDrawer("e1");

    await click(buttonByText("Close"));
    expect(document.activeElement).toBe(row);
  });

  it("shows one access notice and one write scope in the drawer, not one per section", async () => {
    await renderPanel([member("user-1", "admin"), member("e1", "editor")]);
    await failRead();
    await openDrawer("e1");

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.querySelectorAll("fieldset")).toHaveLength(1);
    const notices = dialog.textContent?.match(/We couldn't check your access\./g) ?? [];
    expect(notices).toHaveLength(1);
  });
});
