// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentsAdminForm } from "./AgentsAdminForm";
import type { AgentsAdminLabels } from "./agents-admin-labels";

/**
 * R1 (review round 2): the agents panel kept its **own** `/session` read in a mount effect, in addition to the route
 * state the wrapper reads. A failed read therefore emptied the ownership set and rendered
 * "Task review requires store admin or ownership…" — AUTH-03 one level down — and doubled the request per mount.
 *
 * One session read. Unavailable → the shared "We couldn't check your access." + Retry, never the ownership message.
 * The task list still stays hidden: ownership scoping needs a verified identity, it just must not lie about why.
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

vi.mock("../../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/agents")>();
  return {
    ...actual,
    loadAgentBudget: async () => null,
    saveAgentBudget: async () => undefined,
  };
});

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return { ...actual, fetchScopeCollections: async () => [] };
});

const LABELS = {
  title: "Agents",
  description: null,
  loadingLabel: "Loading agents…",
  forbiddenLabel: "Agents require the content draft or agent manager role.",
  tasksSectionTitle: "Tasks",
  tasksSectionDescription: "Agent runs and their review state.",
  tasksForbiddenLabel:
    "Task review requires store admin or ownership of the agent linked to the task.",
  emptyTasksMessage: "No agent tasks yet.",
  budgetSectionTitle: "Budget",
  budgetSpendLabel: "Spend",
  budgetBudgetLabel: "Monthly budget",
  budgetRunCeilingLabel: "Run ceiling",
  budgetWarnLabel: "Warn at percent",
  budgetInflightLabel: "In-flight runs",
  budgetInflightStopLabel: "Stop",
  budgetInflightFinishLabel: "Finish",
  budgetSaveLabel: "Save budget",
  budgetSavedLabel: "Saved",
} as unknown as AgentsAdminLabels;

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

/** A verified staff session that may open the agents panel (content draft) but not manage every agent. */
const DRAFTER: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["editor"],
  permissions: ["content:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
  avatarUrl: null,
  avatarVersion: null,
  avatarVisibility: "team",
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.reads = [];
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [],
    [ADMIN_STATE.agents.tasks]: [],
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.agents.error]: null,
    [ADMIN_STATE.agents.mintedToken]: null,
    [ADMIN_STATE.agents.mintedTokenExpiresAt]: null,
    [ADMIN_STATE.agents.selectedTaskId]: null,
    [ADMIN_STATE.agents.selectedTaskDetail]: null,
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

describe("AgentsAdminForm session read", () => {
  it("issues exactly one session request when the panel mounts", async () => {
    await renderPanel();

    expect(hoisted.reads).toHaveLength(1);
  });

  it("renders the unverified notice, not the ownership role message, when the read fails", async () => {
    await renderPanel();
    await failAll();

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.tasksForbiddenLabel);
    // The task list stays hidden: ownership scoping needs a verified identity.
    expect(container.textContent).not.toContain(LABELS.emptyTasksMessage);
  });

  it("keeps the ownership message for a verified session that holds neither capability nor an agent", async () => {
    await renderPanel();
    await settleAll(DRAFTER);

    expect(container.textContent).toContain(LABELS.tasksForbiddenLabel);
    expect(container.textContent).not.toContain("We couldn't check your access.");
  });
});
