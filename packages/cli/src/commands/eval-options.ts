import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `noname eval` options — built from commander's parsed flags.
 *
 * There used to be two parsers: commander declared sixteen options and the command then re-read `process.argv`
 * with a hand-rolled reader that knew fifteen names — `--token` was advertised and silently ignored, and any typo
 * was ignored by both (CLI2-01). Commander is now the only parser, and this function only applies defaults and the
 * environment fallbacks.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

export type EvalCliOptions = {
  tenant: string;
  apiBase: string;
  aggregateTypesDir: string;
  maxRoutes: number;
  json: boolean;
  browserEndpoint?: string;
  siteBase?: string;
  configPath?: string;
  mode: "dev" | "gate" | "agent";
  drafts: boolean;
  noCache: boolean;
  sampleLimit: number;
  releaseId: string;
  platformVersion: string;
  browserFleetVersion: string;
};

/** The flags commander hands over, in its camelCase form. */
export type EvalCliFlags = {
  tenant?: string;
  apiBase?: string;
  aggregateTypesDir?: string;
  maxRoutes?: string;
  browserEndpoint?: string;
  site?: string;
  config?: string;
  mode?: string;
  drafts?: boolean;
  cache?: boolean;
  sample?: string;
  release?: string;
  platformVersion?: string;
  browserFleet?: string;
  json?: boolean;
};

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

export function evalOptionsFromFlags(flags: EvalCliFlags): EvalCliOptions {
  return {
    tenant: flags.tenant?.trim() || process.env.DEMO_STORE_SLUG || "yogastore",
    apiBase: flags.apiBase?.trim() || process.env.API_BASE || "http://localhost:3000",
    aggregateTypesDir:
      flags.aggregateTypesDir?.trim() ||
      join(ROOT, "packages/verticals/src/commerce/aggregate-types"),
    maxRoutes: positiveInt(flags.maxRoutes, 20),
    browserEndpoint: flags.browserEndpoint?.trim() || process.env.EVAL_CDP_ENDPOINT || undefined,
    siteBase: flags.site?.trim() || undefined,
    configPath: flags.config?.trim() || undefined,
    mode: (flags.mode?.trim() || "dev") as EvalCliOptions["mode"],
    drafts: flags.drafts === true,
    noCache: flags.cache === false,
    sampleLimit: positiveInt(flags.sample, 0),
    releaseId: flags.release?.trim() || process.env.EVAL_RELEASE_ID || "",
    platformVersion:
      flags.platformVersion?.trim() || process.env.EVAL_PLATFORM_VERSION || "unknown",
    browserFleetVersion: flags.browserFleet?.trim() || process.env.EVAL_BROWSER_FLEET || "unknown",
    json: flags.json === true,
  };
}
