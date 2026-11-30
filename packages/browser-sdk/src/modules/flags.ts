import type { FlagEvaluationClientContext, FlagStatus, FlagsModule } from "../types";

type FlagValue = unknown;
type FlagMap = Map<string, FlagValue>;
type Callback = (value: FlagValue) => void;
type ChangeCallback = Array<{ key: string; cb: Callback }>;
type AnyChangeCallback = Array<(key: string, value: FlagValue) => void>;

export function createFlagsModule(
  endpoint: string,
  getContext: () => {
    subject: { kind: "session"; key: string };
    schemaId: string | null;
    variantId: string | null;
    contextProperties: Record<string, string | number | boolean>;
  },
  getHeaders: () => Record<string, string> = () => ({}),
): FlagsModule {
  const cache: FlagMap = new Map();
  const listeners: ChangeCallback = [];
  const anyListeners: AnyChangeCallback = [];
  let es: EventSource | null = null;
  let status: FlagStatus = "loading";
  let lastError: string | null = null;
  let contextOverride: Partial<FlagEvaluationClientContext> = {};

  async function evaluate(
    flagKeys?: string[],
    suppliedContext?: Partial<FlagEvaluationClientContext>,
  ): Promise<void> {
    const ctx = { ...getContext(), ...contextOverride, ...suppliedContext };
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getHeaders() },
        body: JSON.stringify({
          context: {
            subject: ctx.subject,
            schemaId: ctx.schemaId,
            variantId: ctx.variantId,
            contextProperties: ctx.contextProperties,
          },
          flagKeys,
        }),
      });

      if (!res.ok) {
        // Keep the cached values, but record that this is not a confirmed answer.
        status = "failed";
        lastError = `flag evaluation failed (HTTP ${res.status})`;
        return;
      }

      const body = (await res.json()) as {
        data?: { evaluations: Array<{ flagKey: string; value: unknown }> };
        evaluations?: Array<{ flagKey: string; value: unknown }>;
      };
      const evaluations = body.data?.evaluations ?? body.evaluations ?? [];
      status = "ready";
      lastError = null;
      for (const ev of evaluations) {
        const old = cache.get(ev.flagKey);
        cache.set(ev.flagKey, ev.value);
        if (old !== ev.value) {
          notify(ev.flagKey, ev.value);
        }
      }
    } catch (error) {
      // Best-effort: keep the cache, but say so.
      status = "failed";
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  function notify(key: string, value: FlagValue): void {
    for (const listener of listeners) {
      if (listener.key === key) {
        try {
          listener.cb(value);
        } catch {
          // Don't break other listeners
        }
      }
    }
    for (const cb of anyListeners) {
      try {
        cb(key, value);
      } catch {
        // Don't break other listeners
      }
    }
  }

  /** `/api/flags/evaluate` → `/api/flags` — SSE endpoints live next to evaluate. */
  function streamBase(): string {
    return endpoint.replace(/\/[^/]*$/, "");
  }

  async function connectSSE(): Promise<void> {
    if (typeof EventSource === "undefined") return;

    try {
      // EventSource cannot send headers — mint a short-lived signed ticket first.
      const res = await fetch(`${streamBase()}/stream/ticket`, {
        method: "POST",
        headers: getHeaders(),
      });
      if (!res.ok) {
        throw new Error(`stream ticket unavailable (${res.status})`);
      }
      const body = (await res.json()) as { data?: { ticket?: string }; ticket?: string };
      const ticket = body.data?.ticket ?? body.ticket;
      if (!ticket) {
        throw new Error("stream ticket missing");
      }

      es = new EventSource(`${streamBase()}/stream?stream_ticket=${encodeURIComponent(ticket)}`);

      es.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as { type?: string; key?: string };
          if (msg.type === "connected" || msg.type === "heartbeat") return;
          if (msg.key) {
            evaluate([msg.key]);
          }
        } catch {
          // Ignore malformed SSE events
        }
      };

      es.onerror = () => {
        es?.close();
        es = null;
        setTimeout(connectSSE, 5000);
      };
    } catch {
      // Ticket minting failed — retry on the same backoff as SSE errors.
      setTimeout(connectSSE, 5000);
    }
  }

  const mod: FlagsModule = {
    get(key) {
      return cache.get(key);
    },

    getAll() {
      return Object.fromEntries(cache);
    },

    seed(values) {
      for (const [key, value] of Object.entries(values)) {
        cache.set(key, value);
      }
    },

    onUpdate(key, cb) {
      listeners.push({ key, cb });
      return () => {
        const idx = listeners.findIndex((l) => l.key === key && l.cb === cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },

    onAnyUpdate(cb) {
      anyListeners.push(cb);
      return () => {
        const idx = anyListeners.indexOf(cb);
        if (idx >= 0) anyListeners.splice(idx, 1);
      };
    },

    async evaluate(context) {
      if (context) contextOverride = { ...contextOverride, ...context };
      await evaluate(undefined, context);
    },

    isReady() {
      // "Failed" is a terminal answer (use defaults deliberately); only "loading" is not ready.
      return status !== "loading";
    },

    getStatus() {
      return status;
    },

    getLastError() {
      return lastError;
    },
  };

  // Initial bulk fetch — blocking
  void evaluate().then(() => {
    // Only stream once flags are actually ready; a failure should not look like a live subscription.
    if (status === "ready") void connectSSE();
  });

  return mod;
}
