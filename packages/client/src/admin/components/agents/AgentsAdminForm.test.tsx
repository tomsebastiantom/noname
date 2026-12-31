// @vitest-environment happy-dom
import { adminAgentsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentsAdminForm } from "./AgentsAdminForm";
import type { AgentsAdminLabels } from "./agents-admin-labels";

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

const LABELS = (() => {
  const spec = adminAgentsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentsAdminForm",
  );
  return (panel?.props ?? {}) as unknown as AgentsAdminLabels;
})();

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<AgentsAdminForm props={LABELS} emit={() => {}} />);
  });
}

async function settleAll(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

async function failAll(): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
    await Promise.resolve();
  });
}

/** A verified staff session that may open Agents but not manage every agent. */
const DRAFTER: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["editor"],
  permissions: ["content:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l70-token-csrf; Path=/; Secure";
  invalidateSessionSnapshot();
  hoisted.reads = [];
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [],
    [ADMIN_STATE.agents.registryNextCursor]: null,
    [ADMIN_STATE.agents.registryCursors]: [null],
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.agents.registryLoading]: false,
    [ADMIN_STATE.agents.error]: null,
    [ADMIN_STATE.agents.registryError]: null,
    [ADMIN_STATE.agents.mintedToken]: null,
    [ADMIN_STATE.agents.mintedTokenExpiresAt]: null,
    [ADMIN_STATE.agentPolicy.killSwitches]: [],
    [ADMIN_STATE.agentPolicy.killSwitchesLoading]: false,
    [ADMIN_STATE.agentPolicy.killSwitchesError]: null,
  };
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

describe("AgentsAdminForm", () => {
  it("issues exactly one session request when the panel mounts", async () => {
    await renderPanel();

    expect(hoisted.reads).toHaveLength(1);
  });

  it("renders the unverified notice when the shared access read fails", async () => {
    await renderPanel();
    await failAll();

    expect(container.textContent).toContain("We couldn't check your access.");
  });

  it("keeps the review and task-history surfaces out of the Agents inventory tab", async () => {
    await renderPanel();
    await settleAll(DRAFTER);

    expect(container.textContent).not.toContain("Needs review");
    expect(container.textContent).not.toContain("Per-agent policy");
    expect(container.textContent).not.toContain("Agent tasks");
    expect(container.textContent).toContain(LABELS.emptyRegistryMessage);
  });

  it("does not present an ownership-probe error as a registry read failure", async () => {
    hoisted.state[ADMIN_STATE.agents.error] = "probe down";
    await renderPanel();
    await settleAll(DRAFTER);

    expect(container.textContent).not.toContain("probe down");
    expect(container.textContent).toContain(LABELS.emptyRegistryMessage);
  });
});
