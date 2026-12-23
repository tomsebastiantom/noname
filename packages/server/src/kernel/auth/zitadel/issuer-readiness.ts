import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { noteSwallowed } from "../../../platform/swallowed";
import { zitadelIssuer } from "../../runtime/zitadel-issuer";

/**
 * Whether the identity provider this API signs people in through is reachable.
 *
 * `/ready` must not call the database and then claim the replica can serve sign-in while the OIDC issuer is gone. The
 * probe reads the same discovery document the infra checks use, cached briefly so the orchestrator's readiness loop
 * (every few seconds) does not turn into an IdP request loop. A failure is a `false` result, never an exception: the
 * readiness answer is the fact, and the swallowed site keeps the cause visible in logs.
 */
export type IdentityReadinessProbe = () => Promise<boolean>;

const DEFAULT_TTL_MS = 5_000;

export function createZitadelReadinessProbe(
  options: { issuer?: string; now?: () => number; ttlMs?: number } = {},
): IdentityReadinessProbe {
  const issuer = (options.issuer ?? zitadelIssuer()).replace(/\/$/, "");
  const url = `${issuer}/.well-known/openid-configuration`;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  let cached: { ok: boolean; expiresAt: number } | null = null;
  let inFlight: Promise<boolean> | null = null;

  async function check(): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(
        url,
        { headers: { accept: "application/json" } },
        HTTP_BUDGETS.jwks,
      );
      await response.body?.cancel().catch(() => {});
      return response.ok;
    } catch (cause) {
      noteSwallowed("kernel.zitadel-readiness", cause);
      return false;
    }
  }

  return async () => {
    if (cached && cached.expiresAt > now()) return cached.ok;
    if (inFlight) return inFlight;
    const request = check();
    inFlight = request;
    try {
      const ok = await request;
      cached = { ok, expiresAt: now() + ttlMs };
      return ok;
    } finally {
      inFlight = null;
    }
  };
}
