import { randomUUID } from "node:crypto";
import type { CursorPage } from "@noname/contracts";
import { ConflictError, NotFoundError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import {
  SCHEDULE_DEFINITIONS,
  type ScheduleDefinition,
  type ScheduleHandler,
  type ScheduleResult,
} from "./definitions";
import {
  lazySchedulesCursorCodec,
  SCHEDULE_LIST_CURSOR_KIND,
  SCHEDULE_RUNS_CURSOR_KIND,
  scheduleListFingerprint,
  scheduleRunsFingerprint,
} from "./pagination";
import type {
  ScheduleListPosition,
  ScheduleRow,
  ScheduleRunPosition,
  ScheduleRunRow,
  ScheduleStore,
} from "./ports";

/** A run may hold the schedule longer than most handlers take; the deadline is crash recovery, not a timeout. */
const EXECUTION_LEASE_MS = 15 * 60_000;

export type ScheduleRun = {
  startedAt: string;
  finishedAt: string | null;
  status: string;
  items: number | null;
  dryRun: boolean;
  error: string | null;
};

export type ScheduleView = {
  id: string;
  definition: string;
  label: string | null;
  description: string;
  pattern: string;
  paused: boolean;
  dryRun: boolean;
  /** `unavailable` means the definition exists but has no handler — visible, not fatal. */
  available: boolean;
  lastRun: ScheduleRun | null;
};

export type ScheduleListPage = CursorPage<ScheduleView> & {
  definitions: ScheduleDefinition[];
};

export interface SchedulePageRequest<TPosition> {
  limit: number;
  position: TPosition | null;
}

export type ScheduleService = {
  list(page?: SchedulePageRequest<ScheduleListPosition>): Promise<ScheduleListPage>;
  /** Internal registration read: every schedule (not an HTTP collection; the API is cursor-paged). */
  listAll(): Promise<ScheduleView[]>;
  create(input: {
    definition: string;
    pattern: string;
    label?: string;
    actorId: string;
  }): Promise<ScheduleView>;
  remove(id: string, actorId: string): Promise<void>;
  setPaused(id: string, paused: boolean, actorId: string): Promise<void>;
  setPattern(id: string, pattern: string, actorId: string): Promise<void>;
  setDryRun(id: string, dryRun: boolean, actorId: string): Promise<void>;
  runs(
    id: string,
    page?: SchedulePageRequest<ScheduleRunPosition>,
  ): Promise<CursorPage<ScheduleRun>>;
  execute(id: string): Promise<ScheduleResult>;
  /** Creates one default schedule per definition that has none, so a capability works out of the box. */
  ensureDefaults(): Promise<number>;
  /** Marks runs left `running` by a dead process; returns how many were cleaned. */
  failStaleRuns(olderThanMs?: number): Promise<number>;
};

const CRON_FIELDS = 5;

function assertPattern(pattern: string): string {
  const trimmed = pattern.trim();
  // Anything but 5 fields is a schedule that silently never fires; refusing it here is the only place that can.
  if (trimmed.split(/\s+/).length !== CRON_FIELDS) {
    throw new ConflictError("Pattern must be a 5-field cron expression", { pattern });
  }
  return trimmed;
}

export function createScheduleService(
  deps: {
    store: ScheduleStore;
    handlers: Record<string, ScheduleHandler>;
    onMissingHandler?: (name: string, reason: string) => void;
  },
  options: {
    /** Test/deployment injection; production resolves the shared env codec lazily. */
    cursorCodec?: CursorCodec;
  } = {},
): ScheduleService {
  const { store, handlers } = deps;
  const cursorCodec = options.cursorCodec ?? lazySchedulesCursorCodec();

  for (const definition of SCHEDULE_DEFINITIONS) {
    if (!handlers[definition.name]) {
      // Not fatal on purpose: one misconfigured schedule must not stop tenant traffic. It stays visible instead.
      deps.onMissingHandler?.(definition.name, "no handler registered for this definition");
    }
  }

  const definitionOf = (name: string): ScheduleDefinition => {
    const definition = SCHEDULE_DEFINITIONS.find((item) => item.name === name);
    if (!definition) throw new NotFoundError("Schedule definition", name);
    return definition;
  };

  async function rowOf(id: string) {
    const row = await store.findById(id);
    if (!row) throw new NotFoundError("Schedule", id);
    return row;
  }

  function toRun(row: ScheduleRunRow): ScheduleRun {
    return {
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
      status: row.status,
      items: row.items,
      dryRun: row.dryRun === "true",
      error: row.error,
    };
  }

  function toView(row: ScheduleRow, lastRun: ScheduleRun | null): ScheduleView {
    return {
      id: row.id,
      definition: row.definition,
      label: row.label,
      description:
        SCHEDULE_DEFINITIONS.find((item) => item.name === row.definition)?.description ?? "",
      pattern: row.pattern,
      paused: row.paused === "true",
      dryRun: row.dryRun === "true",
      available: Boolean(handlers[row.definition]),
      lastRun,
    };
  }

  async function viewsOf(rows: ScheduleRow[]): Promise<ScheduleView[]> {
    const recent = await store.recentRuns(400);
    const latest = new Map<string, ScheduleRun>();
    for (const run of recent) {
      if (run.scheduleId && !latest.has(run.scheduleId)) latest.set(run.scheduleId, toRun(run));
    }
    return rows.map((row) => toView(row, latest.get(row.id) ?? null));
  }

  return {
    async list(page: SchedulePageRequest<ScheduleListPosition> = { limit: 50, position: null }) {
      const rows = await store.listPage({ limit: page.limit, position: page.position });
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorCreatedAt, row.id] as const,
        {
          codec: cursorCodec,
          kind: SCHEDULE_LIST_CURSOR_KIND,
          fingerprint: scheduleListFingerprint(),
        },
      );

      return {
        items: await viewsOf(built.items),
        nextCursor: built.nextCursor,
        definitions: SCHEDULE_DEFINITIONS,
      };
    },

    async listAll() {
      return viewsOf(await store.list());
    },

    async create({ definition, pattern, label, actorId }) {
      definitionOf(definition);
      const row = await store.insertSchedule({
        definition,
        pattern: assertPattern(pattern),
        label: label?.trim() || null,
        createdBy: actorId,
      });
      return toView(row, null);
    },

    async remove(id) {
      await rowOf(id);
      // Runs keep their own copy of `definition`, so history survives the schedule that produced it.
      await store.deleteSchedule(id);
    },

    async setPaused(id, paused) {
      await rowOf(id);
      await store.updateSchedule(id, { paused: paused ? "true" : "false" });
    },

    async setPattern(id, pattern) {
      await rowOf(id);
      await store.updateSchedule(id, { pattern: assertPattern(pattern) });
    },

    async setDryRun(id, dryRun) {
      await rowOf(id);
      await store.updateSchedule(id, { dryRun: dryRun ? "true" : "false" });
    },

    async runs(id, page: SchedulePageRequest<ScheduleRunPosition> = { limit: 50, position: null }) {
      const row = await rowOf(id);
      const rows = await store.runsPage(row.id, { limit: page.limit, position: page.position });
      const built = pageFromRows(
        rows,
        page.limit,
        (run) => [run.cursorStartedAt, run.id] as const,
        {
          codec: cursorCodec,
          kind: SCHEDULE_RUNS_CURSOR_KIND,
          fingerprint: scheduleRunsFingerprint(row.id),
        },
      );
      return { items: built.items.map(toRun), nextCursor: built.nextCursor };
    },

    async execute(id) {
      const row = await rowOf(id);
      if (row.paused === "true") throw new ConflictError(`Schedule ${id} is paused`, { id });

      // One run at a time per schedule, across replicas: the claim is an atomic compare-and-set on the
      // lease, so a second replica skips instead of duplicating the work.
      const owner = `${process.pid}:${randomUUID()}`;
      const claimed = await store.claimSchedule(row.id, owner, EXECUTION_LEASE_MS, new Date());
      if (!claimed) {
        throw new ConflictError(`Schedule ${id} is already running`, { id });
      }

      const handler = handlers[row.definition];
      if (!handler) {
        await store.insertRun({
          scheduleId: row.id,
          definition: row.definition,
          status: "skipped",
          dryRun: row.dryRun,
          items: 0,
          finishedAt: new Date(),
          error: "no handler registered for this definition",
        });
        throw new ConflictError(`Definition ${row.definition} has no handler`, { id });
      }

      const dryRun = row.dryRun === "true";
      const run = await store.insertRun({
        scheduleId: row.id,
        definition: row.definition,
        status: "running",
        dryRun: row.dryRun,
      });

      try {
        const result = await handler({ dryRun });
        // The column is an integer: a fractional count would fail at the store *after* the run, leaving history saying "ok".
        if (!Number.isInteger(result.items) || result.items < 0) {
          throw new ConflictError("Schedule handler returned a non-integer item count", {
            items: result.items,
          });
        }
        await store.updateRun(run.id, {
          status: "ok",
          items: result.items,
          dryRun: result.dryRun ? "true" : "false",
          finishedAt: new Date(),
        });
        return result;
      } catch (cause) {
        await store.updateRun(run.id, {
          status: "failed",
          error: cause instanceof Error ? cause.message : String(cause),
          finishedAt: new Date(),
        });
        throw cause;
      } finally {
        await store.releaseSchedule(row.id, owner).catch(() => {
          // The lease expires on its own; a failed release must not mask the run's outcome.
        });
      }
    },

    async ensureDefaults() {
      const existing = await store.list();
      let created = 0;
      for (const definition of SCHEDULE_DEFINITIONS) {
        const rows = existing.filter((row) => row.definition === definition.name);
        if (rows.length === 0) {
          await store.insertSchedule({
            definition: definition.name,
            pattern: definition.defaultPattern,
            dryRun: definition.dryRunDefault ? "true" : "false",
            isDefault: "true",
            createdBy: "system",
          });
          created += 1;
          continue;
        }
        // An auto-created schedule still on a pattern that used to be this definition's default is upgraded
        // once; a custom schedule, or an operator who chose another pattern, is left alone.
        for (const row of rows) {
          if (
            row.isDefault === "true" &&
            row.pattern !== definition.defaultPattern &&
            definition.retiredDefaultPatterns?.includes(row.pattern)
          ) {
            await store.updateSchedule(row.id, { pattern: definition.defaultPattern });
          }
        }
      }
      return created;
    },

    async failStaleRuns(olderThanMs = 6 * 60 * 60 * 1000) {
      return store.markStaleRuns(new Date(Date.now() - olderThanMs));
    },
  };
}
