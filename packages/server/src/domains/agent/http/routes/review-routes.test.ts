import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec, type CursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentDraftDTO } from "../../draft/ports";
import type {
  AgentReviewQueueClassifiedEntry,
  AgentReviewRequestDTO,
  AgentTaskDTO,
} from "../../ports";
import { registerAgentReviewRoutes } from "./review";
import { testIdentityResolver } from "./test-helpers";

/**
 * AR-AA1 authority + grouped draft review/apply/request-review/reviewer queue (RFC 7, 8.1,
 * 8.3). Permissions are the viewer's own: the review gate decides approve/reject, the draft-kind
 * human permission decides apply, and a reviewer without the kind permission cannot apply.
 */
const { authState, audit, noteSwallowed } = vi.hoisted(() => ({
  authState: { userId: "user-reviewer", permissions: [] as string[] },
  audit: vi.fn(async () => {}),
  noteSwallowed: vi.fn(),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => ({
    type: "human",
    userId: authState.userId,
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
}));

vi.mock("../../../../platform/swallowed", () => ({ noteSwallowed }));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const LAYOUT_DRAFT = "22222222-2222-4222-8222-222222222222";
const CONTENT_DRAFT = "33333333-3333-4333-8333-333333333333";
const AGENT_ID = "44444444-4444-4444-8444-444444444444";
const TEST_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "r".repeat(32) }],
});

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: RUN_ID,
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "Build a landing page",
    input: {},
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: AGENT_ID,
    createdBy: {
      actorType: "human",
      actorId: "user-starter",
      onBehalfOf: null,
      at: new Date("2026-12-05T00:00:00Z"),
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

function draft(
  overrides: Partial<AgentDraftDTO> & Pick<AgentDraftDTO, "id" | "kind">,
): AgentDraftDTO {
  return {
    orgId: "org-1",
    taskId: RUN_ID,
    registeredAgentId: AGENT_ID,
    agentType: "site_builder",
    status: "draft",
    summary: `${overrides.kind} proposal`,
    payload: { operation: "create", title: "Home", locale: "en-US", templateName: "home" },
    baseHash: null,
    appliedRef: null,
    applyClaimedAt: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

function reviewRequest(overrides: Partial<AgentReviewRequestDTO> = {}): AgentReviewRequestDTO {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    orgId: "org-1",
    runId: RUN_ID,
    draftIds: [LAYOUT_DRAFT, CONTENT_DRAFT],
    requestedBy: "user-starter",
    requestedAt: new Date("2026-12-05T01:00:00Z"),
    status: "open",
    note: "please review",
    ...overrides,
  };
}

function app(
  options: {
    task?: AgentTaskDTO;
    drafts?: AgentDraftDTO[];
    tasks?: Record<string, AgentTaskDTO>;
    draftsByTask?: Record<string, AgentDraftDTO[]>;
    orgId?: string;
    owner?: string;
    requests?: AgentReviewRequestDTO[];
    cursorCodec?: CursorCodec;
    storage?: Record<string, unknown>;
    draftService?: Record<string, unknown>;
    onReviewRequested?: (event: unknown) => Promise<void>;
    pagePublishEnabled?: boolean;
    tenantSettings?: { get(orgId: string): Promise<{ defaultLocale?: string } | null> };
    identity?: UserIdentityResolver;
  } = {},
) {
  const drafts = options.drafts ?? [
    draft({ id: LAYOUT_DRAFT, kind: "layout" }),
    draft({ id: CONTENT_DRAFT, kind: "content" }),
  ];
  const taskFor = (id: string) => options.tasks?.[id] ?? options.task ?? task();
  const listForTask = async (_org: string, taskId: string) =>
    options.draftsByTask?.[taskId] ?? drafts;
  const draftService = {
    permissionFor: (kind: string) =>
      kind === "layout" ? PERMISSIONS.LAYOUT_DRAFT_WRITE : PERMISSIONS.CONTENT_DRAFT_WRITE,
    list: vi.fn(async () => ({ items: drafts, nextCursor: null })),
    listAllForTask: vi.fn(listForTask),
    get: vi.fn(async (_org: string, id: string) => drafts.find((entry) => entry.id === id) ?? null),
    review: vi.fn(async (_org: string, id: string) => ({
      ...(drafts.find((entry) => entry.id === id) ?? drafts[0]),
      diff: {
        hasBase: false,
        baseHash: null,
        currentHash: null,
        drifted: false,
        entries: [],
        truncated: false,
      },
    })),
    validate: vi.fn(async () => true),
    approve: vi.fn(async (_org: string, id: string) => ({
      ...(drafts.find((entry) => entry.id === id) ?? drafts[0]),
      status: "approved",
    })),
    apply: vi.fn(async (_org: string, id: string) => ({
      ...(drafts.find((entry) => entry.id === id) ?? drafts[0]),
      status: "applied",
      appliedRef: "applied-ref",
    })),
    ...options.draftService,
  };
  const classifiedFor = (
    request: AgentReviewRequestDTO,
  ): AgentReviewQueueClassifiedEntry | null => {
    const runTask = taskFor(request.runId);
    const wanted = new Set(request.draftIds);
    const selected = (options.draftsByTask?.[request.runId] ?? drafts).filter((entry) =>
      wanted.has(entry.id),
    );
    const openDrafts = selected.filter(
      (entry) => entry.status === "draft" || entry.status === "approved",
    );
    if (openDrafts.length === 0) return null;
    const manage = authState.permissions.includes("agent:manage");
    const owner = runTask.registeredAgentId ? (options.owner ?? "user-reviewer") : null;
    const canReview = manage || (runTask.registeredAgentId !== null && owner === authState.userId);
    const starter =
      runTask.createdBy?.actorType === "human" && runTask.createdBy.actorId === authState.userId;
    if (!canReview && !starter) return null;
    const needsMyReview = canReview && openDrafts.some((entry) => entry.status === "draft");
    const canApplyEvery = openDrafts.every((entry) => {
      const permission = draftService.permissionFor(entry.kind);
      return permission !== null && authState.permissions.includes(permission);
    });
    const readyToApply =
      !needsMyReview &&
      canReview &&
      openDrafts.every((entry) => entry.status === "approved") &&
      canApplyEvery;
    return {
      request,
      cursorRequestedAt: `${request.requestedAt.toISOString().slice(0, -1)}000`,
      canReview,
      section: needsMyReview
        ? "needs_my_review"
        : readyToApply
          ? "ready_to_apply"
          : "waiting_on_someone_else",
    };
  };
  const classifiedAll = () =>
    (options.requests ?? [])
      .map(classifiedFor)
      .filter((entry): entry is AgentReviewQueueClassifiedEntry => entry !== null)
      .sort((left, right) => {
        if (left.cursorRequestedAt !== right.cursorRequestedAt) {
          return left.cursorRequestedAt < right.cursorRequestedAt ? 1 : -1;
        }
        return left.request.id < right.request.id ? 1 : -1;
      });
  const storage = {
    findOpenReviewRequest: vi.fn(async () => null),
    findById: vi.fn(async (_org: string, id: string) => taskFor(id)),
    createReviewRequest: vi.fn(
      async (
        _org: string,
        input: { runId: string; draftIds: string[]; requestedBy: string; note: string | null },
      ) =>
        reviewRequest({
          runId: input.runId,
          draftIds: input.draftIds,
          requestedBy: input.requestedBy,
          note: input.note,
        }),
    ),
    listReviewQueuePage: vi.fn(
      async (
        _scope: unknown,
        page: { limit: number; position: readonly [string, string] | null },
      ) => {
        const all = classifiedAll();
        const position = page.position;
        const after = position
          ? all.filter(
              (entry) =>
                entry.cursorRequestedAt < position[0] ||
                (entry.cursorRequestedAt === position[0] && entry.request.id < position[1]),
            )
          : all;
        return after.slice(0, page.limit + 1);
      },
    ),
    countReviewQueueSections: vi.fn(async () => {
      const counts = {
        needsMyReview: 0,
        waitingOnSomeoneElse: 0,
        readyToApply: 0,
        actionable: 0,
      };
      for (const entry of classifiedAll()) {
        if (entry.section === "needs_my_review") counts.needsMyReview += 1;
        else if (entry.section === "ready_to_apply") counts.readyToApply += 1;
        else counts.waitingOnSomeoneElse += 1;
      }
      counts.actionable = counts.needsMyReview + counts.readyToApply;
      return counts;
    }),
    resolveReviewRequestsForRun: vi.fn(async () => 1),
    ...options.storage,
  };
  const routes = new Hono();
  const serviceGet = vi.fn(async (_org: string, id: string) => taskFor(id));
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, options.orgId ?? "org-1");
    await next();
  });
  registerAgentReviewRoutes(routes, {
    service: {
      get: serviceGet,
    } as never,
    registryStorage: {
      findById: vi.fn(async () => ({
        id: AGENT_ID,
        orgId: "org-1",
        slug: "site-builder",
        label: "Site builder",
        ownerUserId: options.owner ?? "user-reviewer",
        zitadelAgentUserId: null,
        allowedTools: [],
        agentType: "site_builder",
        createdAt: new Date("2026-12-05T00:00:00Z"),
      })),
    } as never,
    taskStorage: storage as never,
    draftService: draftService as never,
    audit,
    identity:
      options.identity ??
      testIdentityResolver({
        "user-reviewer": { displayName: "Ada Reviewer", email: "reviewer@example.test" },
        "user-starter": { displayName: "Starter Sam", email: "starter@example.test" },
        "user-admin": { displayName: "Ada Admin", email: "admin@example.test" },
        "user-outsider": { displayName: "Outsider", email: "outsider@example.test" },
      }),
    ...(options.pagePublishEnabled ? { pagePublishEnabled: true } : {}),
    ...(options.tenantSettings ? { tenantSettings: options.tenantSettings } : {}),
    ...(options.onReviewRequested ? { onReviewRequested: options.onReviewRequested } : {}),
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes, draftService, storage, serviceGet };
}

describe("AR-AA1 GET /authority", () => {
  beforeEach(() => {
    audit.mockClear();
    authState.userId = "user-reviewer";
  });

  it("reports the server-computed tools and draft-kind permissions", async () => {
    authState.permissions = [
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.STOREFRONT_VIEW,
    ];
    const { routes } = app();
    const response = await routes.request("/authority?agentType=site_builder");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      agentType: "site_builder",
      actor: {
        userId: "user-reviewer",
        displayName: "Ada Reviewer",
        email: "reviewer@example.test",
      },
      allowedTools: [
        "readContentInventory",
        "generateLayoutDraft",
        "generateContentDraft",
        "readDocument",
      ],
      canPropose: true,
      canApply: { layout: true, content: true },
      cannot: [],
    });
  });

  it("uses the directory email when the user has no display name and null when unresolved", async () => {
    authState.permissions = [PERMISSIONS.STOREFRONT_VIEW];
    const byEmailIdentity = testIdentityResolver({
      "user-reviewer": { displayName: "   ", email: "reviewer@example.test" },
    });
    const byEmail = app({ identity: byEmailIdentity });
    const emailBody = (await (
      await byEmail.routes.request("/authority?agentType=site_builder")
    ).json()) as {
      data: { actor: { userId: string; displayName: string | null; email: string | null } };
    };
    expect(emailBody.data.actor).toEqual({
      userId: "user-reviewer",
      displayName: null,
      email: "reviewer@example.test",
    });
    expect(byEmailIdentity.resolve).toHaveBeenCalledWith("org-1", "user-reviewer");

    const unresolved = app({ identity: testIdentityResolver() });
    const unresolvedBody = (await (
      await unresolved.routes.request("/authority?agentType=site_builder")
    ).json()) as {
      data: { actor: { userId: string; displayName: string | null; email: string | null } };
    };
    expect(unresolvedBody.data.actor).toEqual({
      userId: "user-reviewer",
      displayName: null,
      email: null,
    });
  });

  it("explains the missing authority instead of exposing tools or kinds", async () => {
    authState.permissions = ["agent:manage"];
    const { routes } = app();
    const response = await routes.request("/authority?agentType=site_builder");
    const body = (await response.json()) as {
      data: {
        allowedTools: string[];
        canPropose: boolean;
        canApply: Record<string, boolean>;
        cannot: Array<{ kind: string; reason: string }>;
      };
    };
    expect(body.data.allowedTools).toEqual([]);
    expect(body.data.canPropose).toBe(false);
    expect(body.data.canApply).toEqual({ layout: false, content: false });
    expect(body.data.cannot).toContainEqual({ kind: "start", reason: expect.any(String) });
    expect(body.data.cannot).toContainEqual({
      kind: "layout",
      reason: "requires layout:draft_write",
    });
  });

  it("rejects an unknown agent type", async () => {
    authState.permissions = ["agent:manage"];
    const { routes } = app();
    const response = await routes.request("/authority?agentType=made_up");
    expect(response.status).toBe(400);
  });
});

describe("AR-AA1 review queue pagination and whole-queue counts", () => {
  beforeEach(() => {
    audit.mockClear();
    noteSwallowed.mockClear();
    authState.userId = "user-reviewer";
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
  });

  it("pages a >50 backlog through the shared cursor contract and counts every visible request", async () => {
    const BASE = Date.UTC(2026, 11, 5, 2, 0, 0);
    const backlog = Array.from({ length: 55 }, (_, index) => {
      const n = String(index + 1).padStart(12, "0");
      return reviewRequest({
        id: `dddddddd-dddd-4ddd-8ddd-${n}`,
        runId: `cccccccc-cccc-4ccc-8ccc-${n}`,
        draftIds: [LAYOUT_DRAFT],
        requestedAt: new Date(BASE - index * 60_000),
      });
    });
    const { routes, draftService, storage } = app({
      requests: backlog,
      cursorCodec: TEST_CODEC,
    });
    const first = await routes.request("/reviews");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(firstBody.data.items.map((entry) => entry.id)).toEqual(
      backlog.slice(0, 50).map((entry) => entry.id),
    );
    expect(firstBody.data.nextCursor).not.toBeNull();
    // Only the page's rows load full task/draft projection; the other backlog rows are classified from
    // the lightweight candidate read.
    expect(draftService.listAllForTask).toHaveBeenCalledTimes(51);

    const counts = await routes.request("/reviews/counts");
    expect(counts.status).toBe(200);
    const countBody = (await counts.json()) as { data: Record<string, number> };
    expect(countBody.data).toEqual({
      needsMyReview: 55,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 55,
    });
    expect(draftService.listAllForTask).toHaveBeenCalledTimes(51);
    expect(storage.findById).toHaveBeenCalledTimes(51);

    const second = await routes.request(
      `/reviews?cursor=${encodeURIComponent(firstBody.data.nextCursor ?? "")}`,
    );
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(secondBody.data.items.map((entry) => entry.id)).toEqual(
      backlog.slice(50).map((entry) => entry.id),
    );
    expect(secondBody.data.nextCursor).toBeNull();
  });

  it("pages the viewer-filtered queue without short pages from hidden rows", async () => {
    const runs = [
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
    ];
    const requests = runs.map((runId, index) =>
      reviewRequest({
        id: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb${index + 1}`,
        runId,
        draftIds: [`draft-${index + 1}`],
        requestedAt: new Date(Date.UTC(2026, 11, 5, 3, 0, 0) - index * 60_000),
      }),
    );
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      requests,
      cursorCodec: TEST_CODEC,
      tasks: {
        [runs[0]!]: task({ id: runs[0]!, registeredAgentId: AGENT_ID }),
        [runs[1]!]: task({ id: runs[1]!, registeredAgentId: null }),
        [runs[2]!]: task({ id: runs[2]!, registeredAgentId: AGENT_ID }),
        [runs[3]!]: task({ id: runs[3]!, registeredAgentId: AGENT_ID }),
      },
      draftsByTask: Object.fromEntries(
        runs.map((runId, index) => [
          runId,
          [draft({ id: `draft-${index + 1}`, kind: "layout", taskId: runId })],
        ]),
      ),
    });
    const first = (await (await routes.request("/reviews?limit=2")).json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(first.data.items.map((entry) => entry.id)).toEqual([requests[0]!.id, requests[2]!.id]);
    expect(first.data.nextCursor).not.toBeNull();

    const second = (await (
      await routes.request(
        `/reviews?limit=2&cursor=${encodeURIComponent(first.data.nextCursor ?? "")}`,
      )
    ).json()) as { data: { items: Array<{ id: string }>; nextCursor: string | null } };
    expect(second.data.items.map((entry) => entry.id)).toEqual([requests[3]!.id]);
    expect(second.data.nextCursor).toBeNull();

    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(counts.data).toEqual({
      needsMyReview: 3,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 3,
    });
  });

  it("refuses strict query violations and another viewer's cursor", async () => {
    const requests = [
      reviewRequest({ requestedAt: new Date("2026-12-05T04:00:00.000Z") }),
      reviewRequest({
        id: "55555555-5555-4555-8555-555555555556",
        requestedAt: new Date("2026-12-05T04:01:00.000Z"),
      }),
    ];
    const { routes } = app({ requests, cursorCodec: TEST_CODEC });
    expect((await routes.request("/reviews?offset=10")).status).toBe(400);
    expect((await routes.request("/reviews?limit=0")).status).toBe(400);
    expect((await routes.request("/reviews?cursor=not-a-cursor")).status).toBe(400);

    const first = (await (await routes.request("/reviews?limit=1")).json()) as {
      data: { nextCursor: string | null };
    };
    expect(first.data.nextCursor).not.toBeNull();
    authState.userId = "user-admin";
    authState.permissions = ["agent:manage"];
    const replay = await routes.request(
      `/reviews?limit=1&cursor=${encodeURIComponent(first.data.nextCursor ?? "")}`,
    );
    expect(replay.status).toBe(400);
    expect((await replay.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("cursor"),
    });
  });

  it("pages equal requestedAt rows by id without skips or duplicates", async () => {
    const requestedAt = new Date("2026-12-05T05:00:00.000Z");
    const ids = [
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3",
    ];
    const requests = ids.map((id) => reviewRequest({ id, requestedAt, draftIds: [LAYOUT_DRAFT] }));
    const { routes } = app({ requests, cursorCodec: TEST_CODEC });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page += 1) {
      const url = `/reviews?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const body = (await (await routes.request(url)).json()) as {
        data: { items: Array<{ id: string }>; nextCursor: string | null };
      };
      seen.push(...body.data.items.map((item) => item.id));
      cursor = body.data.nextCursor;
      if (cursor === null) break;
    }
    expect(seen).toEqual([...ids].reverse());

    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(counts.data.actionable).toBe(3);
  });

  it("refills the page when a classified row turns terminal before projection", async () => {
    const runs = [
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04",
    ];
    const requests = runs.map((runId, index) =>
      reviewRequest({
        id: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0${index + 1}`,
        runId,
        draftIds: [`draft-${index + 1}`],
        requestedAt: new Date(Date.UTC(2026, 11, 5, 6, 0, 0) - index * 60_000),
      }),
    );
    const openDrafts = (runId: string, index: number) => [
      draft({ id: `draft-${index + 1}`, kind: "layout", taskId: runId }),
    ];
    const { routes } = app({
      requests,
      cursorCodec: TEST_CODEC,
      tasks: Object.fromEntries(runs.map((runId) => [runId, task({ id: runId })])),
      draftsByTask: Object.fromEntries(
        runs.map((runId, index) => [runId, openDrafts(runId, index)]),
      ),
      draftService: {
        listAllForTask: vi.fn(async (_org: string, taskId: string) =>
          taskId === runs[0]
            ? [
                draft({
                  id: "draft-1",
                  kind: "layout",
                  taskId,
                  status: "applied",
                  appliedRef: "layout-doc",
                }),
              ]
            : openDrafts(taskId, runs.indexOf(taskId)),
        ),
      },
    });
    const first = (await (await routes.request("/reviews?limit=1")).json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(first.data.items.map((item) => item.id)).toEqual([requests[1]!.id]);
    expect(first.data.nextCursor).not.toBeNull();

    const second = (await (
      await routes.request(
        `/reviews?limit=1&cursor=${encodeURIComponent(first.data.nextCursor ?? "")}`,
      )
    ).json()) as { data: { items: Array<{ id: string }>; nextCursor: string | null } };
    expect(second.data.items.map((item) => item.id)).toEqual([requests[2]!.id]);
    expect(second.data.nextCursor).not.toBeNull();
  });
});

describe("AR-AA1 grouped run review", () => {
  beforeEach(() => {
    audit.mockClear();
    authState.userId = "user-reviewer";
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
  });

  it("returns drafts with the viewer's own approve/apply projection", async () => {
    const { routes } = app();
    const response = await routes.request(`/runs/${RUN_ID}/review`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        drafts: Array<{
          id: string;
          status: string;
          canApprove: boolean;
          canApply: boolean;
          applyPermission: string;
        }>;
        canApplyAll: boolean;
        canPublishPage: boolean;
        canPreviewPage: boolean;
        review: { requested: boolean };
      };
    };
    expect(body.data.drafts).toHaveLength(2);
    expect(body.data.drafts[0]).toMatchObject({
      id: LAYOUT_DRAFT,
      status: "draft",
      canApprove: true,
      canApply: true,
      applyPermission: PERMISSIONS.LAYOUT_DRAFT_WRITE,
      operation: "create",
      locale: "en-US",
      target: "home",
    });
    expect(body.data.canApplyAll).toBe(true);
    expect(body.data.canPublishPage).toBe(false);
    expect(body.data.canPreviewPage).toBe(false);
    expect(body.data.review.requested).toBe(false);
  });

  it("resolves the requester's name on the run review and the reviewer queue", async () => {
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.SCOPE_MANAGE,
    ];
    const identity = testIdentityResolver({
      "user-starter": { displayName: "Starter Sam", email: "starter@example.test" },
    });
    const { routes } = app({
      identity,
      storage: {
        findOpenReviewRequest: vi.fn(async () => reviewRequest()),
      },
      requests: [reviewRequest()],
    });
    const expected = {
      userId: "user-starter",
      displayName: "Starter Sam",
      email: "starter@example.test",
    };

    const runResponse = await routes.request(`/runs/${RUN_ID}/review`);
    expect(runResponse.status).toBe(200);
    const runBody = (await runResponse.json()) as {
      data: { review: { requestedBy: typeof expected | null } };
    };
    expect(runBody.data.review.requestedBy).toEqual(expected);

    const queueResponse = await routes.request("/reviews");
    expect(queueResponse.status).toBe(200);
    const queueBody = (await queueResponse.json()) as {
      data: { items: Array<{ requestedBy: typeof expected }> };
    };
    expect(queueBody.data.items[0]?.requestedBy).toEqual(expected);
    expect(identity.resolve).toHaveBeenCalledWith("org-1", "user-starter");
    expect(identity.resolveMany).toHaveBeenCalledWith("org-1", ["user-starter"]);
  });

  it("shows the requester's display name but hides their email without roster access", async () => {
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
    const identity = testIdentityResolver({
      "user-starter": { displayName: "Starter Sam", email: "starter@example.test" },
    });
    const { routes } = app({
      identity,
      storage: {
        findOpenReviewRequest: vi.fn(async () => reviewRequest()),
      },
      requests: [reviewRequest()],
    });
    const expected = { userId: "user-starter", displayName: "Starter Sam", email: null };

    const runBody = (await (await routes.request(`/runs/${RUN_ID}/review`)).json()) as {
      data: { review: { requestedBy: typeof expected } };
    };
    expect(runBody.data.review.requestedBy).toEqual(expected);
    const queueBody = (await (await routes.request("/reviews")).json()) as {
      data: { items: Array<{ requestedBy: typeof expected }> };
    };
    expect(queueBody.data.items[0]?.requestedBy).toEqual(expected);

    // With no display name and no visible email, the client's last resort is the stable id.
    const unnamed = app({
      identity: testIdentityResolver({
        "user-starter": { displayName: null, email: "starter@example.test" },
      }),
      storage: {
        findOpenReviewRequest: vi.fn(async () => reviewRequest()),
      },
      requests: [reviewRequest()],
    });
    const unnamedExpected = { userId: "user-starter", displayName: null, email: null };
    const unnamedRun = (await (await unnamed.routes.request(`/runs/${RUN_ID}/review`)).json()) as {
      data: { review: { requestedBy: typeof unnamedExpected } };
    };
    expect(unnamedRun.data.review.requestedBy).toEqual(unnamedExpected);
    const unnamedQueue = (await (await unnamed.routes.request("/reviews")).json()) as {
      data: { items: Array<{ requestedBy: typeof unnamedExpected }> };
    };
    expect(unnamedQueue.data.items[0]?.requestedBy).toEqual(unnamedExpected);
  });

  it("projects canPublishPage from the run's address, applied drafts and publish permissions", async () => {
    authState.permissions = [
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.LAYOUT_PUBLISH,
      PERMISSIONS.CONTENT_PUBLISH,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
    const appliedDrafts = [
      draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied", appliedRef: "layout-doc" }),
      draft({ id: CONTENT_DRAFT, kind: "content", status: "applied", appliedRef: "content-doc" }),
    ];
    const pageTask = task({ input: { pageAddress: { path: "/pottery", locale: "en-US" } } });
    const enabled = app({
      pagePublishEnabled: true,
      task: pageTask,
      drafts: appliedDrafts,
    });
    const response = await enabled.routes.request(`/runs/${RUN_ID}/review`);
    const body = (await response.json()) as {
      data: { canPublishPage: boolean; canPreviewPage: boolean };
    };
    expect(body.data.canPublishPage).toBe(true);
    expect(body.data.canPreviewPage).toBe(true);

    const disabled = app({ pagePublishEnabled: false, task: pageTask, drafts: appliedDrafts });
    const disabledResponse = await disabled.routes.request(`/runs/${RUN_ID}/review`);
    const disabledBody = (await disabledResponse.json()) as {
      data: { canPublishPage: boolean; canPreviewPage: boolean };
    };
    expect(disabledBody.data.canPublishPage).toBe(false);
    expect(disabledBody.data.canPreviewPage).toBe(false);

    authState.permissions = [
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.LAYOUT_PUBLISH,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
    const forbidden = app({
      pagePublishEnabled: true,
      task: pageTask,
      drafts: appliedDrafts,
    });
    const forbiddenResponse = await forbidden.routes.request(`/runs/${RUN_ID}/review`);
    const forbiddenBody = (await forbiddenResponse.json()) as {
      data: { canPublishPage: boolean; canPreviewPage: boolean };
    };
    expect(forbiddenBody.data.canPublishPage).toBe(false);
    expect(forbiddenBody.data.canPreviewPage).toBe(true);
  });

  it("uses the tenant default to resolve a content draft with no explicit locale", async () => {
    authState.permissions = [
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.LAYOUT_PUBLISH,
      PERMISSIONS.CONTENT_PUBLISH,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
    const appliedDrafts = [
      draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied", appliedRef: "layout-doc" }),
      draft({
        id: CONTENT_DRAFT,
        kind: "content",
        status: "applied",
        appliedRef: "content-doc",
        payload: { operation: "create", contentType: "product", data: {} },
      }),
    ];
    const pageTask = task({ input: { pageAddress: { path: "/pottery", locale: "fr-CA" } } });
    const matching = app({
      pagePublishEnabled: true,
      task: pageTask,
      drafts: appliedDrafts,
      tenantSettings: { get: async () => ({ defaultLocale: "fr-CA" }) },
    });
    const matched = (await (await matching.routes.request(`/runs/${RUN_ID}/review`)).json()) as {
      data: { canPublishPage: boolean; canPreviewPage: boolean };
    };
    expect(matched.data).toMatchObject({ canPublishPage: true, canPreviewPage: true });

    const mismatch = app({
      pagePublishEnabled: true,
      task: pageTask,
      drafts: appliedDrafts,
      tenantSettings: { get: async () => ({ defaultLocale: "en-US" }) },
    });
    const mismatched = (await (await mismatch.routes.request(`/runs/${RUN_ID}/review`)).json()) as {
      data: { canPublishPage: boolean; canPreviewPage: boolean };
    };
    expect(mismatched.data).toMatchObject({ canPublishPage: false, canPreviewPage: false });
  });

  it("reports validated from the draft applier, not from the permission/diff read", async () => {
    const { routes } = app({ draftService: { validate: vi.fn(async () => false) } });
    const response = await routes.request(`/runs/${RUN_ID}/review`);
    const body = (await response.json()) as {
      data: { drafts: Array<{ validated: boolean; canApply: boolean }> };
    };
    expect(body.data.drafts.every((entry) => entry.validated === false)).toBe(true);
    expect(body.data.drafts.every((entry) => entry.canApply === true)).toBe(true);
  });

  it("lets the starter read the run but never approve or apply without the gate", async () => {
    authState.userId = "user-starter";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.LAYOUT_DRAFT_WRITE];
    const { routes } = app();
    const response = await routes.request(`/runs/${RUN_ID}/review`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { drafts: Array<{ canApprove: boolean; canApply: boolean }>; canApplyAll: boolean };
    };
    expect(body.data.drafts.every((entry) => !entry.canApprove && !entry.canApply)).toBe(true);
    expect(body.data.canApplyAll).toBe(false);

    // A different user without the review gate cannot read the run at all.
    authState.userId = "user-outsider";
    authState.permissions = [PERMISSIONS.LAYOUT_DRAFT_WRITE];
    expect((await routes.request(`/runs/${RUN_ID}/review`)).status).toBe(403);
  });
});

describe("AR-AA1 batch apply", () => {
  beforeEach(() => {
    audit.mockClear();
    authState.userId = "user-reviewer";
    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
  });

  it("refuses the whole batch (403, applies none) when one draft kind is not permitted", async () => {
    const { routes, draftService, storage } = app({
      task: task({ registeredAgentId: null }),
      draftService: {
        listAllForTask: vi.fn(async () => [
          draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied" }),
          draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" }),
        ]),
        list: vi.fn(async () => ({
          items: [
            draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied" }),
            draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" }),
          ],
          nextCursor: null,
        })),
      },
    });
    const response = await routes.request(`/runs/${RUN_ID}/drafts/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: [LAYOUT_DRAFT, CONTENT_DRAFT] }),
    });
    expect(response.status).toBe(403);
    expect(draftService.approve).not.toHaveBeenCalled();
    expect(draftService.apply).not.toHaveBeenCalled();
    expect(storage.resolveReviewRequestsForRun).not.toHaveBeenCalled();
  });

  it("approves and applies each permitted draft as the reviewer, then resolves the review request", async () => {
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
    ];
    const { routes, draftService, storage } = app({
      task: task({ registeredAgentId: null }),
      draftService: {
        listAllForTask: vi.fn(async () => [
          draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied" }),
          draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" }),
        ]),
        list: vi.fn(async () => ({
          items: [
            draft({ id: LAYOUT_DRAFT, kind: "layout", status: "applied" }),
            draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" }),
          ],
          nextCursor: null,
        })),
      },
    });
    const response = await routes.request(`/runs/${RUN_ID}/drafts/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: [LAYOUT_DRAFT, CONTENT_DRAFT] }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { results: Array<{ draftId: string; ok: boolean }> };
    };
    expect(body.data.results).toEqual([
      { draftId: LAYOUT_DRAFT, ok: true, draft: expect.any(Object), error: null },
      { draftId: CONTENT_DRAFT, ok: true, draft: expect.any(Object), error: null },
    ]);
    expect(draftService.approve).toHaveBeenCalledTimes(2);
    expect(draftService.apply).toHaveBeenCalledTimes(2);
    // The audit is attributed to the human reviewer, never to the agent.
    expect(draftService.apply).toHaveBeenCalledWith(
      "org-1",
      LAYOUT_DRAFT,
      expect.objectContaining({ userId: "user-reviewer" }),
      expect.objectContaining({ actorType: "human", actorId: "user-reviewer" }),
      {},
    );
    expect(storage.resolveReviewRequestsForRun).toHaveBeenCalledWith("org-1", RUN_ID);
  });

  it("refuses a non-reviewer admin path (admin without kind permission cannot apply)", async () => {
    authState.permissions = ["agent:manage"];
    const { routes, draftService } = app({ task: task({ registeredAgentId: null }) });
    const response = await routes.request(`/runs/${RUN_ID}/drafts/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: [CONTENT_DRAFT] }),
    });
    expect(response.status).toBe(403);
    expect(draftService.apply).not.toHaveBeenCalled();
  });

  it("does not apply a draft from another run or unknown id", async () => {
    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes, draftService } = app({ task: task({ registeredAgentId: null }) });
    const response = await routes.request(`/runs/${RUN_ID}/drafts/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: ["unknown-draft"] }),
    });
    expect(response.status).toBe(404);
    expect(draftService.apply).not.toHaveBeenCalled();
  });

  it("maps an unexpected apply failure to a fixed message without leaking the raw cause", async () => {
    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      task: task({ registeredAgentId: null }),
      draftService: {
        apply: vi.fn(async () => {
          throw new Error("secret storage detail: connection refused");
        }),
        listAllForTask: vi.fn(async () => [
          draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" }),
        ]),
        list: vi.fn(async () => ({
          items: [draft({ id: CONTENT_DRAFT, kind: "content", status: "applied" })],
          nextCursor: null,
        })),
      },
    });
    const response = await routes.request(`/runs/${RUN_ID}/drafts/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: [CONTENT_DRAFT] }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { results: Array<{ ok: boolean; error: string | null }> };
    };
    expect(body.data.results[0]).toMatchObject({
      ok: false,
      error: "The draft could not be applied",
    });
    expect(JSON.stringify(body)).not.toContain("secret storage detail");
  });
});

describe("AR-AA1 request-review and reviewer queue", () => {
  beforeEach(() => {
    audit.mockClear();
    noteSwallowed.mockClear();
    authState.userId = "user-starter";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
  });

  it("lets the starter open a review request and records the event for eligible reviewers", async () => {
    const { routes, storage } = app();
    const response = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "needs a content reviewer" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        requestedBy: { userId: string; displayName: string | null; email: string | null };
        note: string;
        status: string;
      };
    };
    expect(body.data).toMatchObject({
      requestedBy: {
        userId: "user-starter",
        displayName: "Starter Sam",
        email: "starter@example.test",
      },
      note: "needs a content reviewer",
      status: "open",
    });
    expect(storage.createReviewRequest).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        runId: RUN_ID,
        draftIds: [LAYOUT_DRAFT, CONTENT_DRAFT],
        requestedBy: "user-starter",
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.review.requested",
        subjectId: RUN_ID,
        metadata: expect.objectContaining({ draftIds: [LAYOUT_DRAFT, CONTENT_DRAFT] }),
      }),
    );
  });

  it("calls the reviewer-notification hook after the request row and audit commit", async () => {
    const onReviewRequested = vi.fn(async () => {});
    const { routes, storage } = app({ onReviewRequested });
    const response = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "needs a content reviewer" }),
    });
    expect(response.status).toBe(200);
    expect(storage.createReviewRequest).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ runId: RUN_ID, requestedBy: "user-starter" }),
    );
    expect(onReviewRequested).toHaveBeenCalledWith({
      orgId: "org-1",
      runId: RUN_ID,
      requestId: "55555555-5555-4555-8555-555555555555",
      requestedBy: "user-starter",
      requestedAt: new Date("2026-12-05T01:00:00Z"),
      note: "needs a content reviewer",
      taskPrompt: "Build a landing page",
      registeredAgentId: AGENT_ID,
      drafts: [{ kind: "layout" }, { kind: "content" }],
    });
    const requestOrder = storage.createReviewRequest.mock.invocationCallOrder[0];
    const auditOrder = audit.mock.invocationCallOrder.find((order) => order > 0);
    const hookOrder = onReviewRequested.mock.invocationCallOrder[0];
    expect(requestOrder).toBeDefined();
    expect(auditOrder).toBeDefined();
    expect(hookOrder).toBeDefined();
    expect(hookOrder ?? 0).toBeGreaterThan(requestOrder ?? Number.MAX_SAFE_INTEGER);
    expect(hookOrder ?? 0).toBeGreaterThan(auditOrder ?? Number.MAX_SAFE_INTEGER);
  });

  it("returns 200 and records a hook failure after the review request committed", async () => {
    const failure = new Error("notification service down");
    const onReviewRequested = vi.fn(async () => {
      throw failure;
    });
    const { routes, storage } = app({ onReviewRequested });
    const response = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "needs a content reviewer" }),
    });
    expect(response.status).toBe(200);
    expect(storage.createReviewRequest).toHaveBeenCalledTimes(1);
    expect(noteSwallowed).toHaveBeenCalledWith("agent.review-notify", failure);
  });

  it("updates an existing open request without notifying again", async () => {
    const onReviewRequested = vi.fn(async () => {});
    const existing = reviewRequest();
    let current: ReturnType<typeof reviewRequest> | null = null;
    const { routes, storage } = app({
      onReviewRequested,
      storage: {
        findOpenReviewRequest: vi.fn(async () => current),
        createReviewRequest: vi.fn(
          async (
            _org: string,
            input: { runId: string; draftIds: string[]; requestedBy: string; note: string | null },
          ) => {
            current = existing;
            return reviewRequest({
              runId: input.runId,
              draftIds: input.draftIds,
              requestedBy: input.requestedBy,
              note: input.note,
            });
          },
        ),
      },
    });
    const first = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "first note" }),
    });
    expect(first.status).toBe(200);
    expect(onReviewRequested).toHaveBeenCalledTimes(1);

    const second = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "updated note" }),
    });
    expect(second.status).toBe(200);
    const body = (await second.json()) as { data: { id: string; note: string } };
    expect(body.data).toMatchObject({ id: existing.id, note: "updated note" });
    expect(storage.findOpenReviewRequest).toHaveBeenCalledWith("org-1", RUN_ID);
    expect(storage.createReviewRequest).toHaveBeenCalledTimes(2);
    expect(onReviewRequested).toHaveBeenCalledTimes(1);
  });

  it("does not notify when the review request is rejected", async () => {
    const onReviewRequested = vi.fn(async () => {});
    const { routes } = app({ onReviewRequested });
    const response = await routes.request(`/runs/${RUN_ID}/request-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: ["unknown-draft"] }),
    });
    expect(response.status).toBe(400);
    expect(onReviewRequested).not.toHaveBeenCalled();
  });

  it("filters the queue by the viewer's gates and shows apply disabled per kind", async () => {
    authState.userId = "user-admin";
    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      requests: [reviewRequest()],
    });
    const response = await routes.request("/reviews");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        items: Array<{
          id: string;
          canReview: boolean;
          canApplyAll: boolean;
          drafts: Array<{ id: string; canApply: boolean }>;
        }>;
      };
    };
    expect(body.data.items).toHaveLength(1);
    const entry = body.data.items[0]!;
    expect(entry.canReview).toBe(true);
    expect(entry.canApplyAll).toBe(false);
    expect(entry.drafts.find((d) => d.id === CONTENT_DRAFT)?.canApply).toBe(true);
    expect(entry.drafts.find((d) => d.id === LAYOUT_DRAFT)?.canApply).toBe(false);
  });

  it("hides the queue from a user without any review gate", async () => {
    authState.userId = "user-outsider";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      owner: "someone-else",
      requests: [reviewRequest()],
    });
    const response = await routes.request("/reviews");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { items: unknown[] } };
    expect(body.data.items).toEqual([]);
  });
});

describe("AR-AA1 review queue sections and provenance", () => {
  beforeEach(() => {
    audit.mockClear();
    noteSwallowed.mockClear();
    authState.userId = "user-reviewer";
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
  });

  it("partitions the queue, counts only actionable requests, and projects truthful provenance", async () => {
    const { routes, draftService, storage } = app({
      task: task({
        model: "gpt-a",
        input: { sources: ["doc-1", "doc-2"] },
      }),
      requests: [reviewRequest()],
    });
    const response = await routes.request("/reviews");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        items: Array<{
          section: string;
          provenance: Record<string, unknown>;
          drafts: Array<{
            createdAt: string;
            appliedBy: unknown;
            canApprove: boolean;
            canApply: boolean;
          }>;
        }>;
      };
    };
    expect(body.data.items[0]?.section).toBe("needs_my_review");
    expect(body.data.items[0]?.provenance).toEqual({
      agentId: AGENT_ID,
      agentName: "Site builder",
      agentType: "site_builder",
      model: "gpt-a",
      sources: ["doc-1", "doc-2"],
    });
    expect(body.data.items[0]?.drafts[0]?.createdAt).toBe("2026-12-05T00:00:00.000Z");
    expect(body.data.items[0]?.drafts[0]?.appliedBy).toBeNull();
    expect(storage.listReviewQueuePage).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        viewerUserId: "user-reviewer",
        canManage: true,
      }),
      { limit: 50, position: null },
    );
    expect(draftService.listAllForTask).toHaveBeenCalledWith("org-1", RUN_ID);
  });

  it("moves approved requests to ready only when the viewer can apply every remaining draft", async () => {
    const approved = [
      draft({ id: LAYOUT_DRAFT, kind: "layout", status: "approved" }),
      draft({ id: CONTENT_DRAFT, kind: "content", status: "approved" }),
    ];
    const ready = app({
      drafts: approved,
      requests: [reviewRequest()],
    });
    const readyBody = (await (await ready.routes.request("/reviews")).json()) as {
      data: { items: Array<{ section: string }> };
    };
    expect(readyBody.data.items[0]?.section).toBe("ready_to_apply");
    const readyCounts = (await (await ready.routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(readyCounts.data).toEqual({
      needsMyReview: 0,
      waitingOnSomeoneElse: 0,
      readyToApply: 1,
      actionable: 1,
    });

    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
    const waiting = app({
      drafts: approved,
      requests: [reviewRequest()],
    });
    const waitingBody = (await (await waiting.routes.request("/reviews")).json()) as {
      data: {
        items: Array<{
          section: string;
          canApplyAll: boolean;
          drafts: Array<{ canApply: boolean }>;
        }>;
      };
    };
    expect(waitingBody.data.items[0]?.section).toBe("waiting_on_someone_else");
    expect(waitingBody.data.items[0]?.canApplyAll).toBe(false);
    expect(waitingBody.data.items[0]?.drafts.find((entry) => !entry.canApply)).toBeDefined();
    const waitingCounts = (await (await waiting.routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(waitingCounts.data).toEqual({
      needsMyReview: 0,
      waitingOnSomeoneElse: 1,
      readyToApply: 0,
      actionable: 0,
    });
  });

  it("shows the run starter their own request as waiting without granting review or apply", async () => {
    authState.userId = "user-starter";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      owner: "someone-else",
      requests: [reviewRequest()],
    });
    const response = await routes.request("/reviews");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        items: Array<{
          section: string;
          canReview: boolean;
          requestedBy: { displayName: string | null };
          drafts: Array<{ canApprove: boolean; canApply: boolean }>;
        }>;
      };
    };
    expect(body.data.items).toHaveLength(1);
    const entry = body.data.items[0]!;
    expect(entry.section).toBe("waiting_on_someone_else");
    expect(entry.canReview).toBe(false);
    expect(entry.requestedBy.displayName).toBe("Starter Sam");
    expect(entry.drafts.every((entryDraft) => !entryDraft.canApprove && !entryDraft.canApply)).toBe(
      true,
    );
    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(counts.data).toEqual({
      needsMyReview: 0,
      waitingOnSomeoneElse: 1,
      readyToApply: 0,
      actionable: 0,
    });
  });

  it("never shows a request merely because the caller asked for it on someone else's run", async () => {
    authState.userId = "user-reviewer";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const { routes } = app({
      owner: "someone-else",
      requests: [reviewRequest({ requestedBy: "user-reviewer" })],
    });
    const body = (await (await routes.request("/reviews")).json()) as {
      data: { items: unknown[] };
    };
    expect(body.data.items).toEqual([]);
    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: { actionable: number };
    };
    expect(counts.data.actionable).toBe(0);
  });

  it("counts needs-my-review separately from waiting and excludes all-terminal requests", async () => {
    const RUN_A = "88888888-8888-4888-8888-888888888888";
    const RUN_B = "99999999-9999-4999-8999-999999999999";
    const RUN_C = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    authState.userId = "user-admin";
    authState.permissions = ["agent:manage", PERMISSIONS.CONTENT_DRAFT_WRITE];
    const requestA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const requestB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const requestC = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const { routes } = app({
      tasks: {
        [RUN_A]: task({ id: RUN_A }),
        [RUN_B]: task({ id: RUN_B }),
        [RUN_C]: task({ id: RUN_C }),
      },
      draftsByTask: {
        [RUN_A]: [draft({ id: "a-draft-1", kind: "layout", taskId: RUN_A })],
        [RUN_B]: [
          draft({ id: "b-content", kind: "content", taskId: RUN_B, status: "approved" }),
          draft({ id: "b-layout", kind: "layout", taskId: RUN_B, status: "approved" }),
        ],
        [RUN_C]: [
          draft({
            id: "c-content",
            kind: "content",
            taskId: RUN_C,
            status: "applied",
            appliedRef: "content-doc",
          }),
        ],
      },
      requests: [
        reviewRequest({
          id: requestA,
          runId: RUN_A,
          draftIds: ["a-draft-1"],
          requestedAt: new Date("2026-12-05T01:03:00.000Z"),
        }),
        reviewRequest({
          id: requestB,
          runId: RUN_B,
          draftIds: ["b-content", "b-layout"],
          requestedAt: new Date("2026-12-05T01:02:00.000Z"),
        }),
        reviewRequest({
          id: requestC,
          runId: RUN_C,
          draftIds: ["c-content"],
          requestedAt: new Date("2026-12-05T01:01:00.000Z"),
        }),
      ],
    });
    const body = (await (await routes.request("/reviews")).json()) as {
      data: {
        items: Array<{ id: string; section: string }>;
      };
    };
    expect(body.data.items.map((entry) => [entry.id, entry.section])).toEqual([
      [requestA, "needs_my_review"],
      [requestB, "waiting_on_someone_else"],
    ]);
    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(counts.data).toEqual({
      needsMyReview: 1,
      waitingOnSomeoneElse: 1,
      readyToApply: 0,
      actionable: 1,
    });
  });

  it("resolves a human applier and records sources from the run's documented steps", async () => {
    const { routes } = app({
      task: task({
        output: {
          summary: "done",
          steps: [{ index: 0, tool: "readDocument", status: "ok", documentIds: ["doc-9"] }],
          artifacts: [],
          stoppedReason: "completed",
        },
      }),
      drafts: [
        draft({
          id: LAYOUT_DRAFT,
          kind: "layout",
          status: "applied",
          appliedRef: "layout-doc",
          appliedBy: {
            actorType: "human",
            actorId: "user-admin",
            onBehalfOf: null,
            at: new Date("2026-12-05T02:00:00Z"),
          },
        }),
        draft({ id: CONTENT_DRAFT, kind: "content", status: "draft" }),
      ],
      requests: [reviewRequest()],
    });
    const body = (await (await routes.request("/reviews")).json()) as {
      data: {
        items: Array<{
          provenance: { sources: string[] | null };
          drafts: Array<{
            id: string;
            appliedBy: { actor: { displayName: string | null } } | null;
          }>;
        }>;
      };
    };
    const entry = body.data.items[0]!;
    expect(entry.provenance.sources).toEqual(["doc-9"]);
    expect(
      entry.drafts.find((item) => item.id === LAYOUT_DRAFT)?.appliedBy?.actor.displayName,
    ).toBe("Ada Admin");
    expect(entry.drafts.find((item) => item.id === CONTENT_DRAFT)?.appliedBy).toBeNull();
  });

  it("resolves the agent name from the same effective id the preview shows when the task link is absent", async () => {
    const { routes } = app({
      task: task({ registeredAgentId: null }),
      drafts: [
        draft({ id: LAYOUT_DRAFT, kind: "layout", registeredAgentId: AGENT_ID }),
        draft({ id: CONTENT_DRAFT, kind: "content", registeredAgentId: AGENT_ID }),
      ],
      requests: [reviewRequest()],
    });
    const body = (await (await routes.request("/reviews")).json()) as {
      data: {
        items: Array<{
          provenance: {
            agentId: string | null;
            agentName: string | null;
            agentType: string | null;
          };
        }>;
      };
    };
    expect(body.data.items[0]?.provenance).toMatchObject({
      agentId: AGENT_ID,
      agentName: "Site builder",
      agentType: "site_builder",
    });
  });

  it("reads every queue row for the caller's own org only", async () => {
    const { routes, draftService, storage } = app({
      orgId: "org-2",
      requests: [reviewRequest({ orgId: "org-2" })],
    });
    const response = await routes.request("/reviews");
    expect(response.status).toBe(200);
    expect(storage.listReviewQueuePage).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-2",
        viewerUserId: "user-reviewer",
        canManage: true,
      }),
      { limit: 50, position: null },
    );
    expect(storage.findById).toHaveBeenCalledWith("org-2", RUN_ID);
    expect(draftService.listAllForTask).toHaveBeenCalledWith("org-2", RUN_ID);
  });

  it("shows a non-reviewer starter only the request for their own run", async () => {
    const RUN_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const RUN_B = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    authState.userId = "user-starter";
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const requestA = "12121212-1212-4121-8121-121212121212";
    const requestB = "13131313-1313-4131-8131-131313131313";
    const { routes } = app({
      owner: "someone-else",
      tasks: {
        [RUN_A]: task({ id: RUN_A }),
        [RUN_B]: task({
          id: RUN_B,
          createdBy: {
            actorType: "human",
            actorId: "user-outsider",
            onBehalfOf: null,
            at: new Date("2026-12-05T00:00:00Z"),
          },
        }),
      },
      draftsByTask: {
        [RUN_A]: [draft({ id: "a-draft", kind: "layout", taskId: RUN_A })],
        [RUN_B]: [draft({ id: "b-draft", kind: "layout", taskId: RUN_B })],
      },
      requests: [
        reviewRequest({ id: requestA, runId: RUN_A, draftIds: ["a-draft"] }),
        reviewRequest({
          id: requestB,
          runId: RUN_B,
          draftIds: ["b-draft"],
          requestedBy: "user-outsider",
        }),
      ],
    });
    const body = (await (await routes.request("/reviews")).json()) as {
      data: { items: Array<{ id: string }> };
    };
    expect(body.data.items.map((entry) => entry.id)).toEqual([requestA]);
    const counts = (await (await routes.request("/reviews/counts")).json()) as {
      data: Record<string, number>;
    };
    expect(counts.data).toEqual({
      needsMyReview: 0,
      waitingOnSomeoneElse: 1,
      readyToApply: 0,
      actionable: 0,
    });
  });
});
