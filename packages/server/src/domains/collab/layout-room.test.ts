import type { Chunk, StorageKey } from "@automerge/automerge-repo/slim";
import { describe, expect, it } from "vitest";
import type { LayoutDocumentService, LayoutDTO } from "../../kernel/documents/ports";
import { ConflictError } from "../../kernel/errors/domain-error";
import {
  automergeStorageKeyMatchesPrefix,
  encodeAutomergeStorageKey,
} from "./automerge-storage-key";
import type { CollabAutomergeChunkStore } from "./collab-automerge-chunk-store";
import { createLayoutCollabRoomManager } from "./layout-room";

/**
 * The persistence contract this lane fixes (L46).
 *
 * The live defect: two editor tabs on one layout document flipped every ~4–9 s, the API logged
 * `snapshot persist failed … 55P03`, and the process died on an unhandled `insert into
 * "collab_automerge_chunks" … 55P03`. The room had no write lane (a second pass was dropped), no retry,
 * and — the flip — it decided who owned the row by comparing *content* with no write watermark, so a
 * row that was not newer than the room's own acknowledged write could still replace the live
 * Automerge document and be rendered by both tabs.
 *
 * These are the room-manager level cases; the storage boundary and the chunk store have their own
 * files.
 */

const ORG = "org-1";
const LAYOUT = "11111111-1111-4111-8111-111111111111";

/** Known catalogue block type with no required props — `validateSpec` runs on every persist. */
function stack(children: string[]): Record<string, unknown> {
  return { type: "StackBase", props: {}, children };
}

function specWithChildren(rootChildren: string[]): Record<string, unknown> {
  return {
    root: "r",
    elements: { r: stack(rootChildren), a: stack([]), b: stack([]), c: stack([]) },
  };
}

const BASE_SPEC = specWithChildren(["a", "b"]);
const REORDERED_SPEC = specWithChildren(["b", "a"]);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** jsonb does not preserve object key order: Postgres returns keys in its own canonical order. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) out[key] = canonicalize(record[key]);
  return out;
}

function lockTimeout(): Error {
  return new Error(`Failed query: insert into "collab_automerge_chunks" …`, {
    cause: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }),
  });
}

type FakeLayoutStore = {
  service: LayoutDocumentService;
  /** Specs the room asked Postgres to store, in order. */
  updates: { spec: Record<string, unknown>; ifMatch?: string }[];
  attempts: () => number;
  maxInFlight: () => number;
  inFlight: () => number;
  /** Fail the next `update` calls with these causes, in order. */
  failNext: (...causes: unknown[]) => void;
  /** Hold every `update` inside its DB call until released — models a slow/lock-contended write. */
  gate: () => () => void;
  rowSpec: () => Record<string, unknown>;
  /** Pretend another writer (agent, HTTP save, another replica) landed this row now. */
  writeRow: (spec: Record<string, unknown>) => void;
  /** Pretend the persisted row is this — including going *backwards* to an older snapshot. */
  setRow: (spec: Record<string, unknown>, updatedAtMs: number) => void;
  now: () => number;
};

function createFakeLayoutStore(initialSpec: Record<string, unknown>): FakeLayoutStore {
  let now = Date.parse("2026-12-09T00:00:00.000Z");
  let spec = clone(initialSpec);
  let updatedAtMs = now;
  const updates: { spec: Record<string, unknown>; ifMatch?: string }[] = [];
  const failures: unknown[] = [];
  const gates: (() => void)[] = [];
  let held: Promise<void> | null = null;
  let inFlight = 0;
  let maxInFlight = 0;
  let attempts = 0;

  function toDto(): LayoutDTO {
    return {
      id: LAYOUT,
      orgId: ORG,
      type: "layout",
      key: "home",
      version: 1,
      schemaVersion: 1,
      segment: "default",
      environment: "live",
      snapshotId: null,
      status: "draft",
      baseVersion: null,
      data: { spec: clone(spec) },
      meta: {},
      collectionId: null,
      createdAt: new Date(now),
      updatedAt: new Date(updatedAtMs),
    } as unknown as LayoutDTO;
  }

  const service = {
    async get() {
      return toDto();
    },
    async update(
      _orgId: string,
      _id: string,
      input: { spec: Record<string, unknown> },
      options?: { ifMatchUpdatedAt?: string },
    ) {
      attempts += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (held) await held;
        const failure = failures.shift();
        if (failure) throw failure;
        if (
          options?.ifMatchUpdatedAt !== undefined &&
          options.ifMatchUpdatedAt !== new Date(updatedAtMs).toISOString()
        ) {
          throw new ConflictError("Someone else saved this layout — refresh to see their changes", {
            id: LAYOUT,
            updatedAt: new Date(updatedAtMs).toISOString(),
          });
        }
        spec = canonicalize(clone(input.spec)) as Record<string, unknown>;
        now += 1000;
        updatedAtMs = now;
        updates.push({ spec: clone(spec), ifMatch: options?.ifMatchUpdatedAt });
        return toDto();
      } finally {
        inFlight -= 1;
      }
    },
  } as unknown as LayoutDocumentService;

  return {
    service,
    updates,
    attempts: () => attempts,
    maxInFlight: () => maxInFlight,
    inFlight: () => inFlight,
    failNext: (...causes) => {
      failures.push(...causes);
    },
    gate: () => {
      held = new Promise<void>((resolve) => {
        gates.push(resolve);
      });
      return () => {
        held = null;
        for (const release of gates.splice(0)) release();
      };
    },
    rowSpec: () => clone(spec),
    writeRow: (next) => {
      now += 5000;
      updatedAtMs = now;
      spec = canonicalize(clone(next)) as Record<string, unknown>;
    },
    setRow: (next, atMs) => {
      spec = canonicalize(clone(next)) as Record<string, unknown>;
      updatedAtMs = atMs;
    },
    now: () => now,
  };
}

/** In-memory automerge-repo storage — the room needs one to build its repo. */
function createMemoryChunkStore(): CollabAutomergeChunkStore {
  const rows = new Map<string, Uint8Array>();
  const rowKey = (orgId: string, layoutId: string, storageKey: string) =>
    `${orgId}\0${layoutId}\0${storageKey}`;

  const store: CollabAutomergeChunkStore = {
    async load(orgId, layoutId, key) {
      return rows.get(rowKey(orgId, layoutId, encodeAutomergeStorageKey(key)));
    },
    async save(orgId, layoutId, key, data) {
      rows.set(rowKey(orgId, layoutId, encodeAutomergeStorageKey(key)), data);
    },
    async remove(orgId, layoutId, key) {
      rows.delete(rowKey(orgId, layoutId, encodeAutomergeStorageKey(key)));
    },
    async loadRange(orgId, layoutId, keyPrefix) {
      const chunks: Chunk[] = [];
      for (const [compound, data] of rows.entries()) {
        const [storedOrg, storedLayout, storageKey] = compound.split("\0");
        if (storedOrg !== orgId || storedLayout !== layoutId) continue;
        if (!automergeStorageKeyMatchesPrefix(storageKey!, keyPrefix)) continue;
        chunks.push({
          key: (storageKey as string).split("\x1f").map((segment) => decodeURIComponent(segment)),
          data,
        });
      }
      return chunks;
    },
    async removeRange(orgId, layoutId, keyPrefix) {
      for (const chunk of await store.loadRange(orgId, layoutId, keyPrefix)) {
        await store.remove(orgId, layoutId, chunk.key as StorageKey);
      }
    },
  };
  return store;
}

/** Debounce long enough that only `flushPersist` runs a pass: the tests drive persistence explicitly. */
const NO_DEBOUNCE_MS = 3_600_000;

function createManager(store: FakeLayoutStore) {
  return createLayoutCollabRoomManager({
    layout: store.service,
    chunkStore: createMemoryChunkStore(),
    persistDebounceMs: NO_DEBOUNCE_MS,
  });
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("layout room persistence is serialized per room", () => {
  it("runs a second concurrent persist after the first, and the last writer's state wins", async () => {
    const store = createFakeLayoutStore(BASE_SPEC);
    const rooms = createManager(store);
    await rooms.getSpec(ORG, LAYOUT);

    await rooms.applySpec(ORG, LAYOUT, REORDERED_SPEC);
    const release = store.gate();
    const first = rooms.flushPersist(ORG, LAYOUT);
    await waitFor(() => store.inFlight() === 1, "the first pass to reach the row write");

    // The other tab (or the agent) edits while that write is in flight.
    const second = rooms.applySpec(ORG, LAYOUT, specWithChildren(["b", "a", "c"]));
    await second;
    const queued = rooms.flushPersist(ORG, LAYOUT);

    release();
    await Promise.all([first, queued]);

    // The parent dropped the queued pass (`persisting` boolean): the row kept the older snapshot, so
    // the newest edit was silently lost and the next debounce wrote it again — the oscillation's shape.
    expect(store.maxInFlight()).toBe(1);
    expect(store.updates).toHaveLength(2);
    expect(store.rowSpec()).toEqual(await rooms.getSpec(ORG, LAYOUT));
  });

  it("retries a lock timeout (55P03) and persists the same snapshot", async () => {
    const store = createFakeLayoutStore(BASE_SPEC);
    const rooms = createManager(store);
    await rooms.getSpec(ORG, LAYOUT);

    store.failNext(lockTimeout());
    await rooms.applySpec(ORG, LAYOUT, REORDERED_SPEC);
    await rooms.flushPersist(ORG, LAYOUT);

    expect(store.attempts()).toBe(2);
    expect(store.updates).toHaveLength(1);
    expect(store.rowSpec()).toEqual(REORDERED_SPEC);
  });
});

describe("layout room re-imports only a genuinely newer row", () => {
  it("keeps the room authoritative after a failed persist, even when the row is an older snapshot", async () => {
    const store = createFakeLayoutStore(BASE_SPEC);
    const rooms = createManager(store);
    await rooms.getSpec(ORG, LAYOUT);

    // A successful write moves the watermark.
    await rooms.applySpec(ORG, LAYOUT, REORDERED_SPEC);
    await rooms.flushPersist(ORG, LAYOUT);
    expect(store.rowSpec()).toEqual(REORDERED_SPEC);

    // The next pass fails: the lock timeout survived every retry. The row is now behind the room.
    store.failNext(lockTimeout(), lockTimeout(), lockTimeout());
    await rooms.applySpec(ORG, LAYOUT, specWithChildren(["b", "a", "c"]));
    await rooms.flushPersist(ORG, LAYOUT);
    expect(await rooms.getSpec(ORG, LAYOUT)).toEqual(specWithChildren(["b", "a", "c"]));

    // The persisted row is not newer than what this room already acknowledged (a write that lost the
    // lock race left older content, or the row came back from an older snapshot). The parent adopted
    // it on content inequality alone and pushed it into the live document — both tabs reverted, and the
    // next debounce wrote the newer state back: the ~5 s flip. The room must instead repair the row.
    const olderStampMs = Date.parse("2026-12-08T00:00:00.000Z");
    store.setRow(BASE_SPEC, olderStampMs);
    await rooms.flushPersist(ORG, LAYOUT);

    expect(await rooms.getSpec(ORG, LAYOUT)).toEqual(specWithChildren(["b", "a", "c"]));
    expect(store.rowSpec()).toEqual(specWithChildren(["b", "a", "c"]));
  });

  it("adopts a row an external writer (agent / HTTP save) made newer, without clobbering it", async () => {
    const store = createFakeLayoutStore(BASE_SPEC);
    const rooms = createManager(store);
    await rooms.getSpec(ORG, LAYOUT);

    store.writeRow(REORDERED_SPEC);
    await rooms.flushPersist(ORG, LAYOUT);

    expect(await rooms.getSpec(ORG, LAYOUT)).toEqual(REORDERED_SPEC);
    expect(store.updates).toHaveLength(0);
  });

  it("does not rewrite the row when the only difference is jsonb key order", async () => {
    const store = createFakeLayoutStore(BASE_SPEC);
    const rooms = createManager(store);
    await rooms.getSpec(ORG, LAYOUT);

    await rooms.applySpec(ORG, LAYOUT, REORDERED_SPEC);
    await rooms.flushPersist(ORG, LAYOUT);
    expect(store.updates).toHaveLength(1);

    // Postgres returned the same spec with its own key order: content-equal, serialization-different.
    // The parent treated that as "Postgres moved" and rewrote the whole row on the next pass.
    await rooms.flushPersist(ORG, LAYOUT);
    await rooms.flushPersist(ORG, LAYOUT);
    expect(store.updates).toHaveLength(1);
  });
});
