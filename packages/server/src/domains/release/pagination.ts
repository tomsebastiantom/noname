import {
  type CursorCodec,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings for the platform release collections.
 *
 * Releases are newest first with the uuid tie-breaker and carry the store's exact microsecond
 * timestamp literal. Environments and channels are ordered by their tenant-unique name with the
 * uuid tie-breaker. None of the three lists has domain filters.
 */
export const RELEASES_CURSOR_KIND = "releases.list";
export const RELEASE_ENVIRONMENTS_CURSOR_KIND = "releases.environments";
export const RELEASE_CHANNELS_CURSOR_KIND = "releases.channels";

export const RELEASES_SORT = "createdAt:desc,id:desc";
export const RELEASE_ENVIRONMENTS_SORT = "name:asc,id:asc";
export const RELEASE_CHANNELS_SORT = "channel:asc,id:asc";

export type ReleaseCursorPosition = readonly [createdAt: string, id: string];
export type ReleaseEnvironmentCursorPosition = readonly [name: string, id: string];
export type ReleaseChannelCursorPosition = readonly [channel: string, id: string];

export interface ReleaseListPage {
  limit: number;
  position: ReleaseCursorPosition | null;
}

export interface ReleaseEnvironmentListPage {
  limit: number;
  position: ReleaseEnvironmentCursorPosition | null;
}

export interface ReleaseChannelListPage {
  limit: number;
  position: ReleaseChannelCursorPosition | null;
}

export function releaseListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: RELEASES_SORT });
}

export function releaseEnvironmentListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: RELEASE_ENVIRONMENTS_SORT });
}

export function releaseChannelListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: RELEASE_CHANNELS_SORT });
}

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertReleaseCursorPosition(raw: readonly unknown[]): ReleaseCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !TIMESTAMP_CURSOR_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

function assertNamedIdPosition(
  raw: readonly unknown[],
  invalid: () => InvalidCursorError,
): readonly [string, string] {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw invalid();
  }
  return [raw[0], raw[1]] as const;
}

export function assertReleaseEnvironmentCursorPosition(
  raw: readonly unknown[],
): ReleaseEnvironmentCursorPosition {
  return assertNamedIdPosition(raw, () => new InvalidCursorError("malformed"));
}

export function assertReleaseChannelCursorPosition(
  raw: readonly unknown[],
): ReleaseChannelCursorPosition {
  return assertNamedIdPosition(raw, () => new InvalidCursorError("malformed"));
}

export function releaseCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
