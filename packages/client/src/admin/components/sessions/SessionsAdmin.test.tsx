// @vitest-environment happy-dom
import { adminSessionsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { SessionsAdmin } from "./SessionsAdmin";

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(
    async (_binding: { action?: string; params?: Record<string, unknown> }) => undefined,
  ),
  permissions: ["analytics:view", "session:replay", "traces:view"] as string[],
  players: [] as Array<{ goto: ReturnType<typeof vi.fn> }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/admin-access", () => ({
  useAdminSession: () => ({
    loading: false,
    session: {
      permissions: hoisted.permissions,
    },
    retry: () => undefined,
  }),
  permissionAccessState: (
    _loading: boolean,
    session: { permissions?: string[] } | null,
    permission: string,
  ) => (session?.permissions?.includes(permission) ? "allowed" : "denied"),
}));

vi.mock("rrweb-player", () => ({
  default: class MockReplayPlayer {
    goto = vi.fn();
    $destroy = vi.fn();
    constructor() {
      hoisted.players.push(this);
    }
  },
}));
vi.mock("rrweb-player/dist/style.css", () => ({}));

const SUMMARY = {
  sessionId: SESSION,
  userId: "user-1",
  userEmail: "jane@example.com",
  userDisplayName: "Jane Doe",
  firstTimestamp: "2026-12-01T10:00:00.000Z",
  lastTimestamp: "2026-12-01T10:05:00.000Z",
  durationMs: 300000,
  eventCount: 2,
  pageCount: 1,
  errorCount: 1,
  requestCount: 3,
  hasRecording: true,
};

const DETAIL = {
  session: SUMMARY,
  window: { from: FROM, to: TO },
  sections: { timeline: true, errors: true, requests: true, replay: true },
  replay: {
    retention: {
      retentionDays: 30,
      maxBytes: 1024 ** 3,
      source: "default",
      state: "ok",
      updatedAt: null,
    },
    chunkCount: 1,
    expiredChunkCount: 0,
    chunks: [
      {
        eventId: "evt-1",
        timestamp: "2026-12-01T10:00:00.000Z",
        storageKey: "replays/org-1/s1/chunk.json.gz",
        bytes: 512,
        expired: false,
      },
    ],
  },
};

const PLAYBACK = {
  status: "ready",
  events: [
    { type: 4, timestamp: Date.parse("2026-12-01T10:00:00.000Z") },
    { type: 3, timestamp: Date.parse("2026-12-01T10:00:01.000Z") },
  ],
  missingChunks: 0,
  totalChunks: 1,
};

const TIMELINE = [
  {
    kind: "error",
    id: "occ-1",
    timestamp: "2026-12-01T10:02:00.000Z",
    issueId: "a".repeat(64),
    type: "unhandled",
    message: "Payment failed",
    service: "web",
    route: "/checkout",
    httpStatus: 500,
    traceId: "b".repeat(32),
  },
];

const RETENTION = {
  policy: {
    retentionDays: 30,
    maxBytes: 1024 ** 3,
    source: "default",
    state: "ok",
    updatedAt: null,
  },
  usage: {
    sessions: 1,
    chunks: 1,
    bytes: 512,
    unknownSizeChunks: 0,
    expiredSessions: 0,
    overCap: false,
    oldestTimestamp: "2026-12-01T10:00:00.000Z",
  },
  storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
};

const LABELS = (() => {
  const panel = Object.values(adminSessionsSpec.elements ?? {}).find(
    (element) => element.type === "SessionsAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof SessionsAdmin>[0]["props"];
})();

let container: HTMLDivElement;
let root: Root;

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [ADMIN_STATE.sessions.items]: [SUMMARY],
    [ADMIN_STATE.sessions.loading]: false,
    [ADMIN_STATE.sessions.error]: null,
    [ADMIN_STATE.sessions.nextCursor]: "next-cursor",
    [ADMIN_STATE.sessions.previousCursor]: "prev-cursor",
    [ADMIN_STATE.sessions.detail]: null,
    [ADMIN_STATE.sessions.detailLoading]: false,
    [ADMIN_STATE.sessions.detailError]: null,
    [ADMIN_STATE.sessions.selectedSessionId]: null,
    [ADMIN_STATE.sessions.timeline]: [],
    [ADMIN_STATE.sessions.timelineLoading]: false,
    [ADMIN_STATE.sessions.timelineError]: null,
    [ADMIN_STATE.sessions.timelineNextCursor]: null,
    [ADMIN_STATE.sessions.timelinePreviousCursor]: null,
    [ADMIN_STATE.sessions.errors]: [],
    [ADMIN_STATE.sessions.errorsLoading]: false,
    [ADMIN_STATE.sessions.errorsError]: null,
    [ADMIN_STATE.sessions.errorsNextCursor]: null,
    [ADMIN_STATE.sessions.errorsPreviousCursor]: null,
    [ADMIN_STATE.sessions.requests]: [],
    [ADMIN_STATE.sessions.requestsLoading]: false,
    [ADMIN_STATE.sessions.requestsError]: null,
    [ADMIN_STATE.sessions.requestsNextCursor]: null,
    [ADMIN_STATE.sessions.requestsPreviousCursor]: null,
    [ADMIN_STATE.sessions.playback]: null,
    [ADMIN_STATE.sessions.retention]: null,
    [ADMIN_STATE.sessions.retentionLoading]: false,
    [ADMIN_STATE.sessions.retentionSaving]: false,
    [ADMIN_STATE.sessions.retentionSaved]: false,
    [ADMIN_STATE.sessions.retentionError]: null,
    [ADMIN_STATE.sessions.retentionApplied]: null,
    [ADMIN_STATE.sessions.privacy]: null,
    ...overrides,
  };
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<SessionsAdmin props={LABELS} emit={() => undefined} />);
  });
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.trim().includes(label),
  );
}

function renderActions(action: string) {
  return hoisted.execute.mock.calls
    .map((call) => call[0])
    .filter((binding) => binding.action === action);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", `/admin/settings/sessions?from=${FROM}&to=${TO}`);
  hoisted.state = baseState();
  hoisted.execute.mockClear();
  hoisted.permissions = ["analytics:view", "session:replay", "traces:view"];
  hoisted.players = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SessionsAdmin", () => {
  it("loads the URL window/cursor and renders only the columns the caller may read", async () => {
    hoisted.permissions = ["analytics:view", "session:replay"];
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&cursor=c1`,
    );
    await render();
    expect(renderActions("loadSessionsAdmin").at(-1)?.params).toMatchObject({
      from: FROM,
      to: TO,
      cursor: "c1",
    });
    expect(container.textContent).toContain("Events");
    expect(container.textContent).toContain("Recording");
    expect(container.textContent).not.toContain("Requests");
    expect(container.textContent).not.toContain("Request");
    expect(renderActions("loadSessionsReplayPrivacy")).not.toHaveLength(0);
    expect(renderActions("loadSessionReplayRetention").at(-1)?.params).toEqual({ enabled: true });
  });

  it("drives the list cursor from the URL with the server's next/previous cursors", async () => {
    await render();
    const next = findButton("Next");
    expect(next).toBeTruthy();
    await act(async () => {
      next?.click();
    });
    expect(new URLSearchParams(window.location.search).get("cursor")).toBe("next-cursor");
    const previous = findButton("Previous");
    await act(async () => {
      previous?.click();
    });
    expect(new URLSearchParams(window.location.search).get("cursor")).toBe("prev-cursor");
    expect(renderActions("loadSessionsAdmin").at(-1)?.params).toMatchObject({
      cursor: "prev-cursor",
    });
  });

  it("resets the cursor when a filter changes (clear filters / range)", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&q=pay&cursor=c1`,
    );
    await render();
    const clear = findButton("Clear filters");
    expect(clear).toBeTruthy();
    await act(async () => {
      clear?.click();
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("q")).toBeNull();
    expect(params.get("cursor")).toBeNull();
    expect(renderActions("loadSessionsAdmin").at(-1)?.params).not.toHaveProperty("q");

    const range = container.querySelector<HTMLSelectElement>("select");
    expect(range).toBeTruthy();
    await act(async () => {
      if (range) {
        range.value = "7d";
        range.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(new URLSearchParams(window.location.search).get("from")).not.toBe(FROM);
    expect(new URLSearchParams(window.location.search).get("cursor")).toBeNull();
  });

  it("selects a session in the URL and loads only the permitted sections", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: DETAIL,
    });
    await render();
    expect(renderActions("loadSessionDetail").at(-1)?.params).toMatchObject({
      sessionId: SESSION,
      from: FROM,
      to: TO,
    });
    expect(renderActions("loadSessionTimeline").at(-1)?.params).toMatchObject({
      sessionId: SESSION,
      from: FROM,
      to: TO,
    });
    expect(container.textContent).toContain("What happened");
    expect(container.textContent).toContain("Replay");
    expect(container.textContent).toContain("Errors");
    expect(container.textContent).toContain("Requests");
    expect(container.textContent).toContain("Retention");
    expect(container.textContent).toContain("Jane Doe <jane@example.com>");

    const row = container.querySelector<HTMLElement>(`tr[aria-label*="Jane Doe"]`);
    expect(row).toBeTruthy();
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(new URLSearchParams(window.location.search).get("session")).toBe(SESSION);
  });

  it("replay-only callers see replay/retention only, with the denied-section explanation and no counts", async () => {
    hoisted.permissions = ["session:replay"];
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}`,
    );
    const replayOnlySummary = {
      ...SUMMARY,
      eventCount: undefined,
      pageCount: undefined,
      errorCount: undefined,
      requestCount: undefined,
      hasRecording: true,
      sections: undefined,
    };
    delete (replayOnlySummary as Record<string, unknown>).sections;
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.items]: [replayOnlySummary],
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: {
        ...DETAIL,
        session: replayOnlySummary,
        sections: { timeline: false, errors: false, requests: false, replay: true },
      },
    });
    await render();
    expect(container.textContent).toContain("Replay");
    expect(container.textContent).toContain("Retention");
    expect(container.textContent).not.toContain("What happened");
    expect(container.textContent).not.toContain("Errors");
    expect(container.textContent).not.toContain("Requests");
    expect(container.textContent).not.toContain("Events");
    expect(container.textContent).toContain("Recorded");
  });

  it("explains a denied URL tab without loading that section", async () => {
    hoisted.permissions = ["session:replay"];
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}&tab=errors`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: {
        ...DETAIL,
        sections: { timeline: false, errors: false, requests: false, replay: true },
      },
    });
    await render();
    expect(container.textContent).toContain("Your role cannot read this section.");
    expect(
      renderActions("loadSessionErrors").filter(
        (call) => (call.params as Record<string, unknown> | undefined)?.sessionId,
      ),
    ).toHaveLength(0);
  });

  it("shows the replay tab and passes the URL seek timestamp to ReplayPlayer", async () => {
    const at = Date.parse("2026-12-01T10:01:40.000Z");
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}&tab=replay&at=${at}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: DETAIL,
      [ADMIN_STATE.sessions.playback]: PLAYBACK,
    });
    await render();
    expect(renderActions("playSessionReplay").at(-1)?.params).toEqual({
      sessionId: SESSION,
      storageKeys: ["replays/org-1/s1/chunk.json.gz"],
    });
    await vi.waitFor(() => expect(hoisted.players).toHaveLength(1));
    // Recording starts at 2026-12-01T10:00:00.000Z; the URL moment is 100000 ms later.
    expect(hoisted.players[0]?.goto).toHaveBeenCalledWith(100_000, true);
  });

  it("jumps from a timeline error marker to the replay tab at that timestamp", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: DETAIL,
      [ADMIN_STATE.sessions.timeline]: TIMELINE,
    });
    await render();
    const jump = findButton("Jump replay here");
    expect(jump).toBeTruthy();
    await act(async () => {
      jump?.click();
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("tab")).toBe("replay");
    expect(params.get("at")).toBe(String(Date.parse("2026-12-01T10:02:00.000Z")));
  });

  it("keeps retention and privacy controls reachable inside the Sessions retention tab", async () => {
    hoisted.permissions = ["analytics:view", "session:replay", "traces:view", "tenant:manage"];
    window.history.replaceState(
      null,
      "",
      `/admin/settings/sessions?from=${FROM}&to=${TO}&session=${SESSION}&tab=retention`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.sessions.selectedSessionId]: SESSION,
      [ADMIN_STATE.sessions.detail]: DETAIL,
      [ADMIN_STATE.sessions.retention]: RETENTION,
      [ADMIN_STATE.sessions.privacy]: {
        enabled: true,
        sampleRate: 0.5,
        maskAllInputs: true,
        alwaysMaskedInputTypes: ["password"],
        maxDurationMs: 600000,
        maskTextClass: "noname-mask",
        blockClass: "noname-block",
        ignoreClass: "noname-ignore",
      },
    });
    await render();
    expect(container.textContent).toContain("Replay retention");
    expect(container.textContent).toContain("Apply retention now");
    expect(container.textContent).toContain("Recording on");
    const save = findButton("Save");
    expect(save).toBeTruthy();
    await act(async () => {
      save?.click();
    });
    expect(renderActions("saveSessionReplayRetention")).not.toHaveLength(0);
  });
});
