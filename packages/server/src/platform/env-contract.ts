/**
 * The production environment contract — the one place that answers "what must production provide?".
 *
 * Why this exists: every value below had a *fallback* rather than a requirement, so a misconfigured deploy did not
 * fail — it ran (F1 signed preview cookies with a repo-known literal, F6/F7 mailed localhost links, signup hashed
 * without a pepper). Configuration that is wrong by not being wrong out loud is the disease; this module is the
 * cure for the environment half of it.
 *
 * Rules:
 * - **production**: a missing name throws before the process serves. The pod crashloops, the deploy shows it, and
 *   nobody discovers it from a customer's screenshot.
 * - **development**: the same list, but defaults are allowed and reported in one line, naming the insecure paths.
 *   A developer must not need fifteen variables to sign in, and must not be told "all good" either.
 *
 * The list also exists in `config/production-env.json` (the copy the deploy checker reads). `env-contract.test.ts`
 * fails when the two drift, so the duplication cannot rot.
 */
import { DomainError } from "../kernel/errors/domain-error";

export const PRODUCTION_REQUIRED_ENV = {
  DATABASE_URL: "no database connection",
  REDIS_URL: "no queue or tenant manifest cache",
  ZITADEL_ISSUER: "issued tokens cannot be verified",
  ZITADEL_CLIENT_ID: "sign-in cannot complete the code exchange",
  ZITADEL_PROJECT_ID: "roles and grants cannot be resolved",
  ZITADEL_PLATFORM_PROJECT_ID: "the platform operator surface cannot authorise anyone",
  PREVIEW_SESSION_SECRET: "preview cookies would be signed with the repo-known literal (F1)",
  AUTH_SECRET: "session/preview signing would fall back to a literal (F1)",
  COMMS_UNSUBSCRIBE_SECRET: "unsubscribe links would be forgeable (F2)",
  SIGNUP_HASH_PEPPER: "signup hashes would be unsalted",
  STORE_PUBLIC_ORIGIN: "marketing email would link to http://<slug>.localhost:5173 (F6)",
  STORE_PUBLIC_BASE_URL: "password-reset email would link to localhost (F7)",
  R2_ENDPOINT: "assets and session-replay chunks would have no store",
  R2_BUCKET: "assets and session-replay chunks would have no bucket",
  WORKER_SERVER_SECRET: "worker-to-API calls would be unauthenticated",
} as const;

export type ProductionEnvKey = keyof typeof PRODUCTION_REQUIRED_ENV;

export type EnvMode = "production" | "development";

export interface EnvContractResult {
  mode: EnvMode;
  /** Names that production would refuse to start without (empty outside production). */
  missing: ProductionEnvKey[];
}

const isProduction = (env: NodeJS.ProcessEnv): boolean => env.NODE_ENV === "production";

/** Read-only: what the contract says about this environment, without throwing. */
export function readEnvContract(env: NodeJS.ProcessEnv = process.env): EnvContractResult {
  const mode: EnvMode = isProduction(env) ? "production" : "development";
  const missing = (Object.keys(PRODUCTION_REQUIRED_ENV) as ProductionEnvKey[]).filter(
    (key) => (env[key] ?? "").trim() === "",
  );
  return { mode, missing };
}

/**
 * Enforce the contract once, before the process serves.
 *
 * Production throws (fail closed, visibly). Development logs one line naming every defaulted key — one line, not
 * fifteen, because a wall of warnings is read as noise and skipped.
 */
export function assertEnvContract(
  env: NodeJS.ProcessEnv = process.env,
  log: Pick<Console, "warn" | "info"> = console,
): EnvContractResult {
  const result = readEnvContract(env);

  if (result.mode === "production") {
    if (result.missing.length > 0) {
      const details = result.missing
        .map((key) => `  ${key} — ${PRODUCTION_REQUIRED_ENV[key]}`)
        .join("\n");
      throw new DomainError(
        `environment contract not satisfied for NODE_ENV=production; missing ${result.missing.length} value(s):\n${details}`,
        "ENV_CONTRACT_UNSATISFIED",
        500,
        { missing: result.missing },
      );
    }
    log.info("[env] production contract satisfied");
    return result;
  }

  if (result.missing.length > 0) {
    log.warn(
      `[env] development defaults in use for ${result.missing.length} key(s): ${result.missing.join(", ")} — ` +
        "these fall back to localhost or a dev literal, and production refuses to start without them",
    );
  }
  return result;
}
