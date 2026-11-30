import { signHmacIdentity } from "@noname/auth";
import type { Env } from "./types";

/**
 * Edge→origin identity headers. Signing is the shared implementation (`@noname/auth`), so the worker, the API and
 * the internal tools cannot drift — and the signature carries an issue time the origin enforces (WRK-04).
 */
export async function hmacHeaders(
  orgId: string,
  userId: string,
  role: string,
  env: Env,
): Promise<Record<string, string>> {
  return signHmacIdentity({ orgId, userId, role }, env.WORKER_SERVER_SECRET);
}
