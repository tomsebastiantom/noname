import * as encoding from "lib0/encoding";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { CollabSocket } from "./ports";
import { createRichTextYjsRoomManager } from "./richtext-yjs-room";

const ROOM = "org-1:doc-1:body:en-US";

function socket() {
  const sent: Uint8Array[] = [];
  const closed: Array<{ code?: number; reason?: string }> = [];
  const ws: CollabSocket = {
    send: (data) => {
      sent.push(data as Uint8Array);
    },
    close: (code, reason) => {
      closed.push({ code, reason });
    },
    readyState: 1,
  };
  return { ws, sent, closed };
}

function managerWith(row: { orgId: string; status: string } | null) {
  const updateById = vi.fn(async () => undefined);
  const manager = createRichTextYjsRoomManager({
    storage: { findDocumentById: vi.fn(async () => row as never) },
    content: { updateById } as never,
  } as never);
  return { manager, updateById };
}

function syncUpdateBytes(): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "hello");
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0); // messageSync
  syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
  return encoding.toUint8Array(encoder);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("rich text room persistence", () => {
  it("closes the room loudly instead of dropping edits when the document is no longer a draft", async () => {
    vi.useFakeTimers();
    const { manager, updateById } = managerWith({ orgId: "org-1", status: "published" });
    const { ws, closed } = socket();
    manager.joinPeer(ROOM, ws);

    manager.handleMessage(ROOM, ws, syncUpdateBytes());
    await vi.advanceTimersByTimeAsync(5_000);

    expect(updateById).not.toHaveBeenCalled();
    expect(closed[0]).toMatchObject({ code: 4409 });
    expect(closed[0]?.reason).toMatch(/no longer an editable draft/);
  });

  it("persists a draft as before", async () => {
    vi.useFakeTimers();
    const { manager, updateById } = managerWith({ orgId: "org-1", status: "draft" });
    const { ws, closed } = socket();
    manager.joinPeer(ROOM, ws);

    manager.handleMessage(ROOM, ws, syncUpdateBytes());
    await vi.advanceTimersByTimeAsync(5_000);

    expect(updateById).toHaveBeenCalled();
    expect(closed).toHaveLength(0);
  });
});
