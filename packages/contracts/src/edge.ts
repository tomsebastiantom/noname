import { z } from "zod";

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
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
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
} as const;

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
