import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * The edge schema response — the wire contract between `@noname/server` and `@noname/client`.
 *
 * **Why this package exists.** The client cannot import the server package (the dependency direction is
 * client → shared/documents/contracts, never → server), and `@noname/shared` deliberately excludes DTOs.
 * The response used to exist as two hand-written copies, one of which was applied with an unchecked
 * `as` cast in the client; adding a field on one side silently left the other stale. One zod source here,
 * a type inferred from it (`z.infer`), and both runtimes import the same thing.
 *
 * **Why zod and not codegen.** Both sides are TypeScript in one repo, and there is one client. `z.infer`
 * *is* the generation; an OpenAPI/codegen step would add a build artifact without buying type safety.
 * If the edge API ever grows a non-TypeScript consumer or becomes a public API, the same schema is what
 * `zod-to-openapi` would publish — codegen becomes an additive step, not a rewrite.
 *
 * **Why `layout`/`shell` are `unknown`.** They carry a json-render spec whose shape belongs to the
 * catalog, not to transport. Typing them here would duplicate the renderer's model in the transport
 * package; the top-level envelope is the contract, the payload is the domain's.
 */

export const layoutRenderAsSchema = z.enum(["standalone", "shell", "panel", "editor"]);

/** Which audience/binding produced this page (trusted server attribution; `null` for visitors). */
export const experienceAttributionSchema = z.object({
  audienceKey: z.string(),
  audienceDefinitionVersion: z.number(),
  bindingId: z.string(),
  bindingVersion: z.number(),
  decisionId: z.string(),
  pageKey: z.string(),
  locale: z.string().nullable(),
  schemaId: z.string(),
  variantId: z.string(),
});

/** Admin QA override (RFC-PREVIEW-001): the named audience that was previewed. */
export const experiencePreviewSchema = z.object({
  audienceKey: z.string(),
  /** The binding's variant, or null when the audience has no active binding for this page. */
  variantId: z.string().nullable(),
  pageKey: z.string(),
});

export const edgeDroppedSchema = z.object({
  component: z.string(),
  reason: z.literal("permission"),
});

/**
 * A canonicalization or missing-locale redirect the client must perform as a navigation. The schema API is
 * fetched by the SPA, so its HTTP response cannot itself be the page redirect; the declared destination is the
 * one instruction both the SPA and the bot SSR path honor.
 */
export const edgeRedirectSchema = z.object({
  to: z.string().min(1),
  status: z.union([z.literal(301), z.literal(302)]),
});
export type EdgeRedirect = z.infer<typeof edgeRedirectSchema>;

export const edgeSchemaResponseSchema = z.object({
  siteId: z.string(),
  layout: z.record(z.string(), z.unknown()).nullable(),
  templateName: z.string(),
  renderAs: layoutRenderAsSchema,
  shell: z.record(z.string(), z.unknown()).nullable(),
  shellRef: z.string().nullable(),
  flags: z.record(z.string(), z.unknown()),
  requestContext: z.object({
    pageKey: z.string(),
    locale: z.string().nullable(),
  }),
  experience: experienceAttributionSchema.nullable(),
  preview: experiencePreviewSchema.nullable(),
  /** `"preview"` when a signed preview session resolved the page from the preview environment. */
  previewMode: z.literal("preview").nullable(),
  /** Content entry merged into the layout for this URL (e.g. `product:uuid`). */
  contentRef: z.string().nullable(),
  /** Blocks the permission projection withheld for this session (decision 18 telemetry). */
  /**
   * Initial renderer state for list-driven layouts (SRV-C-03). Present only when the layout repeats over a collection the edge can resolve — today `/products` — and always
   * **bounded**: the storefront's own limit, never a whole catalogue.
   */
  state: z.record(z.string(), z.unknown()).nullable().optional(),
  /** Present when this URL must move before rendering; layout is null in that answer. */
  redirect: edgeRedirectSchema.nullable().optional(),
  dropped: z.array(edgeDroppedSchema),
});
// Strict: an added server field must fail here, not be silently stripped. A zod object strips unknown keys
// by default, so "the server grew a field" was invisible to the drift test (CON-06).

export type LayoutRenderAs = z.infer<typeof layoutRenderAsSchema>;
export type ExperienceAttribution = z.infer<typeof experienceAttributionSchema>;
export type ExperiencePreview = z.infer<typeof experiencePreviewSchema>;
export type EdgeSchemaResponse = z.infer<typeof edgeSchemaResponseSchema>;

/**
 * The signed **view context** (REVIEW-LINK-OPTIONS §11.1): what a page request is resolved *as*.
 *
 * It used to be three unrelated request inputs — `?locale=`, `?previewAudience=`, and a snapshot id passed
 * at mint — so an internal link dropped every axis at once. The cookie is now the context: one signed
 * envelope carries all of them, the edge reads it, and no URL parameter is required for the page to keep
 * resolving the same way. `live` is a real value, not "no session": "show me the live page in French, as
 * the VIP audience" is a question a reviewer asks.
 */
export const previewEnvironmentSchema = z.enum(["live", "preview"]);
export type PreviewEnvironment = z.infer<typeof previewEnvironmentSchema>;

/**
 * A creator-only preview of an unpublished page draft: the run, intended public path/locale and the
 * authoritative applied layout/content references. A page-draft session resolves these values from the
 * run server-side at mint; they are signed into the cookie, never taken from a public request query.
 * The edge applies the draft only at that path and locale.
 */
export const previewPageDraftSchema = z.object({
  /** The page-building run whose applied drafts this preview is allowed to render. */
  runId: z.string().trim().min(1).max(128),
  path: z.string().trim().min(1).max(2048),
  locale: z.string().trim().min(1).max(35),
  layoutRef: z.string().trim().min(1).max(128),
  contentRef: z.string().trim().min(1).max(512).nullable().default(null),
});
export type PreviewPageDraft = z.infer<typeof previewPageDraftSchema>;

/**
 * `GET /api/preview/session` — the active view context, or `{ active: false }`.
 *
 * The inactive answer carries nothing else on purpose: a stale cookie must not be able to describe a
 * context the server would not honour.
 */
export const previewSessionStateSchema = z.object({
  active: z.boolean(),
  orgId: z.string().optional(),
  environment: previewEnvironmentSchema.optional(),
  snapshotId: z.string().nullable().optional(),
  audienceKey: z.string().nullable().optional(),
  locale: z.string().nullable().optional(),
  /** The review share this context was derived from (a reviewer's link), or null for an editor preview. */
  shareId: z.string().nullable().optional(),
  /** The unpublished page draft this session previews, when it was minted from a page run. */
  pageDraft: previewPageDraftSchema.nullable().optional(),
  expiresAt: z.string().optional(),
});
export type PreviewSessionState = z.infer<typeof previewSessionStateSchema>;

/**
 * The body that mints a view context. Every axis is optional and omitted means "unchanged/empty", so the
 * toolbar can send the whole desired context in one request after any single selector moves.
 */
export const previewSessionInputSchema = z.object({
  environment: previewEnvironmentSchema.optional(),
  snapshotId: z.string().nullable().optional(),
  audienceKey: z.string().nullable().optional(),
  locale: z.string().nullable().optional(),
  pageDraft: previewPageDraftSchema.nullable().optional(),
});

/** `POST /api/preview/sessions` — minted and activated in one request. */
export const previewSessionMintedSchema = z.object({
  active: z.literal(true),
  expiresAt: z.string(),
});

/** `POST /api/preview/exit` — the cookie is gone; nothing else is claimed. */
export const previewSessionExitSchema = z.object({ active: z.literal(false) });

/**
 * A review share (PREVIEW-IMPLEMENTATION-PLAN P3): a link a reviewer can open without the editor's session.
 *
 * `state` is **derived server-side** from the stored record every time it is read (`revoked` and `expired`
 * outrank the stored decision), because a stored "approved" that outlives its link is exactly the lie this
 * feature exists to prevent.
 */
export const reviewShareStateSchema = z.enum([
  "pending",
  "approved",
  "changes_requested",
  "revoked",
  "expired",
]);
export type ReviewShareState = z.infer<typeof reviewShareStateSchema>;

export const reviewShareDecisionSchema = z.enum(["approved", "changes_requested"]);
export type ReviewShareDecision = z.infer<typeof reviewShareDecisionSchema>;

export const reviewShareCreateInputSchema = z.object({
  /** The changeset the approval binds to. Required: an approval with nothing to bind to is not an approval. */
  snapshotId: z.string().min(1),
  audienceKey: z.string().nullable().optional(),
  locale: z.string().nullable().optional(),
  /** Storefront path the reviewer opens, e.g. `/`. Never a full URL: the link stays same-origin. */
  path: z.string().optional(),
  expiresInDays: z.number().int().min(1).max(90).optional(),
});

export const reviewShareCreatedSchema = z.object({
  shareId: z.string(),
  /**
   * Server-relative path of the review link. The editor prefixes the origin: the server behind a proxy
   * cannot know the public host, and a link built from `Host` is a link an attacker can re-point.
   */
  path: z.string(),
  expiresAt: z.string(),
});
export type ReviewShareCreated = z.infer<typeof reviewShareCreatedSchema>;

export const reviewShareStatusSchema = z.object({
  shareId: z.string(),
  state: reviewShareStateSchema,
  /** The snapshot changed after the approval: the approval no longer describes what is published to preview. */
  stale: z.boolean(),
  expiresAt: z.string(),
  snapshotId: z.string().nullable(),
  audienceKey: z.string().nullable(),
  locale: z.string().nullable(),
  decision: reviewShareDecisionSchema.nullable(),
  decidedAt: z.string().nullable(),
});
export type ReviewShareStatus = z.infer<typeof reviewShareStatusSchema>;

/** The body of both the JSON approval call and the review page's HTML form. */
export const reviewShareApprovalInputSchema = z.object({ decision: reviewShareDecisionSchema });

/**
 * Per-section comments on a changeset (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * A comment is anchored to the **changeset** it was written about and to the json-render element under
 * review, not to a document id: a preview publish upserts rows and a new changeset creates new row ids, so
 * a document id would dangle on the first republish. The element is the stable thing a reviewer points at.
 *
 * `orphaned` and `carriedFromSnapshotId` are derived by the server when the thread is read for a changeset:
 * a comment follows the page into a newer changeset while its element still exists, and is reported as
 * orphaned (keeping `elementPath` as the last known location) when it does not. Neither field is ever
 * written by a client.
 */
export const previewCommentAuthorKindSchema = z.enum(["member", "reviewer"]);
export type PreviewCommentAuthorKind = z.infer<typeof previewCommentAuthorKindSchema>;

export const previewCommentDtoSchema = z.object({
  id: z.string(),
  /** The changeset the comment was written against (not necessarily the one it is read for). */
  snapshotId: z.string(),
  /**
   * `layout` template name the section belongs to; the **empty string** is a changeset-level note (the
   * reviewer's general remark on the version, not on one element).
   */
  pageKey: z.string(),
  /** json-render element key, or null for a changeset-level note. */
  elementId: z.string().nullable(),
  /** Human-readable anchor captured at write time; the "last known path" an orphan keeps. */
  elementPath: z.string().nullable(),
  locale: z.string().nullable(),
  body: z.string(),
  authorKind: previewCommentAuthorKindSchema,
  /** A user id for a member; `share:<shareId>` for a reviewer. Server-derived, never client-supplied. */
  authorId: z.string(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  /** The element is not in the changeset this list was requested for: rendered as an orphan. */
  orphaned: z.boolean(),
  /** Set when the comment was written against an earlier changeset and still anchors in this one. */
  carriedFromSnapshotId: z.string().nullable(),
});
export type PreviewCommentDto = z.infer<typeof previewCommentDtoSchema>;

export const previewCommentListSchema = z.object({
  snapshotId: z.string(),
  ...cursorPageSchema(previewCommentDtoSchema).shape,
});
export type PreviewCommentList = z.infer<typeof previewCommentListSchema>;

export const previewCommentListQuerySchema = z.strictObject({
  snapshotId: z.string().min(1),
  pageKey: z.string().max(200).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

export const previewCommentInputSchema = z.object({
  snapshotId: z.string().min(1),
  pageKey: z.string().trim().min(1).max(200),
  elementId: z.string().trim().max(200).nullable().optional(),
  locale: z.string().trim().max(35).nullable().optional(),
  body: z.string().trim().min(1).max(4000),
});
export type PreviewCommentInput = z.infer<typeof previewCommentInputSchema>;

/**
 * The promote decision's body.
 *
 * `acknowledge` is the **one** acknowledgement flag: a promotion whose trace reports blockers is refused
 * unless the caller acknowledges them, and acknowledging does not make the blockers disappear — the trace
 * keeps showing them, and the audit row records that they were accepted.
 */
export const previewPromoteSnapshotInputSchema = z.object({
  acknowledge: z.boolean().optional(),
});
export type PreviewPromoteSnapshotInput = z.infer<typeof previewPromoteSnapshotInputSchema>;

/** Resolving is an agency action; the reviewer's token never reaches this route. */
export const previewCommentResolveInputSchema = z.object({ resolved: z.boolean() });

/**
 * What a reviewer may send through their share token.
 *
 * Deliberately narrower than the editor's body: no `snapshotId` (the signed token names it), no `pageKey`
 * (a reviewer writes a note on the version, not on a layout element), and no author fields — the row's
 * identity is the share, and accepting an author from the request would let a link claim any name.
 */
export const previewCommentReviewerInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});
export type PreviewCommentReviewerInput = z.infer<typeof previewCommentReviewerInputSchema>;

/**
 * The decision trace (PREVIEW-IMPLEMENTATION-PLAN P5, replacing impersonation).
 *
 * It answers "why is this changeset reviewable / promotable" from durable facts — the changeset, every
 * share issued against it, the canonical fingerprint it was approved at, and the open comments — instead
 * of re-running the promotion as somebody. `blockers` is the refusal reason a promotion would hit; an empty
 * list is the only state in which a promote guard may proceed without an acknowledgement.
 */
export const previewTraceStepSchema = z.object({
  at: z.string(),
  kind: z.enum([
    "changeset_created",
    "share_issued",
    "share_viewed",
    "approved",
    "changes_requested",
    "share_revoked",
    "comment_added",
    "comment_resolved",
    "changeset_promoted",
  ]),
  /** Who the step belongs to, in readable form. Server-derived; "unattributed" where nothing records it. */
  actor: z.string(),
  detail: z.string().nullable(),
});
export type PreviewTraceStep = z.infer<typeof previewTraceStepSchema>;

export const previewTraceReviewSchema = z.object({
  shareId: z.string(),
  state: reviewShareStateSchema,
  decision: reviewShareDecisionSchema.nullable(),
  decidedAt: z.string().nullable(),
  stale: z.boolean(),
  /** The member who issued the link (`review_share.createdBy`), not the anonymous reviewer. */
  issuedBy: z.string(),
  audienceKey: z.string().nullable(),
  locale: z.string().nullable(),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
  lastViewedAt: z.string().nullable(),
});
export type PreviewTraceReview = z.infer<typeof previewTraceReviewSchema>;

export const previewTraceBlockerSchema = z.object({
  code: z.enum([
    "no_approval",
    "changes_requested",
    "stale_approval",
    "changeset_closed",
    "fingerprint_truncated",
  ]),
  message: z.string(),
});
export type PreviewTraceBlocker = z.infer<typeof previewTraceBlockerSchema>;

export const previewDecisionTraceSchema = z.object({
  changeset: z.object({
    id: z.string(),
    label: z.string(),
    state: z.enum(["open", "promoted", "discarded"]),
    createdBy: z.string(),
    createdAt: z.string(),
    promotedAt: z.string().nullable(),
  }),
  revision: z.object({
    /** Whatever fingerprint the governing approval was taken at, if any. */
    approvedFingerprint: z.string().nullable(),
    /** The fingerprint of the changeset as it stands now. */
    currentFingerprint: z.string(),
    matches: z.boolean(),
  }),
  /** The newest non-revoked decision for this changeset, or null when nobody has decided yet. */
  verdict: z
    .object({
      shareId: z.string(),
      state: reviewShareStateSchema,
      decision: reviewShareDecisionSchema.nullable(),
      decidedAt: z.string().nullable(),
      stale: z.boolean(),
      issuedBy: z.string(),
    })
    .nullable(),
  reviews: z.array(previewTraceReviewSchema),
  promotion: z.object({
    allowed: z.boolean(),
    blockers: z.array(previewTraceBlockerSchema),
    promotedAt: z.string().nullable(),
  }),
  /**
   * Thread totals for the **whole changeset**, not one page: `open`/`resolved` count every thread the
   * changeset's pages carry (including threads carried forward from earlier changesets), and `carried` says
   * how many of them were written on an earlier changeset. The editor's per-page panel counts its own page
   * and says so; the two numbers answer different questions and are labelled as such.
   */
  comments: z.object({ open: z.number(), resolved: z.number(), carried: z.number() }),
  /** Chronological, readable: what happened, when, and who it can be attributed to. */
  timeline: z.array(previewTraceStepSchema),
});
export type PreviewDecisionTrace = z.infer<typeof previewDecisionTraceSchema>;

/**
 * The preview routes as descriptors (CON-03), and the concrete paths the client is allowed to spell.
 *
 * `entry` is deliberately not in the table: it answers HTML (a browser navigation), not JSON, and the
 * reviewer's link is the one URL in this family that must never be fetched by the app.
 */
export const previewRouteTable = {
  session: { method: "GET", path: "/api/preview/session", response: previewSessionStateSchema },
  sessions: { method: "POST", path: "/api/preview/sessions", response: previewSessionMintedSchema },
  exit: { method: "POST", path: "/api/preview/exit", response: previewSessionExitSchema },
  createShare: {
    method: "POST",
    path: "/api/preview/shares",
    response: reviewShareCreatedSchema,
  },
  shareStatus: {
    method: "GET",
    path: "/api/preview/share/:token/status",
    response: reviewShareStatusSchema,
  },
  shareApproval: {
    method: "POST",
    path: "/api/preview/share/:token/approval",
    response: reviewShareStatusSchema,
  },
  shareRevoke: {
    method: "POST",
    path: "/api/preview/share/:token/revoke",
    response: reviewShareStatusSchema,
  },
  /** Reviewer-scoped comment write: authorized by the share token and its live row, like the approval. */
  shareComment: {
    method: "POST",
    path: "/api/preview/share/:token/comments",
    response: previewCommentDtoSchema,
  },
  comments: {
    method: "GET",
    path: "/api/preview/comments",
    query: previewCommentListQuerySchema,
    response: previewCommentListSchema,
  },
  commentCreate: {
    method: "POST",
    path: "/api/preview/comments",
    response: previewCommentDtoSchema,
  },
  commentResolve: {
    method: "POST",
    path: "/api/preview/comments/:id/resolve",
    response: previewCommentDtoSchema,
  },
  trace: {
    method: "GET",
    path: "/api/preview/changesets/:id/trace",
    response: previewDecisionTraceSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

export const previewRoutes = {
  session: previewRouteTable.session.path,
  sessions: previewRouteTable.sessions.path,
  exit: previewRouteTable.exit.path,
  createShare: previewRouteTable.createShare.path,
  shareStatus: (token: string) => `/api/preview/share/${encodeURIComponent(token)}/status`,
  shareApproval: (token: string) => `/api/preview/share/${encodeURIComponent(token)}/approval`,
  shareRevoke: (token: string) => `/api/preview/share/${encodeURIComponent(token)}/revoke`,
  /** The reviewer's browser link. Same-origin path; the editor prefixes its own origin. */
  shareEntry: (token: string) => `/api/preview/share/${encodeURIComponent(token)}`,
  /** The reviewer's comment write, posted by the review page's plain form. */
  shareComment: (token: string) => `/api/preview/share/${encodeURIComponent(token)}/comments`,
  /** The thread for one changeset's page, already annotated with `orphaned`/carry-forward state. */
  comments: (snapshotId: string, pageKey: string) =>
    `${previewRouteTable.comments.path}?snapshotId=${encodeURIComponent(snapshotId)}&pageKey=${encodeURIComponent(pageKey)}`,
  commentCreate: previewRouteTable.commentCreate.path,
  commentResolve: (id: string) => `/api/preview/comments/${encodeURIComponent(id)}/resolve`,
  trace: (snapshotId: string) => `/api/preview/changesets/${encodeURIComponent(snapshotId)}/trace`,
} as const;

/** Tenant-aware page-schema endpoint: `/api/edge/schema/:siteId?<query>`. */
export const EDGE_SCHEMA_PATH = "/api/edge/schema";
export function edgeSchemaPath(siteId: string, query: string): string {
  return `${EDGE_SCHEMA_PATH}/${encodeURIComponent(siteId)}?${query}`;
}

/** Personalization render acknowledgement posted after a page decision. */
export const EDGE_EXPERIENCE_RENDERED_PATH = "/api/edge/experience/rendered";

/**
 * The same envelope with unknown keys **rejected** (CON-06).
 *
 * Test-only on purpose: the finding's "do not" is explicit — a strict production schema parses real client responses, so
 * the next field the server adds would break a page. A test asserting the serialized producer output against this variant
 * gives the drift test its missing direction (producer → contract) without putting strictness in production.
 */
export const strictEdgeSchemaResponseSchema = edgeSchemaResponseSchema.strict();

/**
 * The shallow shape of a json-render layout spec, for the projection's output (CON-06).
 *
 * Deliberately shallow: `elements` stays `unknown` per element because the payload belongs to the catalogue (see the module
 * docblock). What this asserts is that a projected spec is still a spec — a string root and an element map — which is the
 * shape the client's renderer requires and which nothing validated before.
 */
export const layoutSpecSchema = z.object({
  root: z.string().min(1),
  elements: z.record(z.string(), z.unknown()),
});
