import * as Automerge from "@automerge/automerge";
import { type DocHandle, type PeerId, Repo } from "@automerge/automerge-repo/slim";
import {
  type AutomergeSpecDoc,
  applyLocalSpecToDraft,
  automergeDocToSpec,
  specToAutomergeDoc,
} from "@noname/collab";
import { specValueEqual } from "@noname/collab/spec-equal";
import {
  type CollabAgentTaskServerMessage,
  type CollabPeerPresence,
  type CollabPresenceClientMessage,
  collabPeersForRecipient,
  serializeCollabAgentTaskServerMessage,
  serializeCollabPresenceServerMessage,
} from "@noname/documents";
import type { LayoutDocumentService } from "../../kernel/documents/ports";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { validateSpec } from "../documents";
import { awaitCollabDocHandle } from "./await-collab-doc-handle";
import type { CollabAutomergeChunkStore } from "./collab-automerge-chunk-store";
import { onCollabRelayMessage, publishCollabRelay } from "./collab-redis-relay";
import { resolveLayoutCollabDocumentId } from "./layout-collab-document-id";
import type { CollabSocket } from "./ports";
import { PostgresAutomergeStorageAdapter } from "./postgres-automerge-storage";
import { LayoutCollabNetworkAdapter } from "./repo-network-hub";
import { createRoomWriteQueue } from "./room-write-queue";
import { retryTransientWrite, type WriteRetryOptions } from "./write-retry";

const SNAPSHOT_DEBOUNCE_MS = 5_000;
const WS_OPEN = 1;

/** A row write that lost the lock race is repeated; the room's snapshot is a full, idempotent write. */
const LAYOUT_PERSIST_RETRY: WriteRetryOptions = { attempts: 3, delaysMs: [100, 300] };

/** A layout row with no spec yet (the service's own default) — validated like any other spec. */
const EMPTY_LAYOUT_SPEC: Record<string, unknown> = { root: "", elements: {} };

/**
 * Cross-replica relay kind for layout Automerge snapshots. Automerge merges are commutative and
 * idempotent, so — unlike the layout room's own peer-to-peer sync protocol (join/peer handshake
 * over `LayoutCollabNetworkAdapter`) — replicas don't need to negotiate a peer session with each
 * other at all: each replica just publishes its full local `Automerge.save()` snapshot on every
 * local change, and any other replica with local peers for that room merges it straight in.
 * Merging an already-known snapshot is a no-op (no new ops to apply), so this naturally
 * terminates instead of ping-ponging once replicas converge.
 */
const RELAY_KIND_LAYOUT_SNAPSHOT = "layout-snapshot";

function isCollabSocketOpen(ws: CollabSocket): boolean {
  return ws.readyState === WS_OPEN;
}

function pruneDeadPeers(room: Room): boolean {
  let removed = false;
  for (const [peerId, meta] of room.peerMeta) {
    if (isCollabSocketOpen(meta.ws)) continue;
    room.peerMeta.delete(peerId);
    room.network.unregisterSocket(meta.ws);
    removed = true;
  }
  return removed;
}

type PeerMeta = {
  peerId: string;
  userId: string;
  ws: CollabSocket;
  peerKind: "human" | "agent";
  displayName: string | null;
  selectedElementId: string | null;
  cursorX: number | null;
  cursorY: number | null;
};

type Room = {
  orgId: string;
  layoutDocumentId: string;
  documentId: string;
  repo: Repo;
  network: LayoutCollabNetworkAdapter;
  handle: DocHandle<Record<string, unknown>>;
  peerMeta: Map<string, PeerMeta>;
  persistTimer: ReturnType<typeof setTimeout> | null;
  /** Last spec known to match Postgres; detects external HTTP writes (e.g. agent). */
  baselineSpec: Record<string, unknown>;
  /**
   * `updated_at` (epoch ms) of the row this room last read or wrote — the write watermark (L46).
   *
   * A row may replace the room's state only when it is *strictly newer* than this. Without it the room
   * inferred "Postgres moved" from content inequality alone, so an older row (a write that lost the
   * lock race, a stale read behind a failed persist, a replica whose document is behind) was adopted
   * as truth and pushed into the live Automerge document — which both editor tabs render, and the next
   * debounce wrote back. That is the ~5 s two-tab oscillation.
   */
  baselineUpdatedAtMs: number;
  reimporting: boolean;
  /** True while merging a snapshot relayed from another replica — suppresses re-publishing it. */
  applyingRelay: boolean;
};

function cloneSpec(spec: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(spec)) as Record<string, unknown>;
}

function reimportRoomSpecFromDb(room: Room, dbSpec: Record<string, unknown>): void {
  validateSpec(dbSpec);
  const prev = automergeDocToSpec(room.handle.doc() as AutomergeSpecDoc);
  room.reimporting = true;
  try {
    room.handle.change((draft) => {
      applyLocalSpecToDraft(draft as AutomergeSpecDoc, prev, dbSpec);
    });
  } finally {
    room.reimporting = false;
  }
}

export type LayoutCollabRoomManagerDeps = {
  layout: LayoutDocumentService;
  /** Built by the composition root (`bootstrap.ts`). */
  chunkStore: CollabAutomergeChunkStore;
  /** Snapshot debounce. Defaults to `SNAPSHOT_DEBOUNCE_MS`; tests shorten it. */
  persistDebounceMs?: number;
};

/** What one persist pass did — enough for the caller (shutdown, tests) to tell work from a failure. */
export type PersistOutcome = "persisted" | "converged" | "no-change" | "skipped" | "failed";

export function createLayoutCollabRoomManager(deps: LayoutCollabRoomManagerDeps) {
  const rooms = new Map<string, Room>();
  const roomLoads = new Map<string, Promise<Room>>();
  const persistDebounceMs = deps.persistDebounceMs ?? SNAPSHOT_DEBOUNCE_MS;
  /** One write lane per room: passes run one at a time, in submission order, nothing is dropped. */
  const writes = createRoomWriteQueue();

  function roomKey(orgId: string, layoutDocumentId: string): string {
    return `${orgId}:${layoutDocumentId}`;
  }

  function schedulePersist(room: Room): void {
    if (room.persistTimer) clearTimeout(room.persistTimer);
    room.persistTimer = setTimeout(() => {
      room.persistTimer = null;
      void persistRoom(room);
    }, persistDebounceMs);
  }

  function rowSpecOf(row: { data: Record<string, unknown> }): Record<string, unknown> {
    return (row.data.spec ?? EMPTY_LAYOUT_SPEC) as Record<string, unknown>;
  }

  /**
   * Make the room equal to a persisted row and remember it as the acknowledged baseline.
   *
   * The Automerge document is only touched when the content really differs (`specValueEqual`, not
   * `JSON.stringify`: `jsonb` does not preserve key order, so a serialization comparison reports a
   * difference where there is none and would emit a revert for an identical spec).
   */
  function adoptRowSpec(room: Room, dbSpec: Record<string, unknown>, updatedAtMs: number): void {
    const current = automergeDocToSpec(room.handle.doc() as AutomergeSpecDoc);
    if (!specValueEqual(current, dbSpec)) reimportRoomSpecFromDb(room, dbSpec);
    room.baselineSpec = cloneSpec(dbSpec);
    room.baselineUpdatedAtMs = updatedAtMs;
  }

  /**
   * Write the room's spec over the row it is ahead of, resolving a mid-flight conflict honestly.
   *
   * `ifMatchUpdatedAt` turns "someone wrote between our read and our write" into a `ConflictError`
   * instead of a silent clobber. Two answers are possible, and both are decided by the watermark:
   * the winner really is newer (adopt it), or the row moved *backwards* to a snapshot at or before our
   * acknowledged write (a stale row: restore of an old snapshot, a write that lost and left older
   * content behind) — then the room is authoritative, so its token is taken and the write repeated.
   */
  async function writeCollabSpec(
    room: Room,
    collabSpec: Record<string, unknown>,
  ): Promise<PersistOutcome> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const updated = await retryTransientWrite(
          () =>
            deps.layout.update(
              room.orgId,
              room.layoutDocumentId,
              { spec: collabSpec },
              {
                ifMatchUpdatedAt: new Date(room.baselineUpdatedAtMs).toISOString(),
                recordHistory: false,
              },
            ),
          LAYOUT_PERSIST_RETRY,
        );
        room.baselineSpec = cloneSpec(collabSpec);
        room.baselineUpdatedAtMs = updated.updatedAt.getTime();
        return "persisted";
      } catch (cause) {
        if (!(cause instanceof ConflictError)) throw cause;

        const row = await deps.layout.get(room.orgId, room.layoutDocumentId);
        if (!row) return "failed";
        const dbSpec = rowSpecOf(row);
        validateSpec(dbSpec);
        const updatedAtMs = row.updatedAt.getTime();
        if (updatedAtMs > room.baselineUpdatedAtMs) {
          adoptRowSpec(room, dbSpec, updatedAtMs);
          return "converged";
        }
        // Not newer: take its token and write ours over it on the next iteration.
        room.baselineUpdatedAtMs = updatedAtMs;
      }
    }
    // Two conflicts in a row without the row ever being newer means another writer kept moving the
    // token; the room keeps its state and the next pass tries again — but it is reported, not dropped.
    noteSwallowed(
      "collab.layout-persist-conflict",
      new ConflictError("layout row kept moving under the collab persist", {
        orgId: room.orgId,
        layoutDocumentId: room.layoutDocumentId,
      }),
    );
    return "failed";
  }

  /**
   * Persist one room's snapshot, serialized behind any pass already running for that room.
   *
   * Never rejects: a rejection here reached an unhandled promise (the debounce timer's `void`), and a
   * failed write must not cost the room its state — the in-memory document stays authoritative and the
   * next change (or the shutdown flush) writes it again. The only thing that may move the room
   * backwards is a row that is genuinely newer than this room's acknowledged write.
   */
  function persistRoom(room: Room): Promise<PersistOutcome> {
    return writes.run(roomKey(room.orgId, room.layoutDocumentId), () => persistRoomOnce(room));
  }

  async function persistRoomOnce(room: Room): Promise<PersistOutcome> {
    if (room.reimporting) return "skipped";
    try {
      const collabSpec = automergeDocToSpec(room.handle.doc() as AutomergeSpecDoc);
      validateSpec(collabSpec);

      const row = await deps.layout.get(room.orgId, room.layoutDocumentId);
      if (!row) return "skipped";
      const dbSpec = rowSpecOf(row);
      validateSpec(dbSpec);
      const dbUpdatedAtMs = row.updatedAt.getTime();

      // The one rule for who owns the row: a write that landed after this room's acknowledged write
      // (agent, another HTTP writer, another replica) is newer and wins. Anything at or before that
      // watermark — including the row a *failed* pass left behind — is older than the room.
      if (dbUpdatedAtMs > room.baselineUpdatedAtMs) {
        adoptRowSpec(room, dbSpec, dbUpdatedAtMs);
        return "converged";
      }

      if (specValueEqual(collabSpec, room.baselineSpec)) return "no-change";

      return await writeCollabSpec(room, collabSpec);
    } catch (cause) {
      noteSwallowed("collab.layout-persist", cause);
      return "failed";
    }
  }

  async function getRoomSpec(
    orgId: string,
    layoutDocumentId: string,
  ): Promise<Record<string, unknown>> {
    const room = await loadRoom(orgId, layoutDocumentId);
    return automergeDocToSpec(room.handle.doc() as AutomergeSpecDoc);
  }

  async function applySpecToRoom(
    orgId: string,
    layoutDocumentId: string,
    next: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const room = await loadRoom(orgId, layoutDocumentId);
    const prev = automergeDocToSpec(room.handle.doc() as AutomergeSpecDoc);
    validateSpec(next);
    room.handle.change((draft) => {
      applyLocalSpecToDraft(draft as AutomergeSpecDoc, prev, next);
    });
    return next;
  }

  async function flushPersist(orgId: string, layoutDocumentId: string): Promise<void> {
    const room = rooms.get(roomKey(orgId, layoutDocumentId));
    if (!room) {
      await persistRoom(await loadRoom(orgId, layoutDocumentId));
      return;
    }
    if (room.persistTimer) {
      clearTimeout(room.persistTimer);
      room.persistTimer = null;
    }
    await persistRoom(room);
  }

  /**
   * Persist every open room now. Called on shutdown.
   *
   * Rooms persist on a 5s debounce (`SNAPSHOT_DEBOUNCE_MS`), so without this a deploy silently drops up
   * to five seconds of live edits — the edits exist only in this process's Automerge document and the
   * debounced timer never fires. `flushPersist` already flushes one room on demand for the agent's
   * apply/revert paths; this is the same operation applied to everything still open.
   *
   * The room write lane makes this a plain await: a pass requested here queues behind one still in
   * flight for that room and then snapshots the document as it is at run time, so the final state is
   * written once (the old bounded polling on a `persisting` boolean is gone with that boolean).
   */
  async function flushAllRooms(): Promise<void> {
    const open = [...rooms.values()];
    for (const room of open) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
    }

    let persisted = 0;
    let failed = 0;
    for (const room of open) {
      const outcome = await persistRoom(room);
      if (outcome === "persisted" || outcome === "converged") persisted += 1;
      if (outcome === "failed") failed += 1;
    }

    if (persisted > 0 || failed > 0) {
      console.info(`[collab] shutdown flushed ${persisted} layout room(s), ${failed} failed`);
    }
  }

  async function syncFromDatabase(orgId: string, layoutDocumentId: string): Promise<void> {
    const room = rooms.get(roomKey(orgId, layoutDocumentId));
    if (!room) return;

    const row = await deps.layout.get(orgId, layoutDocumentId);
    if (!row) return;

    // An explicit external change (the agent's revert path) — adopt it and move the watermark to the
    // row it came from, whatever this room believed before.
    const dbSpec = rowSpecOf(row);
    validateSpec(dbSpec);
    adoptRowSpec(room, dbSpec, row.updatedAt.getTime());
  }

  async function loadRoom(orgId: string, layoutDocumentId: string): Promise<Room> {
    const key = roomKey(orgId, layoutDocumentId);
    const existing = rooms.get(key);
    if (existing) return existing;
    const inflight = roomLoads.get(key);
    if (inflight) return inflight;
    const promise = createRoom(orgId, layoutDocumentId, key).finally(() => {
      roomLoads.delete(key);
    });
    roomLoads.set(key, promise);
    return promise;
  }

  async function createRoom(orgId: string, layoutDocumentId: string, key: string): Promise<Room> {
    const row = await deps.layout.get(orgId, layoutDocumentId);
    if (!row) {
      throw new NotFoundError("Layout", layoutDocumentId);
    }
    const spec = (row.data.spec ?? { root: "", elements: {} }) as Record<string, unknown>;
    validateSpec(spec);

    const network = new LayoutCollabNetworkAdapter();
    const serverPeerId = `layout-server:${key}` as PeerId;
    const chunkStore = deps.chunkStore;
    const repo = new Repo({
      network: [network],
      peerId: serverPeerId,
      storage: new PostgresAutomergeStorageAdapter(chunkStore, orgId, layoutDocumentId),
    });

    const documentId = resolveLayoutCollabDocumentId(layoutDocumentId);
    let handle = await awaitCollabDocHandle<Record<string, unknown>>(repo, documentId);
    if (!handle.isReady()) {
      const binary = Automerge.save(specToAutomergeDoc(spec));
      handle = repo.import<Record<string, unknown>>(binary, { docId: documentId });
    } else {
      // Rehydrated Automerge chunks may predate the latest Postgres write
      // (seed, agent, or another replica). Converge the room onto Postgres
      // BEFORE baselining — otherwise the first persist would overwrite fresh
      // DB state with stale room state and no ops trace.
      const current = automergeDocToSpec(handle.doc() as AutomergeSpecDoc);
      if (!specValueEqual(current, spec)) {
        handle.change((draft) => {
          applyLocalSpecToDraft(draft as AutomergeSpecDoc, current, spec);
        });
      }
    }

    const room: Room = {
      orgId,
      layoutDocumentId,
      documentId,
      repo,
      network,
      handle,
      peerMeta: new Map(),
      persistTimer: null,
      baselineSpec: cloneSpec(spec),
      baselineUpdatedAtMs: row.updatedAt.getTime(),
      reimporting: false,
      applyingRelay: false,
    };

    handle.on("change", () => {
      if (room.reimporting) return;
      schedulePersist(room);
      if (!room.applyingRelay) {
        publishCollabRelay(RELAY_KIND_LAYOUT_SNAPSHOT, key, Automerge.save(room.handle.doc()));
      }
    });

    rooms.set(key, room);
    return room;
  }

  // Registered once per process — merges layout snapshots relayed from other replicas into this
  // replica's local room, if one exists (no local room means no local peers to relay to; that
  // replica's own room already has the change and will persist it on its own debounce timer).
  onCollabRelayMessage(RELAY_KIND_LAYOUT_SNAPSHOT, ({ roomName, data }) => {
    const room = rooms.get(roomName);
    if (!room || room.reimporting) return;
    room.applyingRelay = true;
    try {
      room.handle.update((doc) => Automerge.merge(doc, Automerge.load(data)) as typeof doc);
    } catch (cause) {
      noteSwallowed("collab.layout-relay-merge", cause);
    } finally {
      room.applyingRelay = false;
    }
  });

  function pruneInvalidHumanPeers(room: Room): boolean {
    let removed = false;
    for (const [peerId, meta] of room.peerMeta) {
      if (meta.peerKind !== "human" || meta.displayName?.trim()) continue;
      room.peerMeta.delete(peerId);
      room.network.unregisterSocket(meta.ws);
      try {
        meta.ws.close(4000, "invalid peer");
      } catch (cause) {
        // Socket may already be closed.
        noteSwallowed("collab.layout-socket-close", cause);
      }
      removed = true;
    }
    return removed;
  }

  function presenceSnapshot(room: Room): CollabPeerPresence[] {
    pruneDeadPeers(room);
    pruneInvalidHumanPeers(room);
    return [...room.peerMeta.values()].map((meta) => ({
      peerId: meta.peerId,
      userId: meta.userId,
      peerKind: meta.peerKind,
      displayName: meta.displayName,
      selectedElementId: meta.selectedElementId,
      cursorX: meta.cursorX,
      cursorY: meta.cursorY,
    }));
  }

  function sendPresenceSync(room: Room, peerId: string, ws: CollabSocket): void {
    const recipient = room.peerMeta.get(peerId);
    if (!recipient) return;
    try {
      ws.send(
        serializeCollabPresenceServerMessage({
          type: "presence-sync",
          selfPeerId: peerId,
          peers: collabPeersForRecipient(presenceSnapshot(room), recipient),
        }),
      );
    } catch (cause) {
      noteSwallowed("collab.layout-room", cause);
      room.peerMeta.delete(peerId);
    }
  }

  function broadcastAgentTask(
    orgId: string,
    layoutDocumentId: string,
    message: CollabAgentTaskServerMessage,
  ): void {
    const room = rooms.get(roomKey(orgId, layoutDocumentId));
    if (!room) return;
    const raw = serializeCollabAgentTaskServerMessage(message);
    for (const meta of room.peerMeta.values()) {
      if (!isCollabSocketOpen(meta.ws)) continue;
      try {
        meta.ws.send(raw);
      } catch (cause) {
        // Peer may have disconnected mid-broadcast.
        noteSwallowed("collab.layout-broadcast", cause);
      }
    }
  }

  function broadcastPresenceSync(room: Room): void {
    if (pruneDeadPeers(room)) {
      if (room.peerMeta.size === 0) return;
    }
    pruneInvalidHumanPeers(room);
    for (const [peerId, meta] of room.peerMeta) {
      if (!isCollabSocketOpen(meta.ws)) continue;
      sendPresenceSync(room, peerId, meta.ws);
    }
  }

  /** Drop closed human/agent sockets for the same user — live tabs stay connected. */
  function evictDeadPeersForUser(
    room: Room,
    userId: string,
    keepPeerId: string,
    peerKind: "human" | "agent",
  ): void {
    for (const [existingPeerId, meta] of room.peerMeta) {
      if (existingPeerId === keepPeerId || meta.userId !== userId || meta.peerKind !== peerKind) {
        continue;
      }
      if (isCollabSocketOpen(meta.ws)) continue;
      room.peerMeta.delete(existingPeerId);
      room.network.unregisterSocket(meta.ws);
    }
  }

  function evictStalePeersForUser(
    room: Room,
    userId: string,
    keepPeerId: string,
    peerKind: "human" | "agent",
  ): boolean {
    let removed = false;
    for (const [existingPeerId, meta] of room.peerMeta) {
      if (existingPeerId === keepPeerId || meta.userId !== userId || meta.peerKind !== peerKind) {
        continue;
      }
      room.peerMeta.delete(existingPeerId);
      room.network.unregisterSocket(meta.ws);
      try {
        meta.ws.close(4000, "replaced");
      } catch (cause) {
        // Socket may already be closed.
        noteSwallowed("collab.layout-socket-close", cause);
      }
      removed = true;
    }
    return removed;
  }

  async function joinPeer(input: {
    orgId: string;
    layoutDocumentId: string;
    userId: string;
    peerId: string;
    ws: CollabSocket;
    peerKind?: "human" | "agent";
    displayName?: string | null;
  }): Promise<void> {
    const room = await loadRoom(input.orgId, input.layoutDocumentId);
    const peerKind = input.peerKind ?? "human";
    const displayName = input.displayName?.trim() || null;
    if (!displayName) {
      throw new ValidationError("displayName", "collab peer requires displayName");
    }
    if (peerKind === "agent") {
      evictStalePeersForUser(room, input.userId, input.peerId, peerKind);
    } else {
      evictDeadPeersForUser(room, input.userId, input.peerId, peerKind);
    }
    room.peerMeta.set(input.peerId, {
      peerId: input.peerId,
      userId: input.userId,
      ws: input.ws,
      peerKind,
      displayName,
      selectedElementId: null,
      cursorX: null,
      cursorY: null,
    });
    sendPresenceSync(room, input.peerId, input.ws);
    broadcastPresenceSync(room);
  }

  function leavePeer(
    orgId: string,
    layoutDocumentId: string,
    peerId: string,
    ws: CollabSocket,
  ): void {
    const room = rooms.get(roomKey(orgId, layoutDocumentId));
    if (!room) return;

    room.network.unregisterSocket(ws);
    room.peerMeta.delete(peerId);

    if (room.peerMeta.size === 0) {
      rooms.delete(roomKey(orgId, layoutDocumentId));
      // The last peer left: the room's final snapshot and the repo's flush both write this document —
      // one to the row, one to the chunk keys — so run them in that order instead of firing both at
      // the pool and racing (the loser was the `55P03` in the walk). Both are fire-and-forget by
      // design (this runs inside a socket close), but neither can reject: the persist swallows its
      // failure, and the repo's flush cannot reject because the storage adapter swallows cache writes.
      void persistRoom(room).finally(() => {
        void room.repo
          .shutdown()
          .catch((cause) => noteSwallowed("collab.layout-repo-shutdown", cause));
      });
      return;
    }
    broadcastPresenceSync(room);
  }

  function handlePresenceMessage(
    orgId: string,
    layoutDocumentId: string,
    peerId: string,
    message: CollabPresenceClientMessage,
  ): void {
    const room = rooms.get(roomKey(orgId, layoutDocumentId));
    if (!room) return;
    const meta = room.peerMeta.get(peerId);
    if (!meta) return;

    if (message.displayName !== undefined) {
      const trimmed = typeof message.displayName === "string" ? message.displayName.trim() : "";
      if (trimmed) {
        meta.displayName = trimmed;
      }
    }
    if (message.peerKind !== undefined && message.peerKind !== meta.peerKind) {
      const nextKind = message.peerKind;
      const name = meta.displayName?.trim();
      if (name || nextKind !== "human") {
        meta.peerKind = nextKind;
      }
    }
    if (message.selectedElementId !== undefined) {
      meta.selectedElementId = message.selectedElementId;
    }
    if (message.cursorX !== undefined) {
      meta.cursorX = message.cursorX;
    }
    if (message.cursorY !== undefined) {
      meta.cursorY = message.cursorY;
    }
    if (meta.peerKind === "agent") {
      evictStalePeersForUser(room, meta.userId, peerId, "agent");
    } else if (meta.peerKind === "human") {
      evictDeadPeersForUser(room, meta.userId, peerId, "human");
    }
    pruneInvalidHumanPeers(room);
    broadcastPresenceSync(room);
  }

  function handleRepoMessage(
    orgId: string,
    layoutDocumentId: string,
    _peerId: string,
    data: Uint8Array,
    ws: CollabSocket,
  ): void {
    void loadRoom(orgId, layoutDocumentId)
      .then((room) => {
        room.network.receiveMessage(data, ws);
      })
      .catch((cause) => {
        noteSwallowed("collab.layout-repo-message", cause);
        ws.close(4500, "room unavailable");
      });
  }

  return {
    joinPeer,
    leavePeer,
    handleRepoMessage,
    handlePresenceMessage,
    getSpec: getRoomSpec,
    applySpec: applySpecToRoom,
    flushPersist,
    flushAllRooms,
    syncFromDatabase,
    broadcastAgentTask,
  };
}

export type LayoutCollabRoomManager = ReturnType<typeof createLayoutCollabRoomManager>;
