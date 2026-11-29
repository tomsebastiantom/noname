import { Hono } from "hono";
import type { Database } from "../../drizzle";
import type { AuthorizationPort } from "../auth/authorization-port";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../documents/ports";
import type { CollabAutomergeChunkStore } from "./collab-automerge-chunk-store";
import { createLayoutCollabRoomManager } from "./layout-room";
import { createRichTextYjsRoomManager } from "./richtext-yjs-room";
import { registerCollabRoutes } from "./routes";

export type CollabDomainDeps = {
  storage: DocumentStorage;
  layout: LayoutDocumentService;
  content: ContentDocumentService;
  authorization: AuthorizationPort;
  db: Database;
  /** Built by the composition root (`bootstrap.ts`). */
  chunkStore: CollabAutomergeChunkStore;
};

/** In-process Yjs rooms. Multi-API scaling needs Redis/Hocuspocus-style sync (deferred). */
export function createCollabDomain(deps: CollabDomainDeps) {
  const rooms = createLayoutCollabRoomManager({
    layout: deps.layout,
    db: deps.db,
    chunkStore: deps.chunkStore,
  });
  const richtextRooms = createRichTextYjsRoomManager({
    content: deps.content,
    storage: deps.storage,
  });
  const routes = new Hono();
  registerCollabRoutes(routes, { ...deps, rooms, richtextRooms });
  return { routes, rooms, richtextRooms };
}

// Public surface of the collab domain (B3 step 1): agent sessions import these
// from the domain barrel instead of reaching into collab internals.
export {
  type AutomergeSpecDoc,
  applyLocalSpecToDraft,
  automergeDocToSpec,
} from "./automerge-spec";
export { awaitCollabDocHandle } from "./await-collab-doc-handle";
export { mintCollabTicket } from "./collab-ticket";
export { scheduleCollabTicketRefresh } from "./collab-ticket-refresh";
export { resolveLayoutCollabDocumentId } from "./layout-collab-document-id";
export { LayoutCollabWsClient, layoutCollabWsUrl } from "./layout-collab-ws-client";
export type { LayoutCollabRoomManager } from "./layout-room";
export { mintRichTextCollabTicket } from "./richtext-collab-ticket";
export { RichTextCollabWsClient, richTextCollabWsUrl } from "./richtext-collab-ws-client";
export { RichTextYjsEditor } from "./richtext-yjs-editor";
