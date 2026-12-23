import type { FlagEvaluationClientContext, FlagStatus, FlagsModule } from "../types";

type FlagValue = unknown;
type FlagMap = Map<string, FlagValue>;
type Callback = (value: FlagValue) => void;
type ChangeCallback = Array<{ key: string; cb: Callback }>;
type AnyChangeCallback = Array<(key: string, value: FlagValue) => void>;

const STREAM_RECONNECT_BASE_MS = 1_000;
const STREAM_RECONNECT_MAX_MS = 30_000;
const STREAM_RECONNECT_JITTER = 0.2;

/** Exponential backoff with symmetric jitter, matching `@noname/retry`, capped for a long-lived stream. */
function streamReconnectDelayMs(attempt: number): number {
  const exponential = Math.min(STREAM_RECONNECT_MAX_MS, STREAM_RECONNECT_BASE_MS * 2 ** attempt);
  const spread = exponential * STREAM_RECONNECT_JITTER;
  return Math.min(
    STREAM_RECONNECT_MAX_MS,
    Math.round(exponential - spread + Math.random() * spread * 2),
  );
}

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
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let connectInFlight = false;
  let needsResync = false;
  let wakeupsBound = false;
  let nextEvaluationSequence = 0;
  const appliedEvaluationSequence = new Map<string, number>();

  function applyEvaluation(key: string, value: unknown, sequence: number): void {
    if ((appliedEvaluationSequence.get(key) ?? 0) > sequence) return;
    appliedEvaluationSequence.set(key, sequence);
    const old = cache.get(key);
    cache.set(key, value);
    if (old !== value) notify(key, value);
  }

  function removeEvaluation(key: string, sequence: number): void {
    if ((appliedEvaluationSequence.get(key) ?? 0) > sequence) return;
    appliedEvaluationSequence.set(key, sequence);
    if (cache.delete(key)) notify(key, undefined);
  }

  async function evaluate(
    flagKeys?: string[],
    suppliedContext?: Partial<FlagEvaluationClientContext>,
  ): Promise<boolean> {
    const sequence = ++nextEvaluationSequence;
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
        return false;
      }

      const body = (await res.json()) as {
        data?: { evaluations: Array<{ flagKey: string; value: unknown }> };
        evaluations?: Array<{ flagKey: string; value: unknown }>;
      };
      const evaluations = body.data?.evaluations ?? body.evaluations;
      if (!Array.isArray(evaluations)) {
        status = "failed";
        lastError = "flag evaluation response missing evaluations";
        return false;
      }
      status = "ready";
      lastError = null;
      const returned = new Set<string>();
      for (const ev of evaluations) {
        returned.add(ev.flagKey);
        applyEvaluation(ev.flagKey, ev.value, sequence);
      }
      if (flagKeys === undefined) {
        // A successful full evaluation is the complete active set: a missing key was archived or disabled.
        for (const key of [...cache.keys()]) {
          if (!returned.has(key)) removeEvaluation(key, sequence);
        }
      } else {
        for (const key of flagKeys) {
          if (!returned.has(key)) removeEvaluation(key, sequence);
        }
      }
      ensureStreamConnected();
      return true;
    } catch (error) {
      // Best-effort: keep the cache, but say so.
      status = "failed";
      lastError = error instanceof Error ? error.message : String(error);
      return false;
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

  function onOnline(): void {
    reconnectNow();
  }

  function onFocus(): void {
    reconnectNow();
  }

  function onVisibilityChange(): void {
    if (typeof document !== "undefined" && document.visibilityState === "visible") reconnectNow();
  }

  function bindWakeups(): void {
    if (wakeupsBound) return;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", onOnline);
      window.addEventListener("focus", onFocus);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    wakeupsBound = true;
  }

  function unbindWakeups(): void {
    if (!wakeupsBound) return;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    wakeupsBound = false;
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer === null) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function scheduleReconnect(): void {
    bindWakeups();
    if (reconnectTimer !== null) return;
    const delay = streamReconnectDelayMs(reconnectAttempt);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectSSE();
    }, delay);
  }

  function ensureStreamConnected(): void {
    if (typeof EventSource === "undefined") return;
    if (es || connectInFlight || reconnectTimer !== null) return;
    void connectSSE();
  }

  function reconnectNow(): void {
    if (typeof EventSource === "undefined") return;
    if (es || connectInFlight) return;
    clearReconnectTimer();
    void connectSSE();
  }

  async function connectSSE(): Promise<void> {
    if (typeof EventSource === "undefined" || es || connectInFlight) return;
    connectInFlight = true;

    let source: EventSource;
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

      source = new EventSource(
        `${streamBase()}/stream?stream_ticket=${encodeURIComponent(ticket)}`,
      );
    } catch {
      connectInFlight = false;
      needsResync = true;
      scheduleReconnect();
      return;
    }
    connectInFlight = false;
    es = source;

    source.onmessage = (event) => {
      if (es !== source) return;
      try {
        const msg = JSON.parse(event.data) as { type?: string; key?: string };
        if (msg.type === "connected") {
          reconnectAttempt = 0;
          unbindWakeups();
          // A reconnect may have missed changes; the initial evaluate already covers the first connect.
          if (needsResync) {
            void evaluate().then((ok) => {
              if (ok) needsResync = false;
            });
          }
          return;
        }
        if (msg.type === "heartbeat") return;
        if (msg.key) {
          void evaluate([msg.key]);
        }
      } catch {
        // Ignore malformed SSE events
      }
    };

    source.onerror = () => {
      if (es !== source) return;
      source.close();
      es = null;
      needsResync = true;
      scheduleReconnect();
    };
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

  // Initial bulk fetch — any later successful evaluation also starts the stream.
  void evaluate();

  return mod;
}
