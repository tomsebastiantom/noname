import { listProjectAuthorizations } from "../../../kernel/auth/zitadel/authorizations";
import type { CursorCodec } from "../../../kernel/http/pagination";
import type { EvidenceService } from "../../evidence/ports";
import type { CredentialEventInput } from "./actions";
import { createPlatformAccessRoutes } from "./http/api";
import {
  CREDENTIAL_RECONCILE_CURSOR_KIND,
  credentialReconcileCursorCodec,
  credentialReconcileFingerprint,
} from "./pagination";
import {
  type CredentialGrant,
  readRecordedGrants,
  reconcileGrantsPage,
  recordCredentialEvent,
} from "./service";

export type { CredentialEventInput } from "./actions";
export { CREDENTIAL_ACTIONS, CREDENTIAL_SUBJECT_TYPE } from "./actions";
export { reconcileGrants, recordCredentialEvent } from "./service";

/** The platform project's live grants, read from ZITADEL. */
async function livePlatformGrants(): Promise<CredentialGrant[]> {
  const orgId = process.env.PLATFORM_ORG_ID?.trim();
  const projectId = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (!orgId || !projectId) return [];

  const rows = await listProjectAuthorizations(orgId, projectId);
  const grants: CredentialGrant[] = [];
  for (const row of rows) {
    const accountId = row.user?.id?.trim();
    if (!accountId) continue;
    for (const role of row.roles ?? []) {
      const key = role.key?.trim();
      if (key) grants.push({ accountId, role: key });
    }
  }
  return grants;
}

export function createPlatformAccessDomain(deps: {
  evidence: EvidenceService;
  cursorCodec?: CursorCodec;
}) {
  const record = (input: CredentialEventInput) => recordCredentialEvent(deps.evidence, input);
  const codec = deps.cursorCodec ?? credentialReconcileCursorCodec();

  return {
    record,
    reconcile: async (
      page: { limit: number; position: readonly string[] | null } = {
        limit: 50,
        position: null,
      },
    ) => {
      const [liveGrants, recordedGrants] = await Promise.all([
        livePlatformGrants(),
        readRecordedGrants(deps.evidence, undefined, { cursorCodec: codec }),
      ]);
      return reconcileGrantsPage({ liveGrants, recordedGrants }, page, {
        codec,
        kind: CREDENTIAL_RECONCILE_CURSOR_KIND,
        fingerprint: credentialReconcileFingerprint(),
      });
    },
    routes: createPlatformAccessRoutes({
      evidence: deps.evidence,
      record,
      liveGrants: livePlatformGrants,
      cursorCodec: codec,
    }),
  };
}
