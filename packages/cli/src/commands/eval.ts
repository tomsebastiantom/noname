import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
// The repository root `.env` is the single source of truth for identity (written by `pnpm init:zitadel`).
// Load it before anything reads process.env; dotenv never overrides values already in the environment.
import "dotenv/config";
import type { AssertionConfig, CheckCache, CheckResult, EvalResult } from "@noname/eval";
import {
  computeChecksVersion,
  createBrowserObserver,
  createHttpClient,
  createServiceAccountToken,
  evalBaseKey,
  evalRunKey,
  evaluate,
  isCacheableRun,
  loadRouteHashes,
  readTenantEvalKey,
  reuseCachedRun,
  signHmacIdentity,
} from "@noname/eval";
import { cliFetch, cliFetchJson } from "../lib/http";
import type { EvalCliOptions } from "./eval-options";

/**
 * `noname eval` — the thin CLI adapter (mode "dev" in the RFC's terms).
 *
 * It owns credentials and printing; commander owns argument parsing (see `eval-options.ts`). It owns no check
 * logic: everything comes from `@noname/eval`, so the CLI and the future publish gate cannot disagree about what
 * "verified" means.
 */

async function resolveTenantOrg(apiBase: string, tenant: string): Promise<string> {
  const lookupOrg = process.env.ZITADEL_DEMO_ORG_ID?.trim();
  const body = await cliFetchJson<{ data?: { orgId?: string } }>(
    `${apiBase}/api/tenants/resolve/${encodeURIComponent(tenant)}`,
    {
      headers: lookupOrg
        ? await signHmacIdentity(
            { orgId: lookupOrg, userId: "eval-worker", role: "service" },
            process.env.WORKER_SERVER_SECRET?.trim() ?? "",
          )
        : {},
    },
    { policy: "fatal", what: `resolve tenant "${tenant}"` },
  );
  // A fatal call either returns a body or throws, so a null here is a contract violation, not a miss.
  const orgId = body?.data?.orgId?.trim() ?? "";
  if (!orgId) throw new Error(`tenant "${tenant}" has no org id`);
  return orgId;
}

/**
 * Some routes require an actual permission (`MACHINES_DEFINE`), which is resolved from a verified JWT's
 * project roles — an HMAC role string is not enough. The seeder hits the same requirement and solves it
 * the same way, so we reuse its helper rather than minting a second credential flow.
 *
 * Debt: this makes the CLI depend on a server module. When an agent/machine credential exists, this
 * should switch to a service-account assertion and drop the import.
 */
function format(results: CheckResult[]): string {
  const width = Math.max(...results.map((r) => r.id.length), 12);
  return results
    .map((result) => {
      const mark = result.status === "pass" ? "PASS" : result.status === "fail" ? "FAIL" : "SKIP";
      const subject = result.subject ? ` ${result.subject}` : "";
      return `  ${mark}  ${result.id.padEnd(width)}${subject}  ${result.detail}`;
    })
    .join("\n");
}

export async function evalCommand(options: EvalCliOptions): Promise<number> {
  if (!["dev", "gate", "agent"].includes(options.mode)) {
    console.error(`unknown --mode "${options.mode}" (expected dev, gate or agent)`);
    return 2;
  }
  if (options.drafts && options.mode !== "dev") {
    console.error("--drafts is a dev-mode policy: a gate must verify what customers see");
    return 2;
  }
  if (options.sampleLimit > 0 && options.mode === "gate") {
    console.error("--sample is a sweep policy: a gate must verify every route, not a sample");
    return 2;
  }
  let orgId: string;
  let authHeaders: Record<string, string>;
  try {
    orgId = await resolveTenantOrg(options.apiBase, options.tenant);
    const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
    if (!projectId) throw new Error("ZITADEL_PROJECT_ID is missing (run pnpm init:zitadel)");
    const key = await readTenantEvalKey(orgId);
    const { accessToken, userId } = await createServiceAccountToken({
      key,
      issuer: process.env.ZITADEL_ISSUER ?? "http://localhost:8080",
      projectId,
    });
    authHeaders = {
      ...(await signHmacIdentity(
        { orgId, userId, role: "service" },
        process.env.WORKER_SERVER_SECRET?.trim() ?? "",
      )),
      Authorization: `Bearer ${accessToken}`,
    };
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    return 2;
  }

  let config: AssertionConfig | undefined;
  if (options.configPath) {
    try {
      config = JSON.parse(readFileSync(options.configPath, "utf8")) as AssertionConfig;
    } catch (cause) {
      console.error(
        `could not read --config ${options.configPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return 2;
    }
  }

  const client = createHttpClient({
    apiBase: options.apiBase,
    headers: authHeaders,
  });
  const sampleDay = new Date().toISOString().slice(0, 10);

  // Cache policy: the gate never reuses; everything else reuses only a clean pass whose inputs are unchanged.
  const noCache = options.noCache || options.mode === "gate";
  let cacheKey: string | undefined;
  let cacheBaseKey: string | undefined;
  let checkCache: CheckCache | undefined;
  let routeHashes: Record<string, string> | undefined;
  let cached: EvalResult | null = null;

  if (!noCache && options.releaseId) {
    routeHashes = (await loadRouteHashes(client, options.tenant)) ?? undefined;
    if (routeHashes) {
      const checksVersion = computeChecksVersion(config);
      const keyInputs = {
        orgId,
        tenantSlug: options.tenant,
        releaseId: options.releaseId,
        platformVersion: options.platformVersion,
        browserFleetVersion: options.browserFleetVersion,
        checksVersion,
        sample: options.sampleLimit > 0 ? `${options.sampleLimit}:${sampleDay}` : "",
      };
      cacheKey = evalRunKey({ ...keyInputs, routeHashes });
      cacheBaseKey = evalBaseKey(keyInputs);

      const base = options.apiBase.replace(/\/$/, "");
      checkCache = {
        async get(key: string): Promise<CheckResult[] | null> {
          const body = await cliFetchJson<{ data?: { results?: CheckResult[] } }>(
            `${base}/api/eval/checks/${encodeURIComponent(key)}`,
            { headers: authHeaders },
            { policy: "degrade", what: "read check cache" },
          );
          return body?.data?.results ?? null;
        },
        async put(key: string, results: CheckResult[]): Promise<void> {
          await cliFetch(
            `${base}/api/eval/checks/${encodeURIComponent(key)}`,
            {
              method: "PUT",
              headers: { ...authHeaders, "content-type": "application/json" },
              body: JSON.stringify(results),
            },
            { policy: "degrade", what: "write check cache" },
          );
        },
      };

      const body = await cliFetchJson<{ data?: { result?: EvalResult } }>(
        `${base}/api/eval/results/${cacheKey}`,
        { headers: authHeaders },
        { policy: "degrade", what: "read result cache" },
      );
      if (body?.data?.result?.passed) cached = body.data.result;
    }
  }

  const browser = cached
    ? undefined
    : options.browserEndpoint
      ? createBrowserObserver({
          wsEndpoint: options.browserEndpoint,
          origin: options.siteBase ?? `http://${options.tenant}.localhost:5173`,
        })
      : undefined;

  let result: EvalResult;
  if (cached) {
    result = reuseCachedRun(cached, randomUUID(), cacheKey);
  } else {
    try {
      result = await evaluate({
        client,
        tenantSlug: options.tenant,
        machinesDir: options.machinesDir,
        maxRoutes: Number.isFinite(options.maxRoutes) ? options.maxRoutes : 20,
        canReadDefinitions: true,
        includeDrafts: options.drafts,
        browser,
        sampleLimit: options.sampleLimit > 0 ? options.sampleLimit : undefined,
        sampleDay: options.sampleLimit > 0 ? sampleDay : undefined,
        checkCache,
        cacheBaseKey,
        routeHashes,
        siteBase: browser
          ? (options.siteBase ?? `http://${options.tenant}.localhost:5173`)
          : undefined,
        config,
      });
    } finally {
      await browser?.close();
    }

    if (cacheKey) result = { ...result, cacheKey };
    if (!noCache && cacheKey && isCacheableRun(result)) {
      void cliFetch(
        `${options.apiBase.replace(/\/$/, "")}/api/eval/results/${cacheKey}`,
        {
          method: "PUT",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify(result),
        },
        { policy: "degrade", what: "write result cache" },
      );
    }
  }

  // Report reuse/computed so the server can expose the saving as metrics (gate reuse must stay 0).
  const reusedCount = result.counts.reused ?? 0;
  void cliFetch(
    `${options.apiBase.replace(/\/$/, "")}/api/eval/reuse`,
    {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        reused: reusedCount,
        computed: Math.max(0, result.checks.length - reusedCount),
        gate: options.mode === "gate",
      }),
    },
    { policy: "degrade", what: "report reuse telemetry" },
  );

  let evidenceId: string | undefined;
  let decision: string | undefined;
  if (options.mode === "gate") {
    try {
      // The gate record is the one write whose failure blocks the pipeline: fatal policy, no silent success.
      const body = await cliFetchJson<{
        data?: { evidenceId?: string; decision?: string };
      }>(
        `${options.apiBase.replace(/\/$/, "")}/api/eval/record`,
        {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ tenantSlug: options.tenant, result }),
        },
        { policy: "fatal", what: "record gate decision" },
      );
      evidenceId = body?.data?.evidenceId;
      decision = body?.data?.decision;
    } catch (cause) {
      console.error(
        `gate record failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return 1;
    }
  }

  if (options.json) {
    console.log(JSON.stringify({ ...result, evidenceId, decision }, null, 2));
  } else {
    console.log(`\n  eval — tenant "${options.tenant}" against ${options.apiBase}\n`);
    console.log(format(result.checks));
    const failed = result.checks.filter((c) => c.status === "fail").length;
    const passed = result.checks.filter((c) => c.status === "pass").length;
    const skipped = result.checks.filter((c) => c.status === "skip").length;
    const unverified = result.counts.unverified;
    const flaky = result.counts.flaky;
    console.log(
      `\n  ${passed} passed, ${failed} failed, ${skipped} skipped${unverified > 0 ? ` (${unverified} unverified)` : ""}${flaky > 0 ? ` (${flaky} flaky)` : ""}`,
    );
    if (evidenceId) console.log(`  evidence: ${evidenceId} (${decision ?? "recorded"})`);
  }

  // Mode policy: `agent` reports to its caller and never sets a failing exit code; `dev` and `gate` block.
  if (options.mode === "agent") return 0;
  return result.passed ? 0 : 1;
}
