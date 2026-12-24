import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { createMemoryVault } from "../adapters/vault";
import { createLlmDomain, type LlmDomain } from "../index";
import type { LlmVaultPort } from "../ports";
import {
  createMemoryLlmStorage,
  type MemoryLlmStorageSeed,
  model,
  NOW,
  provider,
} from "../testing/fixtures";
import type { LlmAuditEvent, LlmAuditSink } from "./audit";
import { createLlmPlatformRoutes } from "./platform-routes";
import { createLlmTenantRoutes } from "./routes";

/** Shared HTTP test harness for the LLM tenant and platform route suites. */

export const TENANT_ORG = "org-1";
export const OTHER_ORG = "org-2";
export const PLATFORM_ORG = "platform-org";
export const ADMIN_USER = "admin-1";

export const ALL_TENANT_PERMISSIONS = [
  PERMISSIONS.INTEGRATIONS_MANAGE,
  PERMISSIONS.AGENT_MANAGE,
  PERMISSIONS.AUTH_MANAGE,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
] as const;

export const PLATFORM_OPERATOR_PERMISSIONS = [
  PERMISSIONS.PLATFORM_LLM_MANAGE,
  PERMISSIONS.PLATFORM_AUDIT_READ,
] as const;

export const PLATFORM_PROVIDER = provider({
  id: "prov-platform",
  name: "Platform OpenAI",
  baseUrl: "https://api.openai.com/v1",
});
export const ORG_PROVIDER = provider({
  id: "prov-org",
  scope: "org",
  orgId: TENANT_ORG,
  name: "Org gateway",
  baseUrl: "https://org.example/v1",
});
export const OTHER_ORG_PROVIDER = provider({
  id: "prov-org-two",
  scope: "org",
  orgId: OTHER_ORG,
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
  callerOrgId?: string;
  tenantSettings?: TenantSettingsService;
}

export interface LlmHarness {
  domain: LlmDomain;
  app: Hono;
  storage: ReturnType<typeof createMemoryLlmStorage>;
  vault: LlmVaultPort;
  /** Secret entries when the harness owns the in-memory Vault; null for an injected Vault. */
  entries: Map<string, { apiKey: string }> | null;
  auditEvents: LlmAuditEvent[];
}

function buildHarness(options: LlmHarnessOptions, kind: "tenant" | "platform"): LlmHarness {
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
  const domain = createLlmDomain({
    storage,
    vault,
    now: () => options.now ?? NOW,
    randomId: () => `id-${++counter}`,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const auditEvents: LlmAuditEvent[] = [];
  const audit: LlmAuditSink = async (event) => {
    auditEvents.push(event);
    return { id: `audit-${auditEvents.length}` };
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", options.callerOrgId ?? (kind === "tenant" ? TENANT_ORG : PLATFORM_ORG));
    c.set("userId", ADMIN_USER);
    c.set("role", "admin");
    await next();
  });
  if (kind === "tenant") {
    app.route(
      "/api/integrations",
      createLlmTenantRoutes({
        service: domain.service,
        audit,
        ...(options.tenantSettings ? { tenantSettings: options.tenantSettings } : {}),
      }),
    );
  } else {
    app.route("/api/platform/llm", createLlmPlatformRoutes({ service: domain.service, audit }));
  }
  // Mirrors bootstrap.ts's error handler so LlmError -> typed HTTP status is what tests observe.
  app.onError((err, c) => {
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  return { domain, app, storage, vault, entries, auditEvents };
}

export function createTenantHarness(options: LlmHarnessOptions = {}): LlmHarness {
  return buildHarness(options, "tenant");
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

/** A minimal fake TenantSettingsService that resolves one store slug to an org id. */
export function slugTenantSettings(slugToOrg: Record<string, string>): TenantSettingsService {
  return {
    resolveStoreSlug: async (slug: string) => slugToOrg[slug] ?? null,
  } as unknown as TenantSettingsService;
}
