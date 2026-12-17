import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/** Stable cursor collection kind for the merged Nango catalog + stored connection list. */
export const OAUTH_CONNECTIONS_CURSOR_KIND = "integrations.oauth-connections";
const OAUTH_CONNECTIONS_SORT = "displayName:asc,integrationId:asc";

/** Self-contained keyset position: display name (or id when unnamed), then the unique integration id. */
export type OAuthConnectionsCursorPosition = readonly [sortName: string, integrationId: string];

export function oauthConnectionsFingerprint(orgId: string): string {
  return pageCursorFingerprint({ filters: { orgId }, sort: OAUTH_CONNECTIONS_SORT });
}

export function assertOAuthConnectionsCursorPosition(
  raw: readonly unknown[],
): OAuthConnectionsCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    raw[0].length > 512 ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 256
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function integrationsCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

export function lazyIntegrationsCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
