import type { CapabilityActor, CapabilityRun } from "@noname/verticals";

/** Lifecycle state of an external connection. Revocation is terminal. */
export const EXTERNAL_CONNECTION_STATUSES = ["active", "revoked"] as const;
export type ExternalConnectionStatus = (typeof EXTERNAL_CONNECTION_STATUSES)[number];

/**
 * The stored connection, without its credential hash.
 *
 * The token hash is deliberately not part of this shape: it is a lookup key, never a response field or an audit
 * detail. `createdBy` is the authenticated user who created the connection (always the owner in this lane).
 */
export interface ExternalConnectionRecord {
  id: string;
  orgId: string;
  userId: string;
  label: string;
  status: ExternalConnectionStatus;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface ExternalConnectionWithGrants extends ExternalConnectionRecord {
  grants: string[];
}

/** Outcome of a revocation attempt: `won` is true only for the call that wrote `revokedAt`. */
export interface ExternalConnectionRevokeResult {
  record: ExternalConnectionRecord;
  won: boolean;
}

/**
 * A resolved MCP caller. The `run` is the connection's stable `external_call` session row; the capability seam
 * receives this position and reads the stored snapshot through A1's authority check.
 */
export interface ResolvedExternalConnection extends ExternalConnectionWithGrants {
  run: CapabilityRun;
}

export interface CreateExternalConnectionInput {
  orgId: string;
  userId: string;
  label: string;
  expiresAt?: Date | null;
  grants?: readonly string[];
}

export interface ReplaceExternalConnectionGrantsInput {
  orgId: string;
  userId: string;
  connectionId: string;
  grants: readonly string[];
}

/** The server-side current-permission read for a user, matching the B1 live-revocation source. */
export type ExternalConnectionCurrentPermissions = (
  orgId: string,
  actor: CapabilityActor,
) => Promise<readonly string[]>;

export type ExternalConnectionAuditAction =
  | "external_connection.created"
  | "external_connection.revoked"
  | "external_connection.grants_updated";

export interface ExternalConnectionAuditEvent {
  orgId: string;
  action: ExternalConnectionAuditAction;
  actorId: string;
  connectionId: string;
  label: string;
  grants?: readonly string[];
  expiresAt?: Date | null;
  requestId?: string;
}

export type ExternalConnectionAudit = (event: ExternalConnectionAuditEvent) => Promise<void> | void;
