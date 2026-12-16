import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  WORKFLOW_TOKEN_DEFAULT_SCOPES,
  WORKFLOW_TOKEN_SCOPES,
  type WorkflowTokenScope,
} from "@noname/contracts/workflows";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * The scoped workflow credential (A3): start / deliver / read for **one tenant and one workflow**, with no human
 * session behind it.
 *
 * Three shapes were possible, and the repo already contains all three:
 *
 * 1. **A ZITADEL machine token + a grant row** (what the agent domain does: a JWT whose `jti` is looked up in
 *    `agent_grants`, so revocation is deleting the row). It is the strongest option — a real issuer, real
 *    audience, real key rotation — and it is the **wrong fit here**: it needs a service account per workflow or a
 *    new grant table, and the token's subject would be a service principal that is not the tenant.
 * 2. **A new issuer** (our own JWKS, our own `iss`). Explicitly refused: a second issuer is a second trust
 *    root — every verifier would have to learn it, and the owner's IdP would no longer be the only authority.
 * 3. **A sealed envelope + a row** — `{org, workflow, scopes, id, exp}` HMAC-signed with the deployment's secret,
 *    and the token's **id** names a `documents` row that stays authoritative for revocation (this file's choice).
 *    It is the shape `preview/token.ts` and `reports/token.ts` already use ("the row is the source of truth; the
 *    signature only makes the id unforgeable and the lookup cheap"), it reuses the same HMAC primitive and the same
 *    polymorphic `documents` table (no migration, no new table), and the only new thing an operator must supply is
 *    a secret name.
 *
 * What makes it *scoped* rather than merely signed is that the envelope carries what it is for: the tenant, the
 * single workflow name, and the verbs. A verifier cannot widen it — `w` is compared to the run's workflow, `o` to
 * the request's tenant, and `s` to the route's required scope — so a token minted for `order-thanks` in org A
 * cannot act on `welcome-series`, and cannot act in org B even if the id is replayed there.
 *
 * **Not a session.** Nothing in this file grants a permission, publishes a definition or mints another token; the
 * scope list has no `publish`. A credential that can rewrite the workflow it is allowed to run is not scoped.
 */

/**
 * The credential prefix, and the one discriminator between the two credential kinds on the same route.
 *
 * A bearer value beginning with this and verifying as a workflow token is a *aggregate* caller; anything else is a
 * session (JWT) and goes through the human guard, exactly as before. The prefix is checked **before** any session
 * verification, so a workflow token is never handed to the IdP path and a JWT is never parsed as one of these.
 */
export const WORKFLOW_TOKEN_PREFIX = "nnwf_";

/**
 * The audience claim.
 *
 * The prefix says how a value is *parsed*; the `aud` claim says what it is *for*, and the verifier requires both.
 * They are not redundant: another credential of ours could reuse the envelope format under a different audience,
 * and a value minted for that purpose must fail here even if the two signers ever share a key.
 */
export const WORKFLOW_TOKEN_AUDIENCE = "workflows";

/**
 * Seven days.
 *
 * The number is a rotation window, not a convenience: a credential with no human behind it cannot notice it was
 * revoked until it is refused, so the useful lifetime is the time an operator is willing to spend rotating it.
 * GitHub Actions' installation tokens take the opposite extreme (one hour) because they are minted per job; this
 * token is minted per integration, so one hour would mean a mint per poll. The maximum (30 days) is deliberately
 * shorter than the default run-retention window (90 days): a credential must not outlive the runs it can start, or
 * it would keep opening runs whose history has already been purged.
 */
export const WORKFLOW_TOKEN_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Bounds the mint route enforces, mirrored here so a programmatic mint cannot bypass the route. */
export const WORKFLOW_TOKEN_MIN_TTL_MS = 5 * 60 * 1000;
export const WORKFLOW_TOKEN_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The claims an envelope carries. Short keys keep a credential small; the meaning is in `WorkflowTokenClaims`. */
interface WorkflowTokenEnvelope {
  /** Envelope version, so a future claim set is a refusal rather than a misread. */
  v: 1;
  /** What this credential is for (`WORKFLOW_TOKEN_AUDIENCE`); any other audience is refused. */
  aud: typeof WORKFLOW_TOKEN_AUDIENCE;
  /** The tenant this credential acts for. */
  o: string;
  /** The **one** workflow id it may act on. */
  w: string;
  /** The verbs it holds. */
  s: WorkflowTokenScope[];
  /** The token row's id: what revocation names, and what the `documents` key is. */
  j: string;
  /** Absolute expiry, epoch milliseconds (the row holds the same instant and stays authoritative). */
  exp: number;
}

export interface WorkflowTokenClaims {
  orgId: string;
  workflowId: string;
  scopes: WorkflowTokenScope[];
  id: string;
  expiresAt: number;
}

export type WorkflowTokenVerify =
  | { ok: true; claims: WorkflowTokenClaims }
  | { ok: false; reason: "malformed" | "signature" | "expired" };

/**
 * The signing key.
 *
 * `WORKFLOW_TOKEN_SECRET` wins; `AUTH_SECRET` is the existing fallback, for the same reason preview sessions
 * fall back to it — one deployment secret is better than asking an operator to invent a second one for a
 * credential that signs nothing but itself. In production the committed literal is **refused** (the preview
 * signer's rule): it is in this repository, so anyone who can read the source could mint a token for any tenant.
 *
 * A deployment that sets neither gets a `ServiceUnavailableError` on the first mint rather than a working
 * forged-able credential. **That is a wiring request, recorded rather than smuggled in:** adding the group to
 * `platform/production-secrets.ts` would make an existing deployment — one already configured with
 * `PREVIEW_SESSION_SECRET` + `WORKER_SERVER_SECRET` — refuse to boot on upgrade, which is an ops change this lane
 * does not own. The owner decision is: set `WORKFLOW_TOKEN_SECRET` (preferred, one credential per purpose) or
 * `AUTH_SECRET`; until then the mint answers 503 and nothing else changes.
 */
function secret(): string {
  const configured = process.env.WORKFLOW_TOKEN_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new ServiceUnavailableError(
      "WORKFLOW_TOKEN_SECRET (or AUTH_SECRET) is required in production: refusing to sign scoped workflow " +
        "tokens with the built-in development secret.",
    );
  }
  return "dev-workflow-token-secret-do-not-use-in-production";
}

function sign(encoded: string): string {
  return createHmac("sha256", secret()).update(encoded).digest("base64url");
}

/** Whether a bearer value is meant to be a workflow token at all. */
export function isWorkflowToken(credential: string | null | undefined): boolean {
  return typeof credential === "string" && credential.startsWith(WORKFLOW_TOKEN_PREFIX);
}

function isScope(value: unknown): value is WorkflowTokenScope {
  return typeof value === "string" && (WORKFLOW_TOKEN_SCOPES as readonly string[]).includes(value);
}

/**
 * Mint an envelope.
 *
 * `id` and `expiresAt` are supplied rather than generated so the caller (the token service) can write the row that
 * becomes the authority **before** the credential exists: a token whose row was never written is unverifiable, and
 * a token written after the fact is a window where a minted credential is not yet revocable.
 */
export function signWorkflowToken(
  input: {
    orgId: string;
    workflowId: string;
    scopes: readonly WorkflowTokenScope[];
    id?: string;
    expiresAt?: number;
  },
  now = Date.now(),
): { token: string; claims: WorkflowTokenClaims } {
  if (!input.orgId) throw new ValidationError("workflow token", "a credential needs a tenant");
  if (!input.workflowId)
    throw new ValidationError("workflow token", "a credential needs a workflow id");
  if (input.scopes.length === 0)
    throw new ValidationError("workflow token", "a credential needs at least one scope");
  const envelope: WorkflowTokenEnvelope = {
    v: 1,
    aud: WORKFLOW_TOKEN_AUDIENCE,
    o: input.orgId,
    w: input.workflowId,
    s: [...input.scopes],
    j: input.id ?? randomUUID(),
    exp: input.expiresAt ?? now + WORKFLOW_TOKEN_DEFAULT_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(envelope)).toString("base64url");
  return {
    token: `${WORKFLOW_TOKEN_PREFIX}${body}.${sign(body)}`,
    claims: {
      orgId: envelope.o,
      workflowId: envelope.w,
      scopes: envelope.s,
      id: envelope.j,
      expiresAt: envelope.exp,
    },
  };
}

/**
 * Verify the signature and decode the claims. **Expiry is enforced here** because the envelope is the cheap check;
 * the row's `expiresAt` is enforced again by the token service, because the row is authoritative and an operator
 * may shorten a credential's life by revoking it (which is not an expiry, but fails the same request).
 *
 * Never throws on malformed input: a hostile bearer value must be a 401, not a 500.
 */
export function verifyWorkflowToken(token: string, now = Date.now()): WorkflowTokenVerify {
  if (!isWorkflowToken(token)) return { ok: false, reason: "malformed" };
  const body = token.slice(WORKFLOW_TOKEN_PREFIX.length);
  const separator = body.lastIndexOf(".");
  if (separator <= 0) return { ok: false, reason: "malformed" };
  const encoded = body.slice(0, separator);
  const signature = body.slice(separator + 1);
  if (!encoded || !signature) return { ok: false, reason: "malformed" };

  const expected = Buffer.from(sign(encoded));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return { ok: false, reason: "signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch (cause) {
    noteSwallowed("workflows.token", cause);
    return { ok: false, reason: "malformed" };
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, reason: "malformed" };
  const envelope = parsed as Partial<WorkflowTokenEnvelope>;
  if (envelope.v !== 1) return { ok: false, reason: "malformed" };
  // The audience is checked, not assumed from the prefix: a value minted for another purpose must fail here even
  // if it was signed with the same key.
  if (envelope.aud !== WORKFLOW_TOKEN_AUDIENCE) return { ok: false, reason: "malformed" };
  if (typeof envelope.o !== "string" || envelope.o === "")
    return { ok: false, reason: "malformed" };
  if (typeof envelope.w !== "string" || envelope.w === "")
    return { ok: false, reason: "malformed" };
  if (typeof envelope.j !== "string" || envelope.j === "")
    return { ok: false, reason: "malformed" };
  if (!Array.isArray(envelope.s) || envelope.s.length === 0 || !envelope.s.every(isScope)) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof envelope.exp !== "number" || !Number.isFinite(envelope.exp)) {
    return { ok: false, reason: "malformed" };
  }
  if (envelope.exp <= now) return { ok: false, reason: "expired" };

  return {
    ok: true,
    claims: {
      orgId: envelope.o,
      workflowId: envelope.w,
      scopes: envelope.s,
      id: envelope.j,
      expiresAt: envelope.exp,
    },
  };
}

/** The scopes a mint defaults to: every verb, because a caller that wanted fewer would say so. */
export function defaultWorkflowTokenScopes(): WorkflowTokenScope[] {
  return [...WORKFLOW_TOKEN_DEFAULT_SCOPES];
}
