import { serializeRichTextFieldValue } from "@noname/documents";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { ContentDocumentService, DocumentStorage } from "../../kernel/documents/ports";
import { noteSwallowed } from "../../platform/swallowed";
import { onCollabRelayMessage, publishCollabRelay } from "./collab-redis-relay";
import type { CollabSocket } from "./ports";
import { parseRichTextCollabRoomName } from "./richtext-collab-ticket";
import { RichTextYjsEditor } from "./richtext-yjs-editor";
import { sendAutomergeBytes } from "./ws-bytes";

const messageSync = 0;
const messageAwareness = 1;
const SNAPSHOT_DEBOUNCE_MS = 5_000;

/** Room kinds registered with the cross-replica relay (see `collab-redis-relay.ts`). */
const RELAY_KIND_DOC = "richtext-doc";
const RELAY_KIND_AWARENESS = "richtext-awareness";

/**
 * Marks a Yjs transaction as originating from another replica (relayed via Redis) rather than a
 * local peer or this process's own snapshot editor — used to avoid re-publishing a message this
 * replica only just received, which would otherwise ping-pong forever between replicas.
 */
const RELAY_ORIGIN = Symbol("collab-relay-origin");

type RoomMeta = {
  orgId: string;
  contentDocumentId: string;
  fieldKey: string;
  locale: string;
};

type YjsRoom = {
  name: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<object, CollabSocket>;
  meta: RoomMeta;
  persistTimer: ReturnType<typeof setTimeout> | null;
  persisting: boolean;
  snapshotEditor: RichTextYjsEditor | null;
  /** Set when the room was closed because its document is no longer editable. */
  invalid: boolean;
};

export type RichTextYjsRoomManagerDeps = {
  content: Pick<ContentDocumentService, "updateById">;
  storage: Pick<DocumentStorage, "findDocumentById">;
};

function readBinaryMessage(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
  return null;
}

function sendBinary(ws: CollabSocket, message: Uint8Array): void {
  sendAutomergeBytes((data) => ws.send(data), message);
}

function broadcastRoom(room: YjsRoom, message: Uint8Array, exclude?: object): void {
  for (const [connKey, ws] of room.conns.entries()) {
    if (exclude && connKey === exclude) continue;
    sendBinary(ws, message);
  }
}

function onAwarenessUpdate(
  room: YjsRoom,
  roomName: string,
  { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
  origin: unknown,
): void {
  const changedClients = added.concat(updated, removed);
  if (changedClients.length === 0) return;

  const rawUpdate = awarenessProtocol.encodeAwarenessUpdate(room.awareness, changedClients);
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageAwareness);
  encoding.writeVarUint8Array(encoder, rawUpdate);
  const message = encoding.toUint8Array(encoder);
  broadcastRoom(room, message, origin as object | undefined);
  if (origin !== RELAY_ORIGIN) {
    publishCollabRelay(RELAY_KIND_AWARENESS, roomName, rawUpdate);
  }
}

function handleSyncMessage(room: YjsRoom, ws: CollabSocket, decoder: decoding.Decoder): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
  if (encoding.length(encoder) > 1) {
    sendBinary(ws, encoding.toUint8Array(encoder));
  }
}

function sendSyncStep1(room: YjsRoom, ws: CollabSocket): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, room.doc);
  sendBinary(ws, encoding.toUint8Array(encoder));
}

function sendAwarenessState(room: YjsRoom, ws: CollabSocket): void {
  if (room.awareness.getLocalState() === null) return;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageAwareness);
  encoding.writeVarUint8Array(
    encoder,
    awarenessProtocol.encodeAwarenessUpdate(
      room.awareness,
      Array.from(room.awareness.getStates().keys()),
    ),
  );
  sendBinary(ws, encoding.toUint8Array(encoder));
}

function destroyRoom(room: YjsRoom): void {
  if (room.persistTimer) {
    clearTimeout(room.persistTimer);
    room.persistTimer = null;
  }
  room.snapshotEditor?.destroy();
  room.snapshotEditor = null;
  room.doc.destroy();
}

export function createRichTextYjsRoomManager(deps: RichTextYjsRoomManagerDeps) {
  const rooms = new Map<string, YjsRoom>();

  function schedulePersist(room: YjsRoom): void {
    if (room.persistTimer) clearTimeout(room.persistTimer);
    room.persistTimer = setTimeout(() => {
      room.persistTimer = null;
      void persistRoom(room);
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  /**
   * The document is gone, belonged to another org, or is no longer a draft: every edit in this room is
   * unsaveable. Returning silently left each peer believing its typing was persisted, so the room is
   * closed with a policy code and removed instead.
   */
  function closeInvalidRoom(room: YjsRoom, reason: string): void {
    if (room.invalid) return;
    room.invalid = true;
    console.warn(`[collab] closing rich text room ${room.name}: ${reason}`);
    for (const ws of room.conns.values()) {
      try {
        ws.close(4409, reason);
      } catch (cause) {
        // A socket that is already gone needs no close.
        noteSwallowed("collab.richtext-socket-close", cause);
      }
    }
    room.conns.clear();
    rooms.delete(room.name);
    destroyRoom(room);
  }

  async function persistRoom(room: YjsRoom): Promise<void> {
    if (room.persisting || room.invalid) return;
    room.persisting = true;
    try {
      const row = await deps.storage.findDocumentById(room.meta.orgId, room.meta.contentDocumentId);
      if (!row || row.orgId !== room.meta.orgId || row.status !== "draft") {
        closeInvalidRoom(room, "document is no longer an editable draft");
        return;
      }

      if (!room.snapshotEditor) {
        room.snapshotEditor = new RichTextYjsEditor();
        room.snapshotEditor.bind(room.doc);
      }

      const richTextDoc = room.snapshotEditor.currentDocument();
      const serialized = serializeRichTextFieldValue(richTextDoc);
      await deps.content.updateById(
        row.orgId,
        row.type,
        row.id,
        {
          [room.meta.fieldKey]: serialized,
        },
        { locale: room.meta.locale },
      );
    } catch (err) {
      console.error("[collab] rich text snapshot persist failed", err);
    } finally {
      room.persisting = false;
    }
  }

  function onDocumentUpdate(
    room: YjsRoom,
    roomName: string,
    update: Uint8Array,
    origin: unknown,
  ): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);
    broadcastRoom(room, message, origin as object | undefined);
    schedulePersist(room);
    if (origin !== RELAY_ORIGIN) {
      publishCollabRelay(RELAY_KIND_DOC, roomName, update);
    }
  }

  function getOrCreateRoom(roomName: string): YjsRoom | null {
    const existing = rooms.get(roomName);
    if (existing) return existing;

    const parsed = parseRichTextCollabRoomName(roomName);
    if (!parsed) return null;

    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    const room: YjsRoom = {
      name: roomName,
      doc,
      awareness,
      conns: new Map(),
      meta: parsed,
      persistTimer: null,
      persisting: false,
      snapshotEditor: null,
      invalid: false,
    };

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      onDocumentUpdate(room, roomName, update, origin);
    });
    awareness.on(
      "update",
      (payload: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        onAwarenessUpdate(room, roomName, payload, origin);
      },
    );

    rooms.set(roomName, room);
    return room;
  }

  // Registered once per process — applies messages from other replicas' rooms of the same
  // name to this replica's local room (if one exists; if not, there are no local peers to
  // relay to, so the message is simply dropped — that replica's own room will persist it).
  onCollabRelayMessage(RELAY_KIND_DOC, ({ roomName, data }) => {
    const room = rooms.get(roomName);
    if (!room) return;
    Y.applyUpdate(room.doc, data, RELAY_ORIGIN);
  });
  onCollabRelayMessage(RELAY_KIND_AWARENESS, ({ roomName, data }) => {
    const room = rooms.get(roomName);
    if (!room) return;
    awarenessProtocol.applyAwarenessUpdate(room.awareness, data, RELAY_ORIGIN);
  });

  return {
    joinPeer(roomName: string, ws: CollabSocket): void {
      const room = getOrCreateRoom(roomName);
      if (!room) return;
      room.conns.set(ws, ws);
      sendSyncStep1(room, ws);
      sendAwarenessState(room, ws);
    },

    leavePeer(roomName: string, ws: CollabSocket): void {
      const room = rooms.get(roomName);
      if (!room) return;
      room.conns.delete(ws);
      awarenessProtocol.removeAwarenessStates(
        room.awareness,
        Array.from(room.awareness.getStates().keys()),
        ws,
      );
      if (room.conns.size === 0) {
        void persistRoom(room).finally(() => {
          if (!rooms.has(roomName)) return; // already closed as invalid
          destroyRoom(room);
          rooms.delete(roomName);
        });
      }
    },

    handleMessage(roomName: string, ws: CollabSocket, data: unknown): void {
      const bytes = readBinaryMessage(data);
      if (!bytes) return;
      const room = rooms.get(roomName);
      if (!room) return;
      if (!room.conns.has(ws)) return;

      const decoder = decoding.createDecoder(bytes);
      const messageType = decoding.readVarUint(decoder);
      switch (messageType) {
        case messageSync:
          handleSyncMessage(room, ws, decoder);
          break;
        case messageAwareness:
          awarenessProtocol.applyAwarenessUpdate(
            room.awareness,
            decoding.readVarUint8Array(decoder),
            ws,
          );
          break;
        default:
          break;
      }
    },

    /**
     * Persist every open rich-text room now. Called on shutdown.
     *
     * Same reasoning as the layout rooms: edits persist on a 5s debounce (`SNAPSHOT_DEBOUNCE_MS`), so
     * without a flush a deploy drops up to five seconds of live typing that only exists in this process's
     * Yjs document. `persistRoom` no-ops while another pass is running and exposes a boolean rather than a
     * promise, hence the bounded wait before the final write.
     */
    async flushAllRooms(): Promise<void> {
      const open = [...rooms.entries()];
      for (const [, room] of open) {
        if (room.persistTimer) {
          clearTimeout(room.persistTimer);
          room.persistTimer = null;
        }
      }

      let persisted = 0;
      let failed = 0;
      for (const [roomName, room] of open) {
        for (let attempt = 0; attempt < 20 && room.persisting; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        try {
          await persistRoom(room);
          persisted += 1;
        } catch (error) {
          failed += 1;
          console.error(`[collab] shutdown flush failed for room ${roomName}`, error);
        }
      }

      if (persisted > 0 || failed > 0) {
        console.info(`[collab] shutdown flushed ${persisted} rich-text room(s), ${failed} failed`);
      }
    },
  };
}

export type RichTextYjsRoomManager = ReturnType<typeof createRichTextYjsRoomManager>;
