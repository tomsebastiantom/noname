import { randomUUID } from "node:crypto";
import {
  WORKFLOW_TOKEN_DEFAULT_SCOPES,
  type WorkflowTokenErrorCode,
  type WorkflowTokenScope,
} from "@noname/contracts/workflows";
import {
  signWorkflowToken,
  verifyWorkflowToken,
  WORKFLOW_TOKEN_DEFAULT_TTL_MS,
  WORKFLOW_TOKEN_MAX_TTL_MS,
  WORKFLOW_TOKEN_MIN_TTL_MS,
  type WorkflowTokenClaims,
} from "./token";
import type { WorkflowTokenRecord, WorkflowTokenStore } from "./token-store";

/**
 * The token *service*: the one place that turns a credential into an authorized (tenant, workflow, scopes) fact.
 *
 * Two checks, and both are load-bearing:
 *
 * 1. **The envelope** (`token.ts`): is this a credential we minted, unexpired, well-formed?
 * 2. **The row** (`token-store.ts`): is it still in force, for this tenant, with this verb?
 *
 * They are separate because they answer different attacks. A signature check alone cannot revoke; a row check
 * alone would let a forged id be replayed if the store ever returned an attacker-chosen row. Doing them in this
 * order also gives the caller an *explicit* refusal code per case (`WORKFLOW_TOKEN_INVALID`, `…_EXPIRED`,
 * `…_REVOKED`, `WORKFLOW_SCOPE_DENIED`, `WORKFLOW_TENANT_MISMATCH`, `…_STORE_UNAVAILABLE`) rather than one
 * `FORBIDDEN` a client has to guess at.
 */

export type WorkflowTokenAuthorization =
  | { ok: true; claims: WorkflowTokenClaims }
  | { ok: false; code: WorkflowTokenErrorCode; message: string; status: 401 | 403 | 503 };

export interface WorkflowTokenService {
  /** Mint a credential and write the row that makes it revocable. The token is returned once, here. */
  mint(input: {
    orgId: string;
    workflow: string;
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
  list(orgId: string): Promise<Array<WorkflowTokenRecord & { id: string }>>;
  /** Idempotent; null means "no such token in this tenant". */
  revoke(orgId: string, id: string): Promise<WorkflowTokenRecord | null>;
}

export interface WorkflowTokenServiceDeps {
  store: WorkflowTokenStore;
  now?: () => Date;
}

const INVALID: WorkflowTokenAuthorization = {
  ok: false,
  code: "WORKFLOW_TOKEN_INVALID",
  message: "Not a valid workflow token",
  status: 401,
};

export function createWorkflowTokenService(deps: WorkflowTokenServiceDeps): WorkflowTokenService {
  const now = () => deps.now?.() ?? new Date();

  return {
    async mint(input) {
      const scopes = [...(input.scopes ?? WORKFLOW_TOKEN_DEFAULT_SCOPES)];
      const ttlMs = input.ttlMs ?? WORKFLOW_TOKEN_DEFAULT_TTL_MS;
      if (ttlMs < WORKFLOW_TOKEN_MIN_TTL_MS || ttlMs > WORKFLOW_TOKEN_MAX_TTL_MS) {
        throw new Error(
          `a workflow token's lifetime must be ${WORKFLOW_TOKEN_MIN_TTL_MS}–${WORKFLOW_TOKEN_MAX_TTL_MS} ms`,
        );
      }
      const at = now();
      // The row is written **before** the credential is returned: a token whose row does not exist would verify
      // (signature) and then refuse (no row), which looks like a broken mint. Id first, so both halves agree.
      const id = randomUUID();
      const record: WorkflowTokenRecord = {
        version: 1,
        orgId: input.orgId,
        workflow: input.workflow,
        scopes,
        createdBy: input.createdBy,
        createdAt: at.toISOString(),
        expiresAt: new Date(at.getTime() + ttlMs).toISOString(),
        revokedAt: null,
      };
      await deps.store.create({ ...record, id });
      const { token } = signWorkflowToken(
        {
          orgId: input.orgId,
          workflow: input.workflow,
          scopes,
          id,
          expiresAt: new Date(record.expiresAt).getTime(),
        },
        at.getTime(),
      );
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
        // Signature, prefix and malformation are one answer on purpose: telling a caller *which* part of its
        // forged value was wrong is free help for the forger.
        return INVALID;
      }
      const claims = verified.claims;

      const row = await deps.store.find(claims.orgId, claims.id);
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
      // A row that disagrees with its own envelope is a row that was edited under a valid signature: refuse rather
      // than pick a winner. This is the one place where "the row is the source of truth" is not true — identity
      // claims come from the signature — and the disagreement is a bug worth failing loudly.
      if (row.orgId !== claims.orgId || row.workflow !== claims.workflow) {
        return INVALID;
      }
      const claimed = required.claimedOrgId?.trim();
      if (claimed && claimed !== claims.orgId) {
        return {
          ok: false,
          code: "WORKFLOW_TENANT_MISMATCH",
          message: "Workflow token is for a different tenant",
          status: 403,
        };
      }
      if (!claims.scopes.includes(required.scope)) {
        return {
          ok: false,
          code: "WORKFLOW_SCOPE_DENIED",
          message: `Workflow token does not hold the "${required.scope}" scope`,
          status: 403,
        };
      }
      return { ok: true, claims };
    },

    async list(orgId) {
      return deps.store.list(orgId);
    },

    async revoke(orgId, id) {
      return deps.store.revoke(orgId, id, now());
    },
  };
}

/** The 503 the routes answer when no token store is wired: fail closed, never "verified without revocation". */
export const WORKFLOW_TOKEN_STORE_UNAVAILABLE = {
  code: "WORKFLOW_TOKEN_STORE_UNAVAILABLE" as const,
  message: "The workflow token store is not configured on this deployment",
};
