import {
  type CursorCodec,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursors for the tenant audience-definition list. Definitions are ordered by their tenant-unique
 * key with the uuid tie-breaker; the list has no domain filters.
 */
export const AUDIENCE_DEFINITIONS_CURSOR_KIND = "audiences.definitions";
export const AUDIENCE_DEFINITIONS_SORT = "key:asc,id:asc";
export const AUDIENCE_VERSIONS_CURSOR_KIND = "audiences.versions";
export const AUDIENCE_BINDINGS_CURSOR_KIND = "audiences.experience-bindings";

export type AudienceDefinitionCursorPosition = readonly [key: string, id: string];

export interface AudienceDefinitionPage {
  limit: number;
  position: AudienceDefinitionCursorPosition | null;
}

/** Self-contained keyset positions: the tenant+definition-unique version number. */
export type AudienceVersionCursorPosition = readonly [version: number];
export interface AudienceVersionPage {
  limit: number;
  position: AudienceVersionCursorPosition | null;
}

export function audienceVersionListFingerprint(orgId: string, audienceKey: string): string {
  return pageCursorFingerprint({
    filters: { orgId, audienceKey },
    sort: "version:asc",
  });
}

export function assertAudienceVersionCursorPosition(
  raw: readonly unknown[],
): AudienceVersionCursorPosition {
  if (
    raw.length !== 1 ||
    typeof raw[0] !== "number" ||
    !Number.isInteger(raw[0]) ||
    raw[0] < 1
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0]] as const;
}

export function audienceBindingListFingerprint(orgId: string, audienceKey: string): string {
  return pageCursorFingerprint({
    filters: { orgId, audienceKey },
    sort: "version:asc",
  });
}

export function audienceCursorCodecForBindings(): CursorCodec {
  return lazyCursorCodecFromEnv();
}

export function audienceDefinitionListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: AUDIENCE_DEFINITIONS_SORT });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertAudienceDefinitionCursorPosition(
  raw: readonly unknown[],
): AudienceDefinitionCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function audienceCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
