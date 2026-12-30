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

async function clickIn(scope: ParentNode, text: string): Promise<void> {
  const button = [...scope.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`No button with text "${text}"`);
  await act(async () => {
    button.click();
  });
}

async function clickButton(text: string): Promise<void> {
  await clickIn(container, text);
}

function privacyTrigger(): HTMLButtonElement {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === "About recording & privacy",
  );
  if (!trigger) throw new Error("No recording privacy info button");
  return trigger;
}

function privacyDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

async function openPrivacyDialog(): Promise<HTMLElement> {
  const trigger = privacyTrigger();
  await act(async () => {
    trigger.click();
  });
  const opened = privacyDialog();
  if (!opened) throw new Error("the recording privacy dialog did not open");
  return opened;
}

async function keydown(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
    await Promise.resolve();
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

describe("SessionReplayAdmin recording & privacy status (UX-REPLAY-02)", () => {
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

  it("shows the posture at a glance and keeps the full policy in the info dialog", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 0 });

    await renderPanel();

    const text = container.textContent ?? "";
    expect(text).toContain("Recording off · 0% sampled · Inputs masked");
    expect(text).not.toContain("Recording on");
    // The long policy copy is not rendered on the page until the info dialog opens.
    expect(text).not.toContain("Masked input types");
    expect(text).not.toContain("Technical details");
    const trigger = privacyTrigger();
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");

    const dialog = await openPrivacyDialog();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe(
      "Recording & privacy",
    );
    const dialogText = dialog.textContent ?? "";
    expect(dialogText).toContain(
      "What replay records, what is masked, and where it is controlled in this deployment.",
    );
    expect(dialogText).toContain(
      "Recording off · 0% of eligible browser sessions are sampled for replay.",
    );
    expect(dialogText).toContain(
      "This deployment samples replay only on local development hosts, so no new recordings are captured here.",
    );
    expect(dialogText).toContain("Input masking is on for this deployment.");
    expect(dialogText).toContain("Password inputs are always masked.");
    const details = dialog.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent?.trim()).toBe("Technical details");
    expect(details?.textContent).toContain("Masked input types: text, password, hidden, file.");
    expect(details?.textContent).toContain(
      "Input types not listed above and checkbox/radio state are recorded as-is.",
    );
    expect(details?.textContent).toContain("noname-mask");
    expect(details?.textContent).toContain("noname-block");
    expect(details?.textContent).toContain("noname-ignore");
    expect(details?.textContent).toContain("only suppresses input events");
    expect(details?.textContent).toContain("text and DOM changes inside it are still recorded");
    expect(details?.textContent).not.toContain("noname-ignore ignores it");
    expect(dialogText).toContain("What is captured");
    expect(dialogText).toContain("DOM snapshots");
    expect(dialogText).toContain("page URL including its query string");
    expect(dialogText).toContain("Consent & configuration");
    expect(dialogText).toContain("no per-tenant recording or consent setting");
    expect(dialogText).toContain("Do Not Track is respected");
    expect(dialogText).toContain("Global Privacy Control is respected");
    expect(dialogText).toContain("Automated browsers are skipped.");
    expect(dialogText).toContain("Retention settings");
    expect(dialogText).not.toContain("View retention policy");
  });

  it("shows the local-dev 100% posture as recording on", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 1 });

    await renderPanel();

    expect(container.textContent).toContain("Recording on · 100% sampled · Inputs masked");
    expect(container.textContent).not.toContain("This deployment samples replay only");
  });

  it("uses the off-copy when maskAllInputs is disabled rather than overclaiming", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      sampleRate: 1,
      maskAllInputs: false,
      maskInputOptions: { password: true },
      maskedInputTypes: ["password"],
    });

    await renderPanel();

    expect(container.textContent).toContain("Recording on · 100% sampled · Only passwords masked");
    const dialog = await openPrivacyDialog();
    const dialogText = dialog.textContent ?? "";
    expect(dialogText).toContain(
      "Input masking is off for this deployment; only password inputs are masked.",
    );
    expect(dialogText).toContain("Masked input types: password.");
    expect(dialogText).not.toContain("Input masking is on for this deployment.");
    expect(dialogText).not.toContain("All form input values are masked by default.");
  });

  it("renders the disabled state from the policy instead of a sample inference", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      enabled: false,
      sampleRate: 0,
      zeroSamplingReason: "replay-disabled",
    });

    await renderPanel();

    expect(container.textContent).toContain("Recording off · Inputs masked");
    expect(container.textContent).not.toContain("Recording on");
    expect(container.textContent).not.toContain("% sampled");
    const dialogText = (await openPrivacyDialog()).textContent ?? "";
    expect(dialogText).toContain("Replay is disabled in this deployment.");
    expect(dialogText).not.toContain("This deployment samples replay only");
    expect(dialogText).not.toContain("eligible browser sessions are sampled");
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

    const dialogText = (await openPrivacyDialog()).textContent ?? "";
    expect(dialogText).toContain("Do Not Track is not respected by this deployment.");
    expect(dialogText).toContain("Global Privacy Control is not respected by this deployment.");
    expect(dialogText).toContain("Automated browsers are not skipped by this deployment.");
  });

  it("uses the configured-zero reason when no more specific reason is supplied", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({
      zeroSamplingReason: "deployment-zero-sample-rate",
    });

    await renderPanel();

    expect(container.textContent).toContain("Recording off · 0% sampled · Inputs masked");
    const dialogText = (await openPrivacyDialog()).textContent ?? "";
    expect(dialogText).toContain(
      "The deployment replay sample rate is 0%, so no new recordings are captured.",
    );
    expect(dialogText).not.toContain("local development hosts");
  });

  it("renders no false recording status while the policy is still loading", async () => {
    delete hoisted.state[ADMIN_STATE.replay.privacy];

    await renderPanel();

    expect(container.textContent).not.toContain("Recording on");
    expect(container.textContent).not.toContain("Recording off");
    expect(privacyTrigger().getAttribute("aria-haspopup")).toBe("dialog");
    const dialog = await openPrivacyDialog();
    expect(dialog.textContent).toContain("Loading recording policy…");
  });

  it("opens the retention tab from the dialog and keeps the posture visible there", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 1 });

    await renderPanel();
    const dialog = await openPrivacyDialog();
    await clickIn(dialog, "Retention settings");

    expect(privacyDialog()).toBeNull();
    expect(container.textContent).toContain("Replay retention");
    expect(container.textContent).toContain("Recording on · 100% sampled · Inputs masked");
    const retentionTab = [...container.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === "Retention",
    );
    expect(retentionTab?.getAttribute("aria-selected")).toBe("true");
  });

  it("traps focus, makes the background inert, and restores focus on Escape", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 1 });

    await renderPanel();
    const trigger = privacyTrigger();
    const dialog = await openPrivacyDialog();
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container.getAttribute("aria-hidden")).toBe("true");

    const buttonsInDialog = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
    const close = buttonsInDialog.find((button) => button.textContent?.trim() === "Close");
    const retention = buttonsInDialog.find(
      (button) => button.textContent?.trim() === "Retention settings",
    );
    expect(close).toBeDefined();
    expect(retention).toBeDefined();
    expect(document.activeElement).toBe(close);

    retention!.focus();
    await keydown(retention!, "Tab");
    expect(document.activeElement).toBe(close);
    close!.focus();
    await keydown(close!, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(retention);

    await keydown(close!, "Escape");
    expect(privacyDialog()).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.getAttribute("aria-hidden")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the dialog with the Close button", async () => {
    hoisted.state[ADMIN_STATE.replay.privacy] = currentPolicy({ sampleRate: 1 });

    await renderPanel();
    const dialog = await openPrivacyDialog();
    await clickIn(dialog, "Close");

    expect(privacyDialog()).toBeNull();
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
