import { ServiceUnavailableError } from "../kernel/errors/domain-error";

/**
 * Production signing-secret assertion (security P0, B0).
 *
 * Several credentials the server mints are HMAC-signed with an operator-supplied secret. Each one
 * has a development fallback so local dev needs no configuration, and every fallback is a literal
 * that is committed to this repository — which means "the fallback was used" and "anyone who can
 * read the source can forge a token" are the same statement. Reading `NODE_ENV` inside each signer
 * catches the path that signs, but it does not make an unconfigured deployment obvious: the first
 * request to that feature fails, or worse, a feature that signs nothing at boot silently looks fine.
 *
 * So the check is made once, at boot, and fails closed: a production process with an unset signing
 * group exits non-zero before it opens a database connection or accepts a request. A deployment
 * that cannot sign is a deployment that must not start.
 *
 * Groups are alternatives, not a list: `comms unsubscribe` is satisfied by either variable, because
 * both names are already honoured by the signer. Requiring one specific spelling would reject a
 * correctly configured deployment.
 */

interface SecretGroup {
  /** Human-readable purpose, used in the error message. */
  readonly label: string;
  /** Satisfied when ANY of these is set to a non-empty (after trim) value. */
  readonly variables: readonly string[];
}

const SECRET_GROUPS: readonly SecretGroup[] = [
  {
    label: "preview session signing",
    variables: ["PREVIEW_SESSION_SECRET", "AUTH_SECRET"],
  },
  {
    label: "comms unsubscribe signing",
    variables: ["COMMS_UNSUBSCRIBE_SECRET", "WORKER_SERVER_SECRET"],
  },
  {
    label: "edge HMAC signing",
    variables: ["WORKER_SERVER_SECRET"],
  },
];

function isSet(env: NodeJS.ProcessEnv, name: string): boolean {
  return (env[name] ?? "").trim() !== "";
}

/**
 * The signing groups that are not configured, formatted as `<label> (<VAR> | <VAR>)`.
 *
 * Exported so the boot assertion's test and any doctor/health surface can report the same answer
 * without throwing. Empty means "fully configured".
 */
export function missingProductionSecretGroups(env: NodeJS.ProcessEnv = process.env): string[] {
  return SECRET_GROUPS.filter((group) => !group.variables.some((name) => isSet(env, name))).map(
    (group) => `${group.label} (${group.variables.join(" | ")})`,
  );
}

/**
 * Refuse to boot a production process that cannot sign. No-op in every other environment (and in
 * tests), so local dev keeps its stable fallbacks and preview links survive a restart.
 *
 * Throws ONE error naming every missing group and its exact variables: an operator should learn all
 * of what to set from one restart, not one variable per redeploy.
 */
export function assertProductionSecrets(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== "production") return;
  const missing = missingProductionSecretGroups(env);
  if (missing.length === 0) return;
  throw new ServiceUnavailableError(
    `Refusing to start with NODE_ENV=production: ${missing.length} signing secret group(s) are not configured: ` +
      `${missing.join("; ")}. Set at least one variable in each group to a deployment-specific ` +
      `value (never a value committed to this repository).`,
  );
}
