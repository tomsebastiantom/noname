import {
  type CursorCodec,
  type CursorPosition,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../../kernel/http/pagination";

/** Cursor binding for the platform credential drift page. */
export const CREDENTIAL_RECONCILE_CURSOR_KIND = "platform.credentials.reconcile";
export const CREDENTIAL_RECONCILE_SORT = "kind:asc,accountId:asc,role:asc";

export function credentialReconcileFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: CREDENTIAL_RECONCILE_SORT });
}

/** A fresh deployment codec for one platform-access consumer; tests inject a fixed-key codec. */
export function credentialReconcileCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}

/**
 * Decoded position: `[kindRank, accountId, role]`. The rank is the sort's kind component
 * ("0" unrecorded, "1" stale), not a display label; the pair after it is the grant identity.
 */
export function assertCredentialReconcileCursorPosition(
  raw: CursorPosition,
): readonly [kindRank: string, accountId: string, role: string] {
  if (
    raw.length !== 3 ||
    (raw[0] !== "0" && raw[0] !== "1") ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 1024 ||
    typeof raw[2] !== "string" ||
    raw[2].length === 0 ||
    raw[2].length > 1024
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1], raw[2]];
}
