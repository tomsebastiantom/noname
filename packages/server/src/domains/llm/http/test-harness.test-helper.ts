import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { type CursorCodec, createCursorCodec } from "../../../kernel/http/pagination";
import type { StoreSlugResolver } from "../../../platform/site-id";
import { createMemoryVault } from "../adapters/vault";
import { createLlmDomain, type LlmDomain } from "../index";
import type { LlmVaultPort } from "../ports";
import {
  createMemoryLlmRefreshQueue,
  createMemoryLlmStorage,
  type MemoryLlmRefreshQueue,
  type MemoryLlmStorageSeed,
  model,
  NOW,
  provider,
} from "../testing/fixtures";
import type { LlmAuditEvent, LlmAuditSink } from "./audit";
import { createLlmPlatformRoutes } from "./platform-routes";
import { createLlmOrgRoutes } from "./routes";

/** Shared HTTP test harness for the LLM org and platform route suites. */

export const ORG_ONE = "org-1";
export const ORG_TWO = "org-2";
export const PLATFORM_ORG = "platform-org";
export const ADMIN_USER = "admin-1";

/** The orgs the harness's fake tenant directory knows about (non-deleted, non-platform). */
export const KNOWN_ORGS: ReadonlySet<string> = new Set([ORG_ONE, ORG_TWO]);

export const ALL_ORG_PERMISSIONS = [
  PERMISSIONS.INTEGRATIONS_MANAGE,
  PERMISSIONS.AGENT_MANAGE,
  PERMISSIONS.AUTH_MANAGE,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
] as const;

export const PLATFORM_OPERATOR_PERMISSIONS = [
  PERMISSIONS.PLATFORM_LLM_MANAGE,
  PERMISSIONS.PLATFORM_AUDIT_READ,
] as const;

export const TEST_CURSOR_CODEC: CursorCodec = createCursorCodec({
  keys: [{ version: "test", secret: "llm-usage-pagination-test-secret-32" }],
});

export const PLATFORM_PROVIDER = provider({
  id: "prov-platform",
  name: "Platform OpenAI",
  baseUrl: "https://api.openai.com/v1",
});
export const ORG_PROVIDER = provider({
  id: "prov-org",
  scope: "org",
  orgId: ORG_ONE,
  name: "Org gateway",
  baseUrl: "https://org.example/v1",
});
export const OTHER_ORG_PROVIDER = provider({
  id: "prov-org-two",
  scope: "org",
  orgId: ORG_TWO,
  name: "Other org gateway",
  baseUrl: "https://other.example/v1",
});

export const DEFAULT_PROVIDERS = [PLATFORM_PROVIDER, ORG_PROVIDER, OTHER_ORG_PROVIDER];
export const DEFAULT_MODELS = [
  model("prov-platform", "gpt-a"),
  model("prov-platform", "gpt-b"),
  model("prov-org", "org-m"),
  model("prov-org-two", "other-m"),
];

export interface LlmHarnessOptions {
  seed?: MemoryLlmStorageSeed;
  fetch?: typeof fetch;
  vault?: LlmVaultPort;
  vaultEntries?: Record<string, { apiKey: string }>;
  now?: Date;
  /** Acting-org header the app middleware sets (default: the harness's primary org). */
  callerOrgId?: string;
  /**
   * Store-slug → org-id resolver for the org routes. Defaults to the production-shaped mapping
   * `{ "org-1": "org-1", "org-2": "org-2" }` so every org test exercises slug resolution.
   */
  orgResolver?: StoreSlugResolver;
  /** Tenant-directory existence check for platform per-org routes (default: ORG_ONE + ORG_TWO). */
  orgExists?: (orgId: string) => Promise<boolean>;
  /** Shared cursor codec; defaults to a fixed test key so cursor tests need no env. */
  cursorCodec?: CursorCodec;
  /** When set, the audit sink records the attempt and then rejects (audit-outage behaviour test). */
  auditFailure?: Error;
  /** Durable refresh queue double (defaults to an in-memory provider-keyed queue). */
  refreshQueue?: MemoryLlmRefreshQueue;
}

export interface LlmHarness {
  domain: LlmDomain;
  app: Hono;
  storage: ReturnType<typeof createMemoryLlmStorage>;
  vault: LlmVaultPort;
  /** Secret entries when the harness owns the in-memory Vault; null for an injected Vault. */
  entries: Map<string, { apiKey: string }> | null;
  auditEvents: LlmAuditEvent[];
  refreshQueue: MemoryLlmRefreshQueue;
}

function defaultOrgResolver(): StoreSlugResolver {
  return slugTenantSettings({ [ORG_ONE]: ORG_ONE, [ORG_TWO]: ORG_TWO });
}

function defaultOrgExists(): (orgId: string) => Promise<boolean> {
  return async (orgId: string) => KNOWN_ORGS.has(orgId);
}

function buildHarness(options: LlmHarnessOptions, kind: "org" | "platform"): LlmHarness {
  const storage = createMemoryLlmStorage({
    providers: DEFAULT_PROVIDERS,
    models: DEFAULT_MODELS,
    ...(options.seed ?? {}),
  });
  const vault = options.vault ?? createMemoryVault(options.vaultEntries ?? {});
  const entries =
    "entries" in vault && vault.entries instanceof Map
      ? (vault.entries as Map<string, { apiKey: string }>)
      : null;
  let counter = 0;
  const refreshQueue = options.refreshQueue ?? createMemoryLlmRefreshQueue();
  // D-043: credential create/rotate validate known-host providers. The harness's default provider
  // is OpenAI (auth-gated /models), so tests that do not script a fetch still get a truthful
  // successful verification instead of reaching the real network.
  const defaultFetch = (async () =>
    new Response(JSON.stringify({ object: "list", data: [{ id: "gpt-a", object: "model" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  const domain = createLlmDomain({
    storage,
    vault,
    refreshQueue: refreshQueue.port,
    now: () => options.now ?? NOW,
    randomId: () => `id-${++counter}`,
    fetch: options.fetch ?? defaultFetch,
  });
  const auditEvents: LlmAuditEvent[] = [];
  const audit: LlmAuditSink = async (event) => {
    auditEvents.push(event);
    if (options.auditFailure) throw options.auditFailure;
    return { id: `audit-${auditEvents.length}` };
  };
  const cursorCodec = options.cursorCodec ?? TEST_CURSOR_CODEC;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", options.callerOrgId ?? (kind === "org" ? ORG_ONE : PLATFORM_ORG));
    c.set("userId", ADMIN_USER);
    c.set("role", "admin");
    await next();
  });
  if (kind === "org") {
    app.route(
      "/api/integrations",
      createLlmOrgRoutes({
        service: domain.service,
        audit,
        orgResolver: options.orgResolver ?? defaultOrgResolver(),
        cursorCodec,
      }),
    );
  } else {
    app.route(
      "/api/platform/llm",
      createLlmPlatformRoutes({
        service: domain.service,
        audit,
        orgExists: options.orgExists ?? defaultOrgExists(),
        cursorCodec,
      }),
    );
  }
  // Mirrors bootstrap.ts's error handler so LlmError -> typed HTTP status is what tests observe.
  app.onError((err, c) => {
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  return { domain, app, storage, vault, entries, auditEvents, refreshQueue };
}

export function createOrgHarness(options: LlmHarnessOptions = {}): LlmHarness {
  return buildHarness(options, "org");
}

export function createPlatformHarness(options: LlmHarnessOptions = {}): LlmHarness {
  return buildHarness(options, "platform");
}

/** OpenAI-compatible `/models` fetch double; records the URL + credential header it was sent. */
export function scriptedModelFetch(ids: string[]): {
  fetch: typeof fetch;
  calls: Array<{ url: string; authorization: string | null }>;
} {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const implementation = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      authorization: headers.get("authorization") ?? headers.get("x-api-key"),
    });
    return new Response(
      JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return { fetch: implementation as typeof fetch, calls };
}

/** Read a JSON response body, failing loudly on a non-JSON body. */
export async function readJson(response: Response): Promise<any> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`response was not JSON (status ${response.status}): ${text.slice(0, 200)}`);
  }
}

/** A minimal store-slug resolver: `resolveStoreSlug` maps the slugs it knows to org ids. */
export function slugTenantSettings(slugToOrg: Record<string, string>): StoreSlugResolver {
  return {
    resolveStoreSlug: async (slug: string) => slugToOrg[slug] ?? null,
  };
}
