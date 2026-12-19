import type { RunRefRow } from "./schema";
import type { RunAuthorityInput } from "./types";

/**
 * The shared depth cap. It mirrors the workflow engine's existing nested-workflow guard
 * (`MAX_SUB_WORKFLOW_DEPTH = 5`), so adopting the shared tree does not change how deep an existing
 * chain may be. A narrower call (for example `callAgent`, whose default is 1) passes its own
 * `maxDepth` when creating the child run.
 *
 * Keep in sync with `MAX_SUB_WORKFLOW_DEPTH` in `domains/workflows/service.ts`; it is intentionally
 * not imported here so the shared run tree does not depend on the workflow domain.
 */
export const DEFAULT_MAX_RUN_DEPTH = 5;

export type AuthorityFailureReason = "parent_snapshot_missing" | "root_grant_missing";

export type DeriveEffectiveCapabilitiesInput = Omit<RunAuthorityInput, "grantCapabilities"> & {
  /**
   * The parent's snapshotted ceiling. Omit for a root run; pass `null` when a parent exists but
   * has no snapshot (old run / backfill), which must fail closed rather than widen.
   */
  parentCapabilities?: readonly string[] | null;
  /** The root grant ceiling (connection grant, agent catalogue, workflow allowlist). Root only. */
  grantCapabilities?: readonly string[];
};

export type DeriveEffectiveCapabilitiesResult =
  | { ok: true; capabilities: string[] }
  | { ok: false; reason: AuthorityFailureReason };

/**
 * Effective capability ceiling = grant or parent snapshot ∩ child catalogue ∩ user permissions ∩
 * channel exposure.
 *
 * The function only ever subtracts: every returned name must already be in the parent snapshot (or
 * root grant), so a child catalogue or a prompt cannot add a capability. A capability whose
 * required permission is unknown is excluded rather than trusted. The result is sorted and
 * de-duplicated so the stored snapshot is stable and comparable.
 */
export function deriveEffectiveCapabilities(
  input: DeriveEffectiveCapabilitiesInput,
): DeriveEffectiveCapabilitiesResult {
  const hasParent = input.parentCapabilities !== undefined;
  let base: readonly string[];
  if (hasParent) {
    if (input.parentCapabilities === null) return { ok: false, reason: "parent_snapshot_missing" };
    base = input.parentCapabilities ?? [];
  } else {
    if (input.grantCapabilities === undefined) return { ok: false, reason: "root_grant_missing" };
    base = input.grantCapabilities;
  }

  const catalogue = new Set(input.catalogueCapabilities);
  const channel = new Set(input.channelCapabilities);
  const permissions = new Set(input.userPermissions);
  const effective = new Set<string>();
  for (const capability of base) {
    if (!catalogue.has(capability) || !channel.has(capability)) continue;
    const required = input.permissionOf(capability);
    if (!required || !permissions.has(required)) continue;
    effective.add(capability);
  }
  return { ok: true, capabilities: [...effective].sort() };
}

/** Whether a capability is in a run's snapshotted ceiling. A missing snapshot is never a match. */
export function runSnapshotAllows(
  run: Pick<RunRefRow, "effectiveCaps">,
  capability: string,
): boolean {
  return run.effectiveCaps?.includes(capability) ?? false;
}

export type LiveRevocationCheckInput = {
  orgId: string;
  runId: string;
  capability: string;
  run: RunRefRow;
};

export type LiveRevocationCheck = (input: LiveRevocationCheckInput) => Promise<boolean>;
