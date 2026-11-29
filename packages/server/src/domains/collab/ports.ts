/**
 * Transport-neutral websocket surface used by the room managers.
 *
 * The rooms used to take Hono's `WSContext` directly, which kept `hono/ws` inside the domain core
 * and blocked the HTTP move (B3 step 3). `WSContext` satisfies this type structurally, so the route
 * layer passes it straight through and only `http/` imports Hono.
 */
export type CollabSocket = {
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Standard WebSocket state: the rooms check it without knowing the server framework. */
  readonly readyState: number;
};
