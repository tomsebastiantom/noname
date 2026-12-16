import { describe, expect, it } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import type { AgentDraftDTO, AgentDraftStorage } from "./draft/ports";
import { createAgentDraftService } from "./draft/service";
import {
  AGENT_DRAFTS_CURSOR_KIND,
  AGENT_TASKS_CURSOR_KIND,
  type AgentListCursorPosition,
  type AgentListPageRequest,
  agentDraftsFingerprint,
  agentTasksFingerprint,
} from "./pagination";
import type { AgentTaskDTO, AgentTaskListRow, AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";
import type {
  AgentKillSwitchDTO,
  AgentKillSwitchListRow,
  AgentKillSwitchStorage,
} from "./kill-switch/ports";
import { createAgentKillSwitchService } from "./kill-switch/service";
import {
  AGENT_KILL_SWITCHES_CURSOR_KIND,
  type AgentKillSwitchCursorPosition,
  type AgentKillSwitchPageRequest,
  agentKillSwitchesFingerprint,
} from "./pagination";

/**
 * Service-level cursor paging over an in-memory store shaped like the Postgres adapter: exact
 * `[created_at literal, id]` order `createdAt DESC, id DESC`, keyset strictly after the position,
 * `limit + 1` rows returned. The store here applies the predicate; the service only validates the
 * decoded position and builds the page, so the walk still proves tied timestamps are not skipped.
 */
const CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const C = "00000000-0000-4000-8000-000000000003";

function task(id: string, at: string): AgentTaskDTO {
  return {
    id,
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "p",
    input: {},
    output: null,
    error: null,
    model: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
    heartbeatAt: null,
  };
}

function draft(id: string, at: string): AgentDraftDTO {
  return {
    id,
    orgId: "org-1",
    taskId: null,
    registeredAgentId: "agent-1",
    agentType: "automation",
    kind: "content",
    status: "draft",
    summary: "s",
    payload: {},
    baseHash: null,
    appliedRef: null,
    applyClaimedAt: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

/** Descending `[at, id]` keyset over the given rows, returning at most `limit + 1` rows. */
function sliceRows<T extends { id: string; cursorCreatedAt: string }>(
  rows: T[],
  page: AgentListPageRequest,
): T[] {
  const sorted = [...rows].sort((left, right) => {
    if (left.cursorCreatedAt !== right.cursorCreatedAt) {
      return left.cursorCreatedAt < right.cursorCreatedAt ? 1 : -1;
    }
    return left.id < right.id ? 1 : -1;
  });
  const after =
    page.position === null
      ? sorted
      : sorted.filter(
          (row) =>
            row.cursorCreatedAt < page.position![0] ||
            (row.cursorCreatedAt === page.position![0] && row.id < page.position![1]),
        );
  return after.slice(0, page.limit + 1);
}

describe("agent list cursor pages", () => {
  it("walks tied task timestamps with page size 1 without gaps or duplicates", async () => {
    const rows: AgentTaskListRow[] = [
      [A, "2026-12-05T00:00:00.000001"],
      [B, "2026-12-05T00:00:00.000001"],
      [C, "2026-12-04T00:00:00.000000"],
    ].map(([id, at]) => ({ ...task(id!, at!), cursorCreatedAt: at! }));
    const list = async (
      _orgId: string,
      _filters: unknown,
      page: AgentListPageRequest,
    ): Promise<AgentTaskListRow[]> => sliceRows(rows, page);
    const service = createAgentService(
      { list } as unknown as AgentTaskStorage,
      undefined,
      () => new Date(),
      undefined,
      undefined,
      CODEC,
    );

    const seen: string[] = [];
    let position: AgentListCursorPosition | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.list(
        "org-1",
        {},
        { limit: 1, position },
      );
      seen.push(...page.items.map((row) => row.id));
      if (page.nextCursor === null) break;
      position = CODEC.decode<AgentListCursorPosition>(page.nextCursor, {
        kind: AGENT_TASKS_CURSOR_KIND,
        fingerprint: agentTasksFingerprint({}),
      });
    }
    expect(seen).toEqual([B, A, C]);

    // The cursor is the self-contained position of the last returned row: deleting that boundary
    // row from the store must not break the next page.
    const first = await service.list("org-1", {}, { limit: 1, position: null });
    const nextPosition = CODEC.decode<AgentListCursorPosition>(first.nextCursor!, {
      kind: AGENT_TASKS_CURSOR_KIND,
      fingerprint: agentTasksFingerprint({}),
    });
    rows.splice(rows.findIndex((row) => row.id === B), 1);
    const next = await service.list("org-1", {}, { limit: 1, position: nextPosition });
    expect(next.items.map((row) => row.id)).toEqual([A]);
  });

  it("rejects a decoded position that is not a timestamp/id tuple", async () => {
    const service = createAgentService(
      {
        list: async () => [],
      } as unknown as AgentTaskStorage,
      undefined,
      () => new Date(),
      undefined,
      undefined,
      CODEC,
    );
    await expect(
      service.list("org-1", {}, { limit: 1, position: ["nope", "nope"] as never }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("walks tied draft timestamps with page size 1 without gaps or duplicates", async () => {
    const rows = [
      [A, "2026-12-05T00:00:00.000002"],
      [B, "2026-12-05T00:00:00.000002"],
      [C, "2026-12-03T00:00:00.000000"],
    ].map(([id, at]) => ({ ...draft(id!, at!), cursorCreatedAt: at! }));
    const service = createAgentDraftService({
      appliers: {},
      cursorCodec: CODEC,
      storage: {
        listDrafts: async (_orgId: string, _filters: unknown, page: AgentListPageRequest) =>
          sliceRows(rows, page),
      } as unknown as AgentDraftStorage,
    });

    const seen: string[] = [];
    let position: AgentListCursorPosition | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.list("org-1", {}, { limit: 1, position });
      seen.push(...page.items.map((row) => row.id));
      if (page.nextCursor === null) break;
      position = CODEC.decode<AgentListCursorPosition>(page.nextCursor, {
        kind: AGENT_DRAFTS_CURSOR_KIND,
        fingerprint: agentDraftsFingerprint({}),
      });
    }
    expect(seen).toEqual([B, A, C]);
  });
});

describe("kill-switch cursor pages", () => {
  it("walks tied agent switches in tenant-first scope order without gaps or duplicates", async () => {
    const rows: AgentKillSwitchListRow[] = [
      {
        id: A,
        orgId: "org-1",
        scope: "tenant",
        agentId: null,
        enabled: true,
        reason: "tenant",
        updatedBy: "user-1",
        updatedAt: new Date("2026-12-05T00:00:00Z"),
        cursorCreatedAt: "2026-12-05T00:00:00.000000",
      },
      {
        id: B,
        orgId: "org-1",
        scope: "agent",
        agentId: "agent-1",
        enabled: true,
        reason: "agent-b",
        updatedBy: "user-1",
        updatedAt: new Date("2026-12-05T00:00:01Z"),
        cursorCreatedAt: "2026-12-05T00:00:01.000000",
      },
      {
        id: C,
        orgId: "org-1",
        scope: "agent",
        agentId: "agent-2",
        enabled: true,
        reason: "agent-c",
        updatedBy: "user-1",
        updatedAt: new Date("2026-12-05T00:00:01Z"),
        cursorCreatedAt: "2026-12-05T00:00:01.000000",
      },
    ];
    const slice = (page: AgentKillSwitchPageRequest): AgentKillSwitchListRow[] => {
      const sorted = [...rows].sort((left, right) => {
        if (left.scope !== right.scope) return left.scope < right.scope ? 1 : -1;
        if (left.cursorCreatedAt !== right.cursorCreatedAt) {
          return left.cursorCreatedAt < right.cursorCreatedAt ? -1 : 1;
        }
        return left.id < right.id ? -1 : 1;
      });
      return sorted
        .filter((row) => {
          if (!page.position) return true;
          const [scope, at, id] = page.position;
          if (row.scope !== scope) return row.scope < scope;
          if (row.cursorCreatedAt !== at) return row.cursorCreatedAt > at;
          return row.id > id;
        })
        .slice(0, page.limit + 1);
    };
    const storage: AgentKillSwitchStorage = {
      getKillSwitch: async () => null,
      listKillSwitches: async (_orgId, page) => slice(page),
      listActiveKillSwitches: async () => [],
      upsertKillSwitch: async () => rows[0] as AgentKillSwitchDTO,
    };
    const service = createAgentKillSwitchService({ storage, cursorCodec: CODEC });

    const seen: string[] = [];
    let position: AgentKillSwitchCursorPosition | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.list("org-1", { limit: 1, position });
      seen.push(...page.items.map((row) => row.reason ?? ""));
      if (page.nextCursor === null) break;
      position = CODEC.decode<AgentKillSwitchCursorPosition>(page.nextCursor, {
        kind: AGENT_KILL_SWITCHES_CURSOR_KIND,
        fingerprint: agentKillSwitchesFingerprint(),
      });
    }
    expect(seen).toEqual(["tenant", "agent-b", "agent-c"]);

    await expect(
      service.list("org-1", { limit: 1, position: ["agent", "not-a-time", A] as never }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("derives paused ids from the tenant row or the enabled switches for the supplied page ids", async () => {
    const listed = vi.fn(async () => [
      {
        orgId: "org-1",
        scope: "agent" as const,
        agentId: A,
        enabled: true,
        reason: null,
        updatedBy: "user-1",
        updatedAt: new Date("2026-12-05T00:00:00Z"),
      },
    ]);
    const service = createAgentKillSwitchService({
      storage: {
        getKillSwitch: async () => null,
        listKillSwitches: async () => [],
        listActiveKillSwitches: listed,
        upsertKillSwitch: async () => {
          throw new Error("unused");
        },
      },
    });
    expect(await service.pausedAgentIds("org-1", [])).toEqual(new Set());
    expect(listed).not.toHaveBeenCalled();
    expect(await service.pausedAgentIds("org-1", [A, B])).toEqual(new Set([A]));
    expect(listed).toHaveBeenCalledWith("org-1", [A, B]);
  });
});
