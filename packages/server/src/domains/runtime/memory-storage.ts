import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError } from "../../kernel/errors/domain-error";
import {
  compareInstanceSearchRows,
  instanceSearchSortMicros,
  matchesInstanceSearch,
} from "./instance-query";
import type {
  PendingTransition,
  StateMachineDefinition,
  StateMachineInstanceDTO,
  StateMachineInstanceSearchFilter,
  StateMachineStorage,
  TransitionRecord,
} from "./ports";

/**
 * An in-memory `StateMachineStorage`, for the tests **and** the measurement harness (RFC-WORKFLOW-006 §7 step 4).
 *
 * The repo already keeps one of these in production source (`domains/workflows/memory-store.ts`), for the same reason: a
 * harness that measures a transition has to run the *real* orchestrator, and the orchestrator's only outbound dependency is
 * this port. A fresh storage double per test file is how the doubles drift from the adapter they stand in for.
 *
 * It mirrors the Postgres adapter's contract where the orchestrator depends on it:
 *
 * - `findDefinition` answers the **pinned** version when asked for one and the newest when not (an instance pins the
 *   version it started on — RFC-005 §D3);
 * - `commitTransition` is a **compare-and-swap**: a stale `expectedRevision` throws `ConflictError` and writes nothing,
 *   which is the property the occurrence gate (one commit per occurrence) rests on;
 * - transition rows are appended in commit order, and `markTransitionPublished`/`listUnpublishedTransitions` behave like
 *   the outbox the relay drains.
 */
export interface MemoryStateMachineStorage extends StateMachineStorage {
  /** Every transition row written, in order — what the harness and the occurrence tests count. */
  transitions(): readonly TransitionRecord[];
}

export function createMemoryStateMachineStorage(
  options: { definitions?: readonly StateMachineDefinition[]; now?: () => Date } = {},
): MemoryStateMachineStorage {
  const now = options.now ?? (() => new Date());
  /** `<orgId>\0<name>` → versions. Seeded definitions live under `""` until a tenant saves its own. */
  const definitions = new Map<string, StateMachineDefinition[]>();
  const instances = new Map<string, StateMachineInstanceDTO>();
  const records: TransitionRecord[] = [];
  /** `recordId` → the `(instanceId, revision)` pair the delivery marker is keyed by. */
  const revisionOf = new Map<string, { instanceId: string; revision: number }>();
  const published = new Set<string>();

  for (const definition of options.definitions ?? []) {
    const key = `\u0000${definition.name}`;
    definitions.set(key, [...(definitions.get(key) ?? []), definition]);
  }

  const versions = (orgId: string, name: string): StateMachineDefinition[] => [
    ...(definitions.get(`\u0000${name}`) ?? []),
    ...(definitions.get(`${orgId}\u0000${name}`) ?? []),
  ];

  return {
    async findDefinition(orgId, name, version) {
      const candidates = versions(orgId, name).filter(
        (candidate) => version === undefined || (candidate.version ?? 1) === version,
      );
      const newest = [...candidates].sort(
        (left, right) => (right.version ?? 1) - (left.version ?? 1),
      )[0];
      return newest ? { ...newest } : null;
    },

    async saveDefinition(orgId, definition) {
      const key = `${orgId}\u0000${definition.name}`;
      const saved = { ...definition, version: definition.version ?? 1 };
      const rows = (definitions.get(key) ?? []).filter(
        (candidate) => (candidate.version ?? 1) !== saved.version,
      );
      definitions.set(key, [...rows, saved]);
      return { ...saved };
    },

    async listDefinitions(orgId, page) {
      const prefix = `${orgId}\u0000`;
      // `state_machines` holds one current row per name; the memory definition array keeps every
      // saved version, so the list exposes the newest version of each name just like Postgres.
      const current = new Map<string, StateMachineDefinition>();
      for (const [key, rows] of definitions.entries()) {
        if (!key.startsWith(prefix)) continue;
        for (const row of rows) {
          const existing = current.get(row.name);
          if (!existing || (row.version ?? 1) > (existing.version ?? 1)) {
            current.set(row.name, row);
          }
        }
      }
      const boundary = page.position;
      return [...current.values()]
        .filter((row) => {
          if (!boundary) return true;
          const version = row.version ?? 1;
          return row.name > boundary[0] || (row.name === boundary[0] && version > boundary[1]);
        })
        .sort((left, right) => {
          if (left.name !== right.name) return left.name < right.name ? -1 : 1;
          return (left.version ?? 1) - (right.version ?? 1);
        })
        .slice(0, page.limit + 1)
        .map((row) => ({ ...row }));
    },

    async createInstance(orgId, stateMachine, initialState, context, typeVersion) {
      const instance: StateMachineInstanceDTO = {
        id: randomUUID(),
        orgId,
        stateMachine,
        currentState: initialState,
        context: { ...context },
        revision: 1,
        typeVersion,
        createdAt: now(),
        updatedAt: now(),
      };
      instances.set(instance.id, instance);
      return instance;
    },

    async findInstance(orgId, id) {
      const instance = instances.get(id);
      return instance && instance.orgId === orgId ? instance : null;
    },

    async commitTransition(instance, expectedRevision, event, result, params) {
      const current = instances.get(instance.id);
      if (!current) throw new NotFoundError("aggregate instance", instance.id);
      if ((current.revision ?? 1) !== expectedRevision) {
        // The CAS the occurrence gate rests on: a second computation for the same occurrence cannot commit.
        throw new ConflictError("Aggregate instance revision is stale", {
          expectedRevision,
          currentRevision: current.revision ?? 1,
        });
      }
      const saved: StateMachineInstanceDTO = { ...instance, updatedAt: now() };
      instances.set(instance.id, saved);
      const record: TransitionRecord = {
        id: randomUUID(),
        instanceId: instance.id,
        event,
        fromState: result.fromState,
        toState: result.toState,
        params: { ...params },
        guardResult: {},
        success: result.success,
        ...(result.error ? { error: result.error } : {}),
        createdAt: now(),
      };
      records.push(record);
      // `(instanceId, revision)` is the transition row's natural key — the same key the Postgres adapter's marker uses.
      revisionOf.set(record.id, {
        instanceId: record.instanceId,
        revision: saved.revision ?? expectedRevision + 1,
      });
      return saved;
    },

    async listInstancePage(orgId, scope, page) {
      const cartType = scope.cartStateMachine;
      const viewer = scope.viewerUserId?.trim();
      const boundary = page.position;
      const boundaryMicros = boundary ? BigInt(boundary[0]) : null;
      return [...instances.values()]
        .filter((instance) => {
          if (instance.orgId !== orgId) return false;
          if (!cartType || instance.stateMachine !== cartType) return true;
          if (!viewer) return false;
          const owner = instance.context.ownerUserId;
          if (typeof owner === "string" && owner.length > 0) return owner === viewer;
          return !owner && instance.context.guest === true;
        })
        .filter((instance) => {
          if (!boundary || boundaryMicros === null) return true;
          const micros = BigInt(instance.createdAt.getTime()) * 1000n;
          return (
            micros < boundaryMicros || (micros === boundaryMicros && instance.id < boundary[1])
          );
        })
        .sort((left, right) => {
          const leftMicros = left.createdAt.getTime();
          const rightMicros = right.createdAt.getTime();
          if (leftMicros !== rightMicros) return rightMicros - leftMicros;
          return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
        })
        .slice(0, page.limit + 1)
        .map((instance) => ({
          ...instance,
          cursorSortAt: (BigInt(instance.createdAt.getTime()) * 1000n).toString(),
        }));
    },

    async searchInstances(orgId, query: StateMachineInstanceSearchFilter, page) {
      const boundary = page.position;
      const boundaryMicros = boundary ? BigInt(boundary[0]) : null;
      return [...instances.values()]
        .filter((instance) => instance.orgId === orgId && matchesInstanceSearch(instance, query))
        .filter((instance) => {
          if (!boundary || boundaryMicros === null) return true;
          const micros = instanceSearchSortMicros(instance, query.contextDateField);
          return (
            micros < boundaryMicros || (micros === boundaryMicros && instance.id < boundary[1])
          );
        })
        .sort((left, right) => compareInstanceSearchRows(left, right, query.contextDateField))
        .slice(0, page.limit + 1)
        .map((instance) => ({
          ...instance,
          cursorSortAt: instanceSearchSortMicros(instance, query.contextDateField).toString(),
        }));
    },

    async logTransition(instanceId, event, result, params) {
      records.push({
        id: randomUUID(),
        instanceId,
        event,
        fromState: result.fromState,
        toState: result.toState,
        params: { ...params },
        guardResult: {},
        success: result.success,
        ...(result.error ? { error: result.error } : {}),
        createdAt: now(),
      });
    },

    async listTransitions(instanceId) {
      return records.filter((record) => record.instanceId === instanceId);
    },

    async markTransitionPublished(instanceId, revision) {
      published.add(`${instanceId}:${revision}`);
    },

    async listUnpublishedTransitions(limit, olderThan): Promise<PendingTransition[]> {
      return records
        .filter((record) => record.createdAt < olderThan)
        .filter((record) => {
          const key = revisionOf.get(record.id);
          // A rejection-log row carries no revision, so there is nothing to mark published: it is never in the outbox.
          return key ? !published.has(`${key.instanceId}:${key.revision}`) : false;
        })
        .slice(0, limit)
        .map((record) => {
          const key = revisionOf.get(record.id);
          return {
            id: record.id,
            instanceId: record.instanceId,
            orgId: null,
            revision: key?.revision ?? null,
            event: record.event,
            fromState: record.fromState,
            toState: record.toState,
            params: record.params,
          };
        });
    },

    transitions() {
      return [...records];
    },
  };
}

/** Seed a storage's definitions for one tenant (the tests and the harness both start this way). */
export async function seedStateMachines(
  storage: StateMachineStorage,
  orgId: string,
  definitions: readonly StateMachineDefinition[],
): Promise<void> {
  for (const definition of definitions) {
    await storage.saveDefinition(orgId, definition);
  }
}
