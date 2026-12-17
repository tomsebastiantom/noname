import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type PageBuilderOptions,
  pageFromRows,
} from "../../../kernel/http/pagination";
import {
  assertEvidenceCursorPosition,
  evidenceCursorCodec,
  PLATFORM_AUDIT_CURSOR_KIND,
  platformAuditFingerprint,
} from "../../evidence/pagination";
import type { EvidenceAuditEvent, EvidenceService } from "../../evidence/ports";
import {
  CREDENTIAL_ACTION_VALUES,
  CREDENTIAL_ACTIONS,
  CREDENTIAL_SUBJECT_TYPE,
  type CredentialEventInput,
} from "./actions";

export type CredentialGrant = {
  accountId: string;
  role: string;
};

export type ReconcileInput = {
  /** Grants that exist in the IdP right now. */
  liveGrants: CredentialGrant[];
  /** Grants our stream says were granted and not revoked. */
  recordedGrants: CredentialGrant[];
};

export type ReconcileReport = {
  live: number;
  recorded: number;
  /** In the IdP, never recorded — a console change, or provisioning that did not emit. */
  unrecorded: CredentialGrant[];
  /** Recorded as granted, no longer in the IdP — a revocation nobody recorded. */
  stale: CredentialGrant[];
  clean: boolean;
};

export type CredentialReconcileEntry = {
  kind: "unrecorded" | "stale";
  grant: CredentialGrant;
};

export type ReconcilePageReport = {
  items: CredentialReconcileEntry[];
  nextCursor: string | null;
  live: number;
  recorded: number;
  clean: boolean;
};

const key = (grant: CredentialGrant) => `${grant.accountId}\u0000${grant.role}`;

/** Pure so the interesting part is testable without ZITADEL or Postgres. */
export function reconcileGrants(input: ReconcileInput): ReconcileReport {
  const live = new Map(input.liveGrants.map((grant) => [key(grant), grant]));
  const recorded = new Map(input.recordedGrants.map((grant) => [key(grant), grant]));

  const unrecorded = [...live.entries()]
    .filter(([mapKey]) => !recorded.has(mapKey))
    .map(([, grant]) => grant);
  const stale = [...recorded.entries()]
    .filter(([mapKey]) => !live.has(mapKey))
    .map(([, grant]) => grant);

  return {
    live: live.size,
    recorded: recorded.size,
    unrecorded,
    stale,
    // "Clean" must mean both directions agree. A missing stream entry is drift, not a gap to be assumed benign.
    clean: unrecorded.length === 0 && stale.length === 0,
  };
}

const RECONCILE_KIND_RANK = { unrecorded: "0", stale: "1" } as const;

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareReconcilePositions(left: readonly string[], right: readonly string[]): number {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const compared = compareText(left[i] ?? "", right[i] ?? "");
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/**
 * One bounded cursor page of the drift between the two complete grant sets.
 *
 * The comparison itself reads both authoritative sides completely, so the counts and `clean` are
 * facts about the whole set, not about the visible slice. Only drift entries are streamed in
 * `items`, in the deterministic `kind, accountId, role` order.
 */
export function reconcileGrantsPage(
  input: ReconcileInput,
  page: { limit: number; position: readonly string[] | null },
  options: PageBuilderOptions,
): ReconcilePageReport {
  const report = reconcileGrants(input);
  const entries: CredentialReconcileEntry[] = [
    ...report.unrecorded.map((grant) => ({ kind: "unrecorded" as const, grant })),
    ...report.stale.map((grant) => ({ kind: "stale" as const, grant })),
  ];
  const positionOf = (entry: CredentialReconcileEntry) =>
    [RECONCILE_KIND_RANK[entry.kind], entry.grant.accountId, entry.grant.role] as const;
  entries.sort((left, right) => compareReconcilePositions(positionOf(left), positionOf(right)));
  const after =
    page.position === null
      ? entries
      : entries.filter((entry) => compareReconcilePositions(positionOf(entry), page.position!) > 0);
  const built = pageFromRows(after.slice(0, page.limit + 1), page.limit, positionOf, options);
  return {
    ...built,
    live: report.live,
    recorded: report.recorded,
    clean: report.clean,
  };
}

function platformOrgId(): string {
  const orgId = process.env.PLATFORM_ORG_ID?.trim();
  if (!orgId) {
    throw new ServiceUnavailableError(
      "PLATFORM_ORG_ID is not configured; credential events are platform-scoped",
    );
  }
  return orgId;
}

/**
 * Write one credential-lifecycle row.
 *
 * Fail closed: without `PLATFORM_ORG_ID` there is no correct scope, and writing the row under a tenant org would
 * put platform credential facts in a tenant's audit stream.
 */
export async function recordCredentialEvent(
  evidence: EvidenceService,
  input: CredentialEventInput,
): Promise<{ id: string }> {
  // A tenant-scoped credential (eval account) belongs to that tenant; everything else is platform scope.
  const orgId = input.orgId?.trim() || platformOrgId();
  const event = await evidence.audit({
    orgId,
    action: input.action,
    actorType: input.actorType,
    actorId: input.actorId,
    subjectType: CREDENTIAL_SUBJECT_TYPE,
    subjectId: input.accountId,
    ...(input.reason ? { reason: input.reason } : {}),
    metadata: {
      ...(input.accountName ? { accountName: input.accountName } : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.keyId ? { keyId: input.keyId } : {}),
    },
    // One row per (action, account, role) transition: a replayed provisioning run must not duplicate the fact.
    idempotencyKey: `${input.action}:${input.accountId}:${input.role ?? input.keyId ?? "account"}`,
  });
  return { id: event.id };
}

/** Grants our stream believes are active: `granted` rows whose (account, role) was never later revoked. */
export async function readRecordedGrants(
  evidence: EvidenceService,
  orgId = platformOrgId(),
  options: { cursorCodec?: CursorCodec } = {},
): Promise<CredentialGrant[]> {
  const query = {
    orgId,
    subjectType: CREDENTIAL_SUBJECT_TYPE,
  };
  const events: EvidenceAuditEvent[] = [];
  const seenCursors = new Set<string>();
  let position: ReturnType<typeof assertEvidenceCursorPosition> | null = null;
  // The audit log is a growing collection: read its factual cursor pages instead of a fixed
  // 1000-row window that would silently forget older grants and misclassify the recorded side.
  for (;;) {
    const page = await evidence.listAuditAcrossPage(query, { limit: 100, position });
    events.push(...page.items);
    if (!page.nextCursor) break;
    if (seenCursors.has(page.nextCursor)) {
      throw new ServiceUnavailableError("Credential audit cursor did not advance");
    }
    seenCursors.add(page.nextCursor);
    const codec = options.cursorCodec ?? evidenceCursorCodec();
    position = assertEvidenceCursorPosition(
      codec.decode(page.nextCursor, {
        kind: PLATFORM_AUDIT_CURSOR_KIND,
        fingerprint: platformAuditFingerprint(query),
      }),
    );
  }

  const active = new Map<string, CredentialGrant>();
  // Oldest first so a later `revoked` removes an earlier `granted`.
  for (const event of [...events].reverse()) {
    const accountId = event.subjectId;
    const role = typeof event.metadata?.role === "string" ? event.metadata.role : undefined;
    if (!accountId || !role) continue;
    const grant = { accountId, role };
    if (event.action === CREDENTIAL_ACTIONS.GRANTED) active.set(key(grant), grant);
    if (event.action === CREDENTIAL_ACTIONS.REVOKED) active.delete(key(grant));
  }
  return [...active.values()];
}

export { CREDENTIAL_ACTION_VALUES, CREDENTIAL_ACTIONS, CREDENTIAL_SUBJECT_TYPE };
