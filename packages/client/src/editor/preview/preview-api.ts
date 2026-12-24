import {
  audienceDefinitionsPageSchema,
  audienceRoutes,
  type contentSnapshotDtoSchema,
  documentSnapshotRouteTable,
  snapshotsDtoSchema,
  tenantSettingsDtoSchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import {
  previewRoutes,
  previewSessionStateSchema,
  reviewShareCreatedSchema,
  reviewShareStatusSchema,
} from "@noname/contracts/edge";
import type { z } from "zod";
import { savePreviewSession } from "../../data/preview-session";
import { apiFetchDataParsed, apiFetchVoid } from "../../lib/api";
import { buildPageUrl } from "../../lib/pagination";
import type { PreviewAxes } from "./preview-context";

/**
 * The preview toolbar's transport.
 *
 * Every read parses through `@noname/contracts` (CON-01): the edge contract for the preview endpoints, the
 * existing documents/audiences contracts for the axes' option lists. Every path comes from a contract's
 * route table — the client must not spell `/api/...` (the `check:contracts` path-literal ratchet).
 */

export type PreviewSessionState = z.infer<typeof previewSessionStateSchema>;
export type ReviewShareCreated = z.infer<typeof reviewShareCreatedSchema>;
export type ReviewShareStatus = z.infer<typeof reviewShareStatusSchema>;
export type Snapshot = z.infer<typeof contentSnapshotDtoSchema>;

/** The active view context. An empty cookie answers `{ active: false }`; that is a valid state, not an error. */
export async function loadPreviewSession(): Promise<PreviewSessionState> {
  return apiFetchDataParsed(previewRoutes.session, previewSessionStateSchema);
}

/** Mint and activate the whole context in one request; the caller reloads so the page resolves with it. */
export async function savePreviewAxes(axes: PreviewAxes): Promise<void> {
  await savePreviewSession(axes);
}

export async function exitPreview(): Promise<void> {
  await apiFetchVoid(previewRoutes.exit, { method: "POST" });
}

/**
 * Tenant locales for the locale selector. A caller without settings access gets an empty list, not an error.
 *
 * An unconfigured tenant (`defaultLocale: null`) has no explicit site default; the selector still needs
 * a string, so it falls back to the first enabled locale (or empty). This is a display-only default:
 * the server still refuses to serve a site whose tenant has no explicit default.
 */
export async function loadLocaleOptions(): Promise<{
  locales: string[];
  defaultLocale: string;
}> {
  const settings = await apiFetchDataParsed(
    tenantSettingsRouteTable.tenantSettings.path,
    tenantSettingsDtoSchema,
  );
  return {
    locales: settings.locales,
    defaultLocale: settings.defaultLocale ?? settings.locales[0] ?? "",
  };
}

/** Audience keys the caller may preview. The server authorizes the axis; this only fills the menu. */
export async function loadAudienceKeys(): Promise<string[]> {
  const definitions = await apiFetchDataParsed(
    audienceRoutes.definitions,
    audienceDefinitionsPageSchema,
  );
  return definitions.items.map((definition) => definition.key);
}

/** Open changesets, newest first. Sharing requires one: an approval has to bind to a changeset. */
export async function loadOpenSnapshots(): Promise<Snapshot[]> {
  const body = await apiFetchDataParsed(
    buildPageUrl(documentSnapshotRouteTable.snapshots.path, { limit: 200 }),
    snapshotsDtoSchema,
  );
  return body.items;
}

export async function createReviewShare(input: {
  snapshotId: string;
  audienceKey: string | null;
  locale: string | null;
  path: string;
}): Promise<ReviewShareCreated> {
  return apiFetchDataParsed(previewRoutes.createShare, reviewShareCreatedSchema, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function loadReviewShareStatus(token: string): Promise<ReviewShareStatus> {
  return apiFetchDataParsed(previewRoutes.shareStatus(token), reviewShareStatusSchema);
}

/**
 * Revoke a link. Editor-side and bearer-authenticated: the server checks `content:draft_write` and that the
 * share belongs to the caller's tenant, then answers the derived state (`state: "revoked"`).
 */
export async function revokeReviewShare(token: string): Promise<ReviewShareStatus> {
  return apiFetchDataParsed(previewRoutes.shareRevoke(token), reviewShareStatusSchema, {
    method: "POST",
  });
}
