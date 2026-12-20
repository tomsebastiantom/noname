/**
 * AR-F1 multi-tenant load harness (script entry).
 *
 * Usage (PowerShell):
 *   $env:NONAME_ENV_FILE = "C:\Workspace\noname\.env"   # or point at the deployment env
 *   corepack pnpm exec tsx scripts/ar-f1-load.mts
 *
 * Options are env knobs (bounded, defaults are modest):
 *   AR_F1_HEAVY_RUNS, AR_F1_LIGHT_ORGS, AR_F1_LIGHT_RUNS, AR_F1_LIMITER_TASKS,
 *   AR_F1_LOAD_OUT (optional JSON output path).
 *
 * The harness prints only its measured result, never env values or credentials.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "dotenv";
import { runArF1LoadHarness } from "../packages/server/src/domains/workflows/testing/load-harness";

config({ path: process.env.NONAME_ENV_FILE ?? ".env" });

function positive(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const result = await runArF1LoadHarness({
  heavyRuns: positive("AR_F1_HEAVY_RUNS", 60),
  lightOrgs: positive("AR_F1_LIGHT_ORGS", 3),
  lightRunsPerOrg: positive("AR_F1_LIGHT_RUNS", 8),
  limiterTasksPerOrg: positive("AR_F1_LIMITER_TASKS", 60),
  limiterConcurrency: positive("AR_F1_LIMITER_CONCURRENCY", 32),
  limiterHoldMs: positive("AR_F1_LIMITER_HOLD_MS", 15),
});

const out = process.env.AR_F1_LOAD_OUT?.trim();
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, "utf8");
}
console.log(JSON.stringify(result, null, 2));
