import { randomUUID } from "node:crypto";
import type { CursorPage } from "@noname/contracts";
import {
  WORKFLOW_TOKEN_DEFAULT_SCOPES,
  type WorkflowTokenErrorCode,
  type WorkflowTokenScope,
} from "@noname/contracts/workflows";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import {
  signWorkflowToken,
  verifyWorkflowToken,
  WORKFLOW_TOKEN_DEFAULT_TTL_MS,
  WORKFLOW_TOKEN_MAX_TTL_MS,
  WORKFLOW_TOKEN_MIN_TTL_MS,
  type WorkflowTokenClaims,
} from "./token";
import type {
  WorkflowTokenListCursorPosition,
  WorkflowTokenListRow,
  WorkflowTokenPageRequest,
  WorkflowTokenRecord,
  WorkflowTokenStore,
} from "./token-store";

/**
 * The token *service*: the one place that turns a credential into an authorized (tenant, workflow, scopes) fact.
 *
 * Two checks, and both are load-bearing:
 *
 * 1. **The envelope** (`token.ts`): is this a credential we minted, for this audience, unexpired, well-formed?
 * 2. **The row** (`token-store.ts`): is it still in force, for this tenant, with this verb?
 *
 * They are separate because they answer different attacks. A signature check alone cannot revoke; a row check
 * alone would let a forged id be replayed if the store ever returned an attacker-chosen row. Doing them in this
 * order also gives the caller an *explicit* refusal code per case (`WORKFLOW_TOKEN_INVALID`, `…_EXPIRED`,
 * `…_REVOKED`, `WORKFLOW_SCOPE_DENIED`, `WORKFLOW_TENANT_MISMATCH`, `…_STORE_UNAVAILABLE`) rather than one
 * `FORBIDDEN` a client has to guess at.
 *
 * **Which side is authoritative for what** (stated because a row and a signed envelope that disagree are a bug, and
 * the two must not be allowed to silently pick a winner):
 *
 * - identity — tenant, workflow, token id — comes from the **signature**. A row that disagrees is not this
 *   credential's row, so the credential is `WORKFLOW_TOKEN_INVALID`;
 * - **existence, revocation and lifetime** come from the **row** (it can shorten a life or end it);
 * - **scopes** are the intersection of the two, and a row that claims a scope the envelope does not hold is refused
 *   (`INVALID`): an edited row must never *widen* a credential. Narrowing is allowed and is how an operator reduces
 *   what a live credential may do without re-issuing it.
 */

export type WorkflowTokenAuthorization =
  | { ok: true; claims: WorkflowTokenClaims; scopes: WorkflowTokenScope[] }
  | { ok: false; code: WorkflowTokenErrorCode; message: string; status: 401 | 403 | 503 };

export interface WorkflowTokenService {
  /** Mint a credential and write the row that makes it revocable. The token is returned once, here. */
  mint(input: {
    orgId: string;
    workflowId: string;
    createdBy: string;
    scopes?: readonly WorkflowTokenScope[];
    ttlMs?: number;
  }): Promise<{ record: WorkflowTokenRecord & { id: string }; token: string }>;
  /**
   * Verify a presented credential and check it holds `scope`.
   *
   * `claimedOrgId` is the tenant the *transport* asserts (the edge's HMAC organisation). It is optional: a
   * same-process caller and the tests have none. When present it must equal the token's tenant — that is the
   * cross-tenant refusal, and it is checked off the token rather than off the request headers so a caller cannot
   * widen its own scope by sending a bigger `x-org-id`.
   */
  authorize(
    credential: string,
    required: { scope: WorkflowTokenScope; claimedOrgId?: string | null },
  ): Promise<WorkflowTokenAuthorization>;
  /** One cursor page of this tenant's tokens, newest first (`createdAt DESC, id DESC`). */
  list(orgId: string, page: WorkflowTokenPageRequest): Promise<CursorPage<WorkflowTokenListRow>>;
  /** Idempotent; null means "no such token in this tenant". */
  revoke(orgId: string, id: string): Promise<WorkflowTokenRecord | null>;
}

export interface WorkflowTokenServiceDeps {
  store: WorkflowTokenStore;
  now?: () => Date;
  /** Shared opaque cursor codec; absent, the env-configured deployment codec is resolved lazily. */
  cursorCodec?: CursorCodec;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_CREATED_AT_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The token management list's cursor binding: one order, no filters. */
export const WORKFLOW_TOKEN_LIST_CURSOR_KIND = "workflows.tokens";
export const WORKFLOW_TOKEN_LIST_SORT = "createdAt:desc,id:desc";

export function workflowTokenListFingerprint(): string {
  return pageCursorFingerprint({
    filters: {},
    sort: WORKFLOW_TOKEN_LIST_SORT,
  });
}

/**
 * Validate a decoded token-list position. The codec authenticates primitives only; the token
 * collection owns the meaning `[createdAt, id]` and refuses anything else as malformed.
 */
export function assertWorkflowTokenCursorPosition(
  raw: readonly unknown[],
): WorkflowTokenListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !TOKEN_CREATED_AT_SHAPE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1].toLowerCase()] as const;
}

let processTokenListCursorCodec: CursorCodec | null = null;

/** The deployment codec for token-list cursors; same env key set as every other collection. */
export function workflowTokenListCursorCodec(): CursorCodec {
  if (!processTokenListCursorCodec) processTokenListCursorCodec = cursorCodecFromEnv();
  return processTokenListCursorCodec;
}

const INVALID: WorkflowTokenAuthorization = {
  ok: false,
  code: "WORKFLOW_TOKEN_INVALID",
  message: "Not a valid workflow token",
  status: 401,
};

/** A store that throws is an unavailable dependency, not a bad credential: 503, never a 500. */
const STORE_UNAVAILABLE: WorkflowTokenAuthorization = {
  ok: false,
  code: "WORKFLOW_TOKEN_STORE_UNAVAILABLE",
  message: "The workflow token store is not available",
  status: 503,
};

function scopesDisagree(
  row: readonly WorkflowTokenScope[],
  claims: readonly WorkflowTokenScope[],
): boolean {
  return row.some((scope) => !claims.includes(scope));
}

export function createWorkflowTokenService(deps: WorkflowTokenServiceDeps): WorkflowTokenService {
  const now = () => deps.now?.() ?? new Date();
  const cursorCodec = () => deps.cursorCodec ?? workflowTokenListCursorCodec();

  return {
    async mint(input) {
      const scopes = [...(input.scopes ?? WORKFLOW_TOKEN_DEFAULT_SCOPES)];
      const ttlMs = input.ttlMs ?? WORKFLOW_TOKEN_DEFAULT_TTL_MS;
      if (ttlMs < WORKFLOW_TOKEN_MIN_TTL_MS || ttlMs > WORKFLOW_TOKEN_MAX_TTL_MS) {
        throw new ValidationError(
          "workflow token lifetime",
          `must be ${WORKFLOW_TOKEN_MIN_TTL_MS}–${WORKFLOW_TOKEN_MAX_TTL_MS} ms (an operator-controlled rotation window)`,
        );
      }
      const at = now();
      const id = randomUUID();
      const expiresAt = new Date(at.getTime() + ttlMs).toISOString();
      // **Sign first, then write the row.** The row is what makes the credential revocable, so a row without a
      // returned token is invisible trash, while a returned token without a row would be a credential that verifies
      // by signature and then fails every request (INVALID) — worse, it would be un-revocable, because there is
      // nothing to revoke. Signing first means a signing failure leaves no row at all.
      const { token } = signWorkflowToken(
        {
          orgId: input.orgId,
          workflowId: input.workflowId,
          scopes,
          id,
          expiresAt: new Date(expiresAt).getTime(),
        },
        at.getTime(),
      );
      const record: WorkflowTokenRecord = {
        version: 1,
        orgId: input.orgId,
        workflowId: input.workflowId,
        scopes,
        createdBy: input.createdBy,
        createdAt: at.toISOString(),
        expiresAt,
        revokedAt: null,
      };
      try {
        await deps.store.create({ ...record, id });
      } catch (cause) {
        // The credential never leaves this function: a failed write is a failed mint, not a token to hand out.
        noteSwallowed("workflows.token.mint", cause);
        throw new ServiceUnavailableError(
          "The workflow token store could not record the credential",
        );
      }
      return { record: { ...record, id }, token };
    },

    async authorize(credential, required) {
      const verified = verifyWorkflowToken(credential, now().getTime());
      if (!verified.ok) {
        if (verified.reason === "expired") {
          return {
            ok: false,
            code: "WORKFLOW_TOKEN_EXPIRED",
            message: "Workflow token expired",
            status: 401,
          };
        }
        // Signature, prefix, audience and malformation are one answer on purpose: telling a caller *which* part of
        // its forged value was wrong is free help for the forger.
        return INVALID;
      }
      const claims = verified.claims;

      let row: WorkflowTokenRecord | null;
      try {
        row = await deps.store.find(claims.orgId, claims.id);
      } catch (cause) {
        // Fail closed and say why: without the row the revocation check cannot run, and "verified but not checked
        // for revocation" is exactly the property a scoped credential exists to avoid.
        noteSwallowed("workflows.token.authorize", cause);
        return STORE_UNAVAILABLE;
      }
      if (!row) return INVALID;
      if (row.revokedAt) {
        return {
          ok: false,
          code: "WORKFLOW_TOKEN_REVOKED",
          message: "Workflow token revoked",
          status: 401,
        };
      }
      // The row is authoritative on expiry too: an operator can write an earlier `expiresAt` than the envelope's.
      if (new Date(row.expiresAt).getTime() <= now().getTime()) {
        return {
          ok: false,
          code: "WORKFLOW_TOKEN_EXPIRED",
          message: "Workflow token expired",
          status: 401,
        };
      }
      // Identity comes from the signature; a row that disagrees was edited under a valid envelope, so refuse rather
      // than pick a winner.
      if (row.orgId !== claims.orgId || row.workflowId !== claims.workflowId) {
        return INVALID;
      }
      // Scopes: a row may narrow a credential, never widen it.
      if (scopesDisagree(row.scopes, claims.scopes)) return INVALID;
      const claimed = required.claimedOrgId?.trim();
      if (claimed && claimed !== claims.orgId) {
        return {
          ok: false,
          code: "WORKFLOW_TENANT_MISMATCH",
          message: "Workflow token is for a different tenant",
          status: 403,
        };
      }
      const effective = row.scopes.filter((scope) => claims.scopes.includes(scope));
      if (!effective.includes(required.scope)) {
        return {
          ok: false,
          code: "WORKFLOW_SCOPE_DENIED",
          message: `Workflow token does not hold the "${required.scope}" scope`,
          status: 403,
        };
      }
      return { ok: true, claims: { ...claims, scopes: effective }, scopes: effective };
    },

    async list(orgId, page) {
      const position =
        page.position === null ? null : assertWorkflowTokenCursorPosition(page.position);
      let rows: WorkflowTokenListRow[];
      try {
        rows = await deps.store.list(orgId, { limit: page.limit, position });
      } catch (cause) {
        noteSwallowed("workflows.token.list", cause);
        throw new ServiceUnavailableError("The workflow token store could not list credentials");
      }
      if (rows.length <= page.limit) return { items: rows, nextCursor: null };
      return pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorCreatedAt, row.id] as const,
        {
          codec: cursorCodec(),
          kind: WORKFLOW_TOKEN_LIST_CURSOR_KIND,
          fingerprint: workflowTokenListFingerprint(),
        },
      );
    },

    async revoke(orgId, id) {
      try {
        return await deps.store.revoke(orgId, id, now());
      } catch (cause) {
        noteSwallowed("workflows.token.revoke", cause);
        throw new ServiceUnavailableError(
          "The workflow token store could not revoke the credential",
        );
      }
    },
  };
}

/** The 503 the routes answer when no token store is wired: fail closed, never "verified without revocation". */
export const WORKFLOW_TOKEN_STORE_UNAVAILABLE = {
  code: "WORKFLOW_TOKEN_STORE_UNAVAILABLE" as const,
  message: "The workflow token store is not configured on this deployment",
};
