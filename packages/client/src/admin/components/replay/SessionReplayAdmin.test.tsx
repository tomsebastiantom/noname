// @vitest-environment happy-dom
import { adminReplaySpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { SessionReplayAdmin } from "./SessionReplayAdmin";

/**
 * DEF-WE-2 — the replay panel's retention controls must render for a `tenant:manage` admin.
 *
 * The defect: the panel kept its own copy of the session in the same mount effect that dispatches its two loads,
 * with `loadedRef` guarding re-runs and a `cancelled` flag on the fetch. `useActions()` hands out a **new**
 * `execute` on every dispatch (json-render memoises its action context over `loadingActions`), so mounting the panel
 * re-ran the effect, the cleanup cancelled the fetch it had just started, and the `loadedRef` early return meant no
 * second fetch was ever issued. A read that *succeeded* was dropped, `session` stayed `null`, and the card rendered
 * "Changing retention needs the tenant administrator role." for an admin holding `tenant:manage` (walk-e W14).
 *
 * These tests pin the behaviour, not the implementation: the panel reads the shared admin session, so a granted
 * session that lands **after** a re-render still produces the write controls, and a caller without `tenant:manage`
 * still gets the read-only card.
 */

const hoisted = vi.hoisted(() => ({
  /** json-render state, read by the panel through `useStateValue`. */
  state: {} as Record<string, unknown>,
  /** The actions the panel dispatched, in order. */
  dispatches: [] as string[],
  /** Full action bindings (params included) for pagination assertions. */
  bindings: [] as Array<{ action: string; params?: unknown }>,
  /** Session reads the shared hook started; the test decides when each settles. */
  sessionReads: [] as { resolve: (status: AuthSessionStatus) => void }[],
}));

vi.mock("@json-render/react", () => ({
  // The real provider's context value is a `useMemo` over `loadingActions`, so every dispatch changes `execute`
  // identity. Building a fresh object per render reproduces exactly that churn — the condition the defect needs.
  useActions: () => ({
    execute: async (binding: { action: string; params?: unknown }) => {
      hoisted.dispatches.push(binding.action);
      hoisted.bindings.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/team-users")>();
  return {
    ...actual,
    // Deferred on purpose: the test re-renders the panel while the read is still in flight, which is what a
    // json-render state update did on mount.
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve) => {
        hoisted.sessionReads.push({ resolve });
      }),
  };
});

function replaySpecProps(): Record<string, unknown> {
  const spec = adminReplaySpec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find(
    (element) => element.type === "SessionReplayAdmin",
  );
  if (!panel?.props) throw new Error("the admin_replay panel element has no props");
  return panel.props;
}

/** The session `GET /api/auth/<org>/session` returns for the walk's admin (26 permissions, `tenant:manage` among them). */
const GRANTED: AuthSessionStatus = {
  userId: "398655937177124900",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["session:replay", "tenant:manage"],
  teamRole: "admin",
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
};

/** A replay viewer: may open the panel, may not change the budget. */
const VIEWER: AuthSessionStatus = {
  ...GRANTED,
  roles: ["replay_viewer"],
  permissions: ["session:replay"],
  teamRole: "replay_viewer",
};

const RETENTION = {
  policy: {
    retentionDays: 90,
    maxBytes: 10 * 1024 ** 3,
    source: "tenant",
    state: "ok",
    updatedAt: "2026-12-09T04:39:29.478Z",
  },
  usage: {
    sessions: 27,
    chunks: 147,
    bytes: 611_249_964,
    unknownSizeChunks: 40,
    expiredSessions: 0,
    overCap: false,
  },
  storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "walk-e-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  window.history.replaceState({}, "", "/admin/settings/replay");
  hoisted.state = {
    [ADMIN_STATE.replay.sessions]: [],
    [ADMIN_STATE.replay.nextCursor]: null,
    [ADMIN_STATE.replay.pageCursors]: [null],
    [ADMIN_STATE.replay.loading]: false,
    [ADMIN_STATE.replay.error]: null,
    [ADMIN_STATE.replay.storage]: null,
    [ADMIN_STATE.replay.retention]: RETENTION,
    [ADMIN_STATE.replay.retentionLoading]: false,
    [ADMIN_STATE.replay.retentionSaving]: false,
    [ADMIN_STATE.replay.retentionSaved]: false,
    [ADMIN_STATE.replay.retentionError]: null,
    [ADMIN_STATE.replay.retentionApplied]: null,
    [ADMIN_STATE.replay.selectedSessionId]: null,
    [ADMIN_STATE.replay.playback]: null,
  };
  hoisted.dispatches = [];
  hoisted.bindings = [];
  hoisted.sessionReads = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  invalidateSessionSnapshot();
  window.history.replaceState({}, "", "/admin/settings/replay");
});

/** One render of the panel, as the spec renderer would mount it. */
function renderPanel(): Promise<void> {
  return act(async () => {
    root.render(<SessionReplayAdmin props={replaySpecProps() as never} emit={() => {}} />);
  });
}

function buttons(): string[] {
  return [...container.querySelectorAll("button")].map(
    (button) => button.textContent?.trim() ?? "",
  );
}

async function clickButton(text: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`No button with text "${text}"`);
  await act(async () => {
    button.click();
  });
}

function numberInputs(): HTMLInputElement[] {
  return [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
}

describe("SessionReplayAdmin retention affordance (DEF-WE-2)", () => {
  it("renders the save and apply controls once a granted session lands, even though the panel re-rendered first", async () => {
    await renderPanel();
    await clickButton("Retention");
    // The mount effect dispatched its two loads; the changed `execute` identity re-rendered the panel while the
    // session read was still in flight. On the parent this discarded the read for good.
    await renderPanel();
    expect(buttons()).not.toContain("Save");

    await act(async () => {
      for (const read of hoisted.sessionReads) read.resolve(GRANTED);
      await Promise.resolve();
    });

    expect(hoisted.sessionReads.length).toBeGreaterThan(0);
    expect(buttons()).toContain("Save");
    expect(buttons()).toContain("Apply retention now");
    // The inputs are editable: the card is not read-only for this caller.
    expect(numberInputs().map((input) => input.disabled)).toEqual([false, false]);
    expect(numberInputs().map((input) => input.value)).toEqual(["90", "10"]);
    expect(container.textContent).not.toContain("needs the tenant administrator role");
  });

  it("keeps the write controls after a later re-render of the same granted session", async () => {
    await renderPanel();
    await clickButton("Retention");
    await act(async () => {
      for (const read of hoisted.sessionReads) read.resolve(GRANTED);
      await Promise.resolve();
    });
    expect(buttons()).toContain("Save");

    // A later render (any json-render state update does this) must not lose the verified session.
    await renderPanel();

    expect(buttons()).toContain("Apply retention now");
    expect(numberInputs().map((input) => input.disabled)).toEqual([false, false]);
  });

  it("keeps the card read-only for a replay viewer without tenant:manage", async () => {
    await renderPanel();
    await clickButton("Retention");
    await act(async () => {
      for (const read of hoisted.sessionReads) read.resolve(VIEWER);
      await Promise.resolve();
    });

    expect(buttons()).not.toContain("Save");
    expect(buttons()).not.toContain("Apply retention now");
    expect(numberInputs().map((input) => input.disabled)).toEqual([true, true]);
    expect(container.textContent).toContain(
      "Changing retention needs the tenant administrator role.",
    );
  });

  it("says the session could not be verified instead of claiming the role is missing", async () => {
    await renderPanel();
    await clickButton("Retention");
    // The shared hook settles an unanswered read as "unknown" after its 8 s bound; then the controls stay read-only
    // but the copy must not tell an admin they lack a role they hold.
    await act(async () => {
      for (const read of hoisted.sessionReads) read.resolve(null as unknown as AuthSessionStatus);
      await Promise.resolve();
    });

    expect(buttons()).not.toContain("Save");
    expect(container.textContent).toContain("this session could not be verified");
  });
});

describe("SessionReplayAdmin recording & privacy card (UX-REPLAY-02)", () => {
  function currentPolicy(overrides: Record<string, unknown> = {}) {
    return {
      enabled: true,
      sampleRate: 0,
      zeroSamplingReason: "local-dev-host-only",
      maskAllInputs: true,
      alwaysMaskedInputTypes: ["password"],
      maskInputOptions: { text: true, password: true, hidden: true, file: true },
      maskedInputTypes: ["text", "password", "hidden", "file"],
      maxDurationMs: 600_000,
      maskTextClass: "noname-mask",
      blockClass: "noname-block",
      ignoreClass: "noname-ignore",
      privacy: {
        respectDoNotTrack: true,
        respectGlobalPrivacyControl: true,
        excludeBots: true,
      },
      ...overrides,
    };
  }

  it("reports 0% sampling as recording off instead of claiming playback is being recorded", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 0 });

    await renderPanel();

    const text = container.textContent ?? "";
    expect(text).toContain("Recording & privacy");
    expect(text).toContain("Recording off");
    expect(text).not.toContain("Recording on");
    expect(text).toContain("0% of eligible browser sessions are sampled for replay.");
    expect(text).toContain(
      "This deployment samples replay only on local development hosts, so no new recordings are captured here.",
    );
    expect(text).toContain("Input masking is on for this deployment.");
    expect(text).toContain("Password inputs are always masked.");
    expect(text).toContain("Masked input types: text, password, hidden, file.");
    expect(text).toContain(
      "Input types not listed above and checkbox/radio state are recorded as-is.",
    );
    expect(text).not.toContain("All form input values are masked by default.");
    expect(text).toContain("noname-mask");
    expect(text).toContain("noname-block");
    expect(text).toContain("noname-ignore");
    expect(text).toContain("only suppresses input events");
    expect(text).toContain("text and DOM changes inside it are still recorded");
    expect(text).not.toContain("noname-ignore ignores it");
    expect(text).toContain("What is captured");
    expect(text).toContain("DOM snapshots");
    expect(text).toContain("page URL including its query string");
    expect(text).toContain("Consent & configuration");
    expect(text).toContain("no per-tenant recording or consent setting");
    expect(text).toContain("Do Not Track is respected");
    expect(text).toContain("Global Privacy Control is respected");
    expect(text).toContain("Automated browsers are skipped.");
  });

  it("shows the local-dev 100% posture as recording on", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 1 });

    await renderPanel();

    expect(container.textContent).toContain("Recording on");
    expect(container.textContent).toContain("100% of eligible browser sessions are sampled");
    expect(container.textContent).not.toContain("This deployment samples replay only");
  });

  it("uses the off-copy when maskAllInputs is disabled rather than overclaiming", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      maskAllInputs: false,
      maskInputOptions: { password: true },
      maskedInputTypes: ["password"],
    });

    await renderPanel();

    expect(container.textContent).toContain(
      "Input masking is off for this deployment; only password inputs are masked.",
    );
    expect(container.textContent).toContain("Masked input types: password.");
    expect(container.textContent).not.toContain("All form input values are masked by default.");
  });

  it("renders the disabled state from the policy instead of a sample inference", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      enabled: false,
      sampleRate: 0,
      zeroSamplingReason: "replay-disabled",
    });

    await renderPanel();

    expect(container.textContent).toContain("Recording off");
    expect(container.textContent).toContain("Replay is disabled in this deployment.");
    expect(container.textContent).not.toContain("This deployment samples replay only");
  });

  it("renders Do Not Track, GPC and bot handling from the resolved policy", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      privacy: {
        respectDoNotTrack: false,
        respectGlobalPrivacyControl: false,
        excludeBots: false,
      },
    });

    await renderPanel();

    expect(container.textContent).toContain("Do Not Track is not respected by this deployment.");
    expect(container.textContent).toContain(
      "Global Privacy Control is not respected by this deployment.",
    );
    expect(container.textContent).toContain(
      "Automated browsers are not skipped by this deployment.",
    );
  });

  it("uses the configured-zero reason when no more specific reason is supplied", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      zeroSamplingReason: "deployment-zero-sample-rate",
    });

    await renderPanel();

    expect(container.textContent).toContain(
      "The deployment replay sample rate is 0%, so no new recordings are captured.",
    );
    expect(container.textContent).not.toContain("local development hosts");
  });

  it("links the card to the existing Retention tab", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy();

    await renderPanel();
    await clickButton("View retention policy");

    expect(container.textContent).toContain("Replay retention");
    const retentionTab = [...container.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === "Retention",
    );
    expect(retentionTab?.getAttribute("aria-selected")).toBe("true");
  });

  it("mounts the deployment policy read action", async () => {
    await renderPanel();

    expect(hoisted.dispatches).toContain("loadReplayPrivacy");
  });
});

const SESSION = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  chunkCount: 2,
  firstTimestamp: "2026-12-15T12:00:00.000Z",
  lastTimestamp: "2026-12-15T12:02:30.000Z",
  storageKeys: ["replays/org-1/11111111-1111-4111-8111-111111111111/a.json"],
  userId: "398655937177124900",
  userEmail: "admin@example.com",
  userDisplayName: "Ada Admin",
  identifiedMidSession: false,
  retentionExpired: false,
  available: true,
};

describe("SessionReplayAdmin session list", () => {
  it("renders one human session row and no storage or chunk controls", async () => {
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    await renderPanel();

    expect(container.textContent).toContain("Ada Admin <admin@example.com>");
    expect(container.textContent).not.toContain(SESSION.sessionId);
    expect(buttons()).not.toContain("Check storage");
    expect(buttons()).not.toContain("Load chunk");
    expect(container.textContent).not.toContain("Show unavailable recordings");
    expect(container.textContent).not.toContain("Only sessions with stored chunks");
  });

  it("selects a row through the URL and dispatches playback through the action", async () => {
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    await renderPanel();

    const row = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Ada Admin"),
    );
    if (!row) throw new Error("session row not found");
    await act(async () => {
      row.click();
    });

    expect(window.location.search).toBe(`?session=${SESSION.sessionId}`);
    expect(hoisted.dispatches).toContain("playReplaySession");
  });

  it("loads the session named in the URL", async () => {
    window.history.replaceState({}, "", `/admin/settings/replay?session=${SESSION.sessionId}`);
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    await renderPanel();

    expect(hoisted.dispatches).toContain("playReplaySession");
  });

  it("explains an unavailable deep link instead of showing a stale player", async () => {
    window.history.replaceState({}, "", "/admin/settings/replay?session=missing-session");
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    await renderPanel();

    expect(container.textContent).toContain("This recording is no longer available.");
  });

  it("shows page controls and asks for the next page by number", async () => {
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    hoisted.state[ADMIN_STATE.replay.nextCursor] = "cursor-2";
    await renderPanel();

    expect(container.textContent).toContain("Page 1");
    expect(buttons()).toEqual(expect.arrayContaining(["First", "Previous", "Next"]));
    await clickButton("Next");

    expect(hoisted.bindings).toContainEqual({
      action: "nextReplayPage",
      params: {},
    });
  });

  it("advances pages to find a deep-linked session that is older than the first page", async () => {
    window.history.replaceState({}, "", "/admin/settings/replay?session=older-session");
    hoisted.state[ADMIN_STATE.replay.sessions] = [SESSION];
    hoisted.state[ADMIN_STATE.replay.loading] = false;
    hoisted.state[ADMIN_STATE.replay.nextCursor] = "cursor-2";
    await renderPanel();

    expect(hoisted.bindings).toContainEqual({
      action: "nextReplayPage",
      params: {},
    });
  });
});
