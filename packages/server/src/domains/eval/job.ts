import { randomUUID } from "node:crypto";
import { signHmacIdentity } from "@noname/auth";
import { createServiceAccountToken } from "@noname/auth/service-account";
import type { AggregateTypeDefinition } from "@noname/contracts";
import {
  type AssertionConfig,
  type CheckCache,
  type CheckResult,
  computeChecksVersion,
  createBrowserObserver,
  createHttpClient,
  type EvalResult,
  evaluate,
  isCacheableRun,
  loadRouteHashes,
  prepareEvalRun,
  readTenantEvalKey,
  reuseCachedRun,
} from "@noname/eval";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { recordEvalReuse } from "../../kernel/runtime/metrics";
import { zitadelIssuer } from "../../kernel/runtime/zitadel-issuer";
import type { EvidenceService } from "../evidence/ports";
import { recordGateDecision } from "./gate";
import type { EvalResultStore } from "./ports";

/**
 * One eval job = one tenant sweep, run off the request path.
 *
 * The worker mints a short-lived service token for the org, talks to the API over HTTP (never the database), and
 * records exactly one gate decision. `run` is an injection seam so the job logic can be tested without Redis,
 * HTTP or a browser.
 */
export type EvalJobData = {
  orgId: string;
  tenantSlug: string;
  config?: AssertionConfig;
  /** `sweep` may reuse clean passes; `gate` (default) never does. */
  mode?: "gate" | "sweep";
  releaseId?: string;
  platformVersion?: string;
  browserFleetVersion?: string;
  sampleLimit?: number;
};

export type EvalJobDeps = {
  /** The vertical's aggregate definitions, handed in by the composition root from its manifest (VER-04). */
  aggregateTypes?: readonly AggregateTypeDefinition[];
  evidence: EvidenceService;
  run?: () => Promise<EvalResult>;
  apiBase?: string;
  browserEndpoint?: string;
  siteBase?: string;
  /**
   * The sweep's result cache. Required: the composition root (`bootstrap.ts`) constructs the adapter
   * and passes it here, so a mis-wired worker fails to compile instead of silently losing run-level
   * and check-level caching (audit F5). A gate run still never touches it.
   */
  results: EvalResultStore;
};

export async function executeEvalJob(job: EvalJobData, deps: EvalJobDeps) {
  const result = deps.run ? await deps.run() : await evaluateForJob(job, deps);
  return recordGateDecision(deps.evidence, {
    orgId: job.orgId,
    tenantSlug: job.tenantSlug,
    result,
  });
}

async function evaluateForJob(job: EvalJobData, deps: EvalJobDeps): Promise<EvalResult> {
  const secret = process.env.WORKER_SERVER_SECRET ?? "";
  if (!secret)
    throw new ServiceUnavailableError("WORKER_SERVER_SECRET is required to run eval jobs");

  const issuer = zitadelIssuer();
  const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
  if (!projectId)
    throw new ServiceUnavailableError("ZITADEL_PROJECT_ID is required to run eval jobs");

  const key = await readTenantEvalKey(job.orgId);
  const { accessToken, userId } = await createServiceAccountToken({
    key,
    issuer,
    projectId,
  });

  const identityHeaders = await signHmacIdentity(
    { orgId: job.orgId, userId, role: "service" },
    secret,
  );

  const client = createHttpClient({
    apiBase: deps.apiBase ?? process.env.EVAL_API_BASE ?? "http://127.0.0.1:3000",
    headers: {
      ...identityHeaders,
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const ws = deps.browserEndpoint ?? process.env.EVAL_CDP_ENDPOINT;
  const siteBase =
    deps.siteBase ?? process.env.EVAL_SITE_BASE ?? `http://${job.tenantSlug}.localhost:5173`;

  const mode = job.mode ?? "gate";
  const releaseId = job.releaseId ?? process.env.EVAL_RELEASE_ID ?? "";
  const platformVersion = job.platformVersion ?? process.env.EVAL_PLATFORM_VERSION ?? "unknown";
  const browserFleetVersion =
    job.browserFleetVersion ?? process.env.EVAL_BROWSER_FLEET ?? "unknown";
  const sample =
    job.sampleLimit && job.sampleLimit > 0
      ? `${job.sampleLimit}:${new Date().toISOString().slice(0, 10)}`
      : "";

  const store = mode === "sweep" && releaseId ? deps.results : null;
  let cacheKey: string | undefined;
  let cacheBaseKey: string | undefined;
  let checkCache: CheckCache | undefined;
  let routeHashes: Record<string, string> | undefined;
  let cached: EvalResult | null = null;

  if (store) {
    // The cache identity is shared with the CLI command (EVAL-11); the store-backed ports below stay here.
    const prepared = await prepareEvalRun({
      // Through the mocked import, so the job's cache test can stub the hash map.
      loadHashes: () => loadRouteHashes(client, job.tenantSlug),
      tenantSlug: job.tenantSlug,
      orgId: job.orgId,
      releaseId,
      platformVersion,
      browserFleetVersion,
      checksVersion: computeChecksVersion(job.config),
      ...(sample ? { sample } : {}),
      loadCachedResult: async (key: string) => (await store.get(key)) as EvalResult | null,
    });
    cacheKey = prepared.cacheKey;
    cacheBaseKey = prepared.cacheBaseKey;
    routeHashes = prepared.routeHashes;
    cached = prepared.cached;
    if (routeHashes) {
      checkCache = {
        async get(key: string) {
          return (await store.get(key)) as CheckResult[] | null;
        },
        async put(key: string, results: CheckResult[]) {
          await store.put(key, results);
        },
      };
    }
  }

  const browser = cached
    ? undefined
    : ws
      ? createBrowserObserver({ wsEndpoint: ws, origin: siteBase })
      : undefined;

  let result: EvalResult;
  if (cached) {
    // A reused result is a new run; the helper holds the rule (new runId, reused count).
    result = reuseCachedRun(cached, randomUUID(), cacheKey);
  } else {
    try {
      result = await evaluate({
        client,
        tenantSlug: job.tenantSlug,
        aggregateTypesDir: process.env.EVAL_AGGREGATE_TYPES_DIR ?? "",
        aggregateTypes: deps.aggregateTypes ?? [],
        maxRoutes: 50,
        canReadDefinitions: true,
        browser,
        siteBase: browser ? siteBase : undefined,
        config: job.config,
        checkCache,
        cacheBaseKey,
        routeHashes,
        sampleLimit: job.sampleLimit && job.sampleLimit > 0 ? job.sampleLimit : undefined,
        sampleDay: job.sampleLimit ? new Date().toISOString().slice(0, 10) : undefined,
      });
    } finally {
      await browser?.close();
    }

    if (cacheKey) result = { ...result, cacheKey };
    if (store && cacheKey && isCacheableRun(result)) await store.put(cacheKey, result);
  }

  const reused = result.counts.reused ?? (cached ? result.checks.length : 0);
  recordEvalReuse({
    reused,
    computed: Math.max(0, result.checks.length - reused),
    gate: mode === "gate",
  });

  return result;
}
