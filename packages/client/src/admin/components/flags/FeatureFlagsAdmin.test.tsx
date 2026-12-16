// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { FeatureFlagsAdmin } from "./FeatureFlagsAdmin";

/**
 * AUTH-03 / ADMIN-ACCESS §5.1, at the panel:
 *
 * The flags panel used to print its `forbiddenLabel` whenever the second, client-side session read failed — for a page
 * the edge had already projected in. The page must render (the server is the authority); only the write control is
 * gated, and an unverifiable session gets a retry, never a role message.
 */

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as string[],
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (e: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string }) => {
      hoisted.dispatches.push(binding.action);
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

const LABELS = {
  title: "Feature flags",
  description: null,
  loadingLabel: "Loading flags…",
  empty: "No flags",
  onLabel: "On",
  offLabel: "Off",
  togglingLabel: "Saving…",
  forbiddenLabel: "Feature flags require the flags manager role.",
  previousLabel: "Previous",
  nextLabel: "Next",
};

const FLAGS = [
  {
    id: "flag-1",
    orgId: "org-1",
    key: "checkout_v2",
    type: "boolean",
    description: "New checkout",
    defaultValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

const GRANTED: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["flags_manager"],
  permissions: ["flags:write"],
  email: "flags@example.com",
  displayName: "Flo Flags",
  avatarVisibility: "team",
};

const VIEWER: AuthSessionStatus = { ...GRANTED, roles: [], permissions: [] };

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<FeatureFlagsAdmin props={LABELS} emit={() => {}} />);
  });
}

async function settle(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

function toggleButton(): HTMLButtonElement | null {
  return [...container.querySelectorAll("button")].find((button) =>
    /turn (on|off)/i.test(button.textContent ?? ""),
  ) as HTMLButtonElement | null;
}

function writeScopeFieldset(): HTMLFieldSetElement | null {
  return container.querySelector("fieldset");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.dispatches = [];
  hoisted.reads = [];
  hoisted.state = {
    [ADMIN_STATE.flags.flags]: FLAGS,
    [ADMIN_STATE.flags.loading]: false,
    [ADMIN_STATE.flags.error]: null,
  };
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

describe("FeatureFlagsAdmin read/write split", () => {
  it("renders the readable page and a retry when the session cannot be verified", async () => {
    await renderPanel();
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    // The page is in the document, so it renders.
    expect(container.textContent).toContain("checkout_v2");
    // The write surface says the truth about the failed read — not that a role is missing.
    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.forbiddenLabel);
    expect(writeScopeFieldset()?.disabled).toBe(true);
  });

  it("keeps the write control for a session holding the capability", async () => {
    await renderPanel();
    await settle(GRANTED);

    expect(writeScopeFieldset()?.disabled).toBe(false);
    expect(container.textContent).not.toContain("We couldn't check your access.");

    await act(async () => {
      toggleButton()?.click();
      await Promise.resolve();
    });
    expect(hoisted.dispatches).toContain("toggleBooleanFlag");
  });

  it("renders the page read-only for a verified session without the capability", async () => {
    await renderPanel();
    await settle(VIEWER);

    expect(container.textContent).toContain("checkout_v2");
    expect(container.textContent).toContain("You can view this page but not change it.");
    expect(container.textContent).not.toContain(LABELS.forbiddenLabel);
    expect(writeScopeFieldset()?.disabled).toBe(true);
  });
});
