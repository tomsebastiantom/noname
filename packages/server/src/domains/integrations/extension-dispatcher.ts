import { randomUUID } from "node:crypto";
import { PATIENT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { Worker } from "bullmq";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { getBullmqQueue } from "../../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import { createTracedWorker } from "../../kernel/runtime/bullmq-workers";
import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { signOutboundWebhook } from "../../platform/webhook-signing";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import { PROVIDER_EVENT_RECEIVED, type ProviderForwardedEvent } from "./provider-events";

export interface ExtensionBackend {
  extension: string;
  url: string;
  /**
   * Subscribed provider events as `integrationId/eventType` strings
   * (e.g. `stripe/checkout.session.completed`). Pure string matching —
   * the platform never interprets provider payloads.
   */
  events: string[];
}

export interface ExtensionDeliveryJob {
  orgId: string;
  extension: string;
  url: string;
  event: string;
  payload: Record<string, unknown>;
}

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { warnedDevSecret: boolean } = { warnedDevSecret: false };

/** Dispatch signing secret — MUST be set in production. */
export function extensionDispatchSecret(): string {
  const secret = process.env.EXTENSION_DISPATCH_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new ServiceUnavailableError("EXTENSION_DISPATCH_SECRET is required in production");
  }
  if (!moduleState.warnedDevSecret) {
    moduleState.warnedDevSecret = true;
    console.warn("[extension-dispatcher] EXTENSION_DISPATCH_SECRET unset — using dev fallback");
  }
  return "dev_dispatch_secret";
}

/**
 * Platform-hosted extension backends, declared as configuration.
 *
 * `EXTENSION_BACKENDS` is a JSON array of `{ extension, url, events }`; one URL per extension for all stores, never
 * per-tenant. It replaced a hard-coded commerce registration (one env var mapping to one extension and one event), which
 * made the core dispatcher the place a vertical's name, URL and event were written down (VER-03).
 *
 * A malformed value throws: a dispatcher that silently drops a backend stops delivering with nothing to see.
 */
export function resolveExtensionBackends(
  raw = process.env.EXTENSION_BACKENDS?.trim(),
): ExtensionBackend[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new ValidationError("EXTENSION_BACKENDS", `not valid JSON: ${(cause as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new ValidationError(
      "EXTENSION_BACKENDS",
      "must be a JSON array of { extension, url, events }",
    );
  }
  return parsed.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new ValidationError(`EXTENSION_BACKENDS[${index}]`, "must be an object");
    }
    const { extension, url, events } = entry as Record<string, unknown>;
    if (typeof extension !== "string" || !extension.trim()) {
      throw new ValidationError(
        `EXTENSION_BACKENDS[${index}].extension`,
        "must be a non-empty string",
      );
    }
    if (typeof url !== "string" || !/^https?:\/\//.test(url)) {
      throw new ValidationError(`EXTENSION_BACKENDS[${index}].url`, "must be an http(s) URL");
    }
    if (!Array.isArray(events) || events.some((event) => typeof event !== "string")) {
      throw new ValidationError(
        `EXTENSION_BACKENDS[${index}].events`,
        "must be a list of event names",
      );
    }
    return { extension: extension.trim(), url, events: events as string[] };
  });
}

export function getExtensionDeliveryQueue() {
  return getBullmqQueue<ExtensionDeliveryJob>(BULLMQ_QUEUES.EXTENSION_DELIVERY, {
    defaultJobOptions: {
      ...toBullmqRetry(PATIENT_RETRY_POLICY),
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  });
}

/**
 * Forwards attributed provider events to installed extension backends.
 * Matching is pure `integrationId/eventType` string comparison; payloads
 * pass through untouched — mapping is each backend's job.
 * Install check + signing secret injected — no storage of its own.
 */
export function registerExtensionDispatcher(deps: {
  subscribe: EventSubscriber;
  isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>;
  backends?: ExtensionBackend[];
  enqueue?: (job: ExtensionDeliveryJob) => Promise<void>;
}): void {
  const backends = deps.backends ?? resolveExtensionBackends();
  if (backends.length === 0) return;
  const enqueue =
    deps.enqueue ??
    ((job: ExtensionDeliveryJob) => {
      void getExtensionDeliveryQueue().add("deliver", { ...job, ...injectTraceCarrier() });
    });

  deps.subscribe(PROVIDER_EVENT_RECEIVED, async (rawPayload) => {
    const event = rawPayload as Partial<ProviderForwardedEvent>;
    if (
      !event ||
      typeof event.orgId !== "string" ||
      typeof event.integrationId !== "string" ||
      typeof event.eventType !== "string" ||
      typeof event.payload !== "object" ||
      !event.payload
    ) {
      return;
    }
    const key = `${event.integrationId}/${event.eventType}`;
    for (const backend of backends) {
      if (!backend.events.includes(key)) continue;
      if (!(await deps.isExtensionInstalled(event.orgId, backend.extension))) continue;
      await enqueue({
        orgId: event.orgId,
        extension: backend.extension,
        url: backend.url,
        event: key,
        payload: { ...event.payload },
      });
    }
  });
}

/** Worker: signed POST per delivery; throw on 5xx/timeout for BullMQ retry. */
export function startExtensionDeliveryWorker(
  errorSink: ErrorObservationSink | null = null,
): Worker<ExtensionDeliveryJob> | null {
  if (!workersEnabled()) return null;
  const worker = createTracedWorker<ExtensionDeliveryJob>(
    BULLMQ_QUEUES.EXTENSION_DELIVERY,
    async (job) => {
      const { orgId, extension, url, event, payload } = job.data;
      const body = JSON.stringify({ orgId, extension, event, payload });
      const headers = signOutboundWebhook(
        extensionDispatchSecret(),
        job.id ?? randomUUID(),
        Math.floor(Date.now() / 1000),
        body,
      );
      const response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new ServiceUnavailableError(
          `Extension delivery failed with HTTP ${response.status}`,
          {
            status: response.status,
          },
        );
      }
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("EXTENSION_DELIVERY_WORKER_CONCURRENCY", 8),
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
    errorSink,
  );

  return worker;
}
