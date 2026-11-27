export type LayoutRenderAs = "standalone" | "shell" | "panel" | "editor";

export interface ExperienceAttribution {
  audienceKey: string;
  audienceDefinitionVersion: number;
  bindingId: string;
  bindingVersion: number;
  decisionId: string;
  pageKey: string;
  locale: string | null;
  schemaId: string;
  variantId: string;
}

/**
 * Admin QA override (RFC-PREVIEW-001): the response renders one named audience's experience variant
 * instead of the visitor's own. Authorized at the route; never written to the attribution ledger.
 */
export interface ExperiencePreview {
  audienceKey: string;
  /** The binding's variant, or null when the audience has no active binding for this page (default is rendered). */
  variantId: string | null;
  pageKey: string;
}

export interface EdgeSchemaResponse {
  siteId: string;
  layout: Record<string, unknown> | null;
  /** Resolved layout template key (e.g. home) — for visual editor save target. */
  templateName: string;
  renderAs: LayoutRenderAs;
  shell: Record<string, unknown> | null;
  shellRef: string | null;
  flags: Record<string, unknown>;
  requestContext: { pageKey: string; locale: string | null };
  experience: ExperienceAttribution | null;
  /** Set only for an authorized admin preview; `null` on every visitor request. */
  preview: ExperiencePreview | null;
  /** `"preview"` when the page resolved the preview environment; `null` for visitors. */
  previewMode: "preview" | null;
  /** Content entry merged into layout for this URL (e.g. product:uuid). */
  contentRef: string | null;
  /** Blocks the permission projection withheld for this session (decision 18 telemetry). */
  dropped: { component: string; reason: "permission" }[];
}

export interface GetSchemaOptions {
  template?: string;
  url?: string;
  contentRef?: string | null;
  locale?: string;
  /** Set only from the signed worker identity header verified by the server. */
  verifiedUserId?: string | null;
  /** Non-authoritative rollout key for anonymous percentage evaluation only. */
  sessionId?: string | null;
  /** Storefront visual editor — returns page layout + visual_editor shell. */
  edit?: boolean;
  /**
   * Signed preview session (PREVIEW-IMPLEMENTATION-PLAN P1–P2): resolve layout and content from the
   * `preview` environment, optionally inside one snapshot. Set only by the route after verifying the
   * session cookie; never from a query parameter a visitor can invent.
   */
  previewEnvironment?: "preview";
  previewSnapshotId?: string | null;
  /**
   * The caller's granted permissions (RFC decision 1). When present, the resolved layout and shell are projected so the
   * response only contains what this session may see (`null` layout → the no-access template). Omitted only by callers
   * that deliberately want the unprojected document (tests, editor authoring).
   */
  permissions?: ReadonlySet<string>;
  /**
   * Admin QA override (RFC-PREVIEW-001). The route authorizes the caller before setting this; the service
   * resolves that audience's active binding without membership, creates no experience decision and emits no
   * `experience.served` event. Ignored when `edit` is true.
   */
  preview?: { audienceKey: string } | null;
}

export interface EdgeService {
  getSchema(siteId: string, options?: GetSchemaOptions): Promise<EdgeSchemaResponse>;
  recordExperienceRendered(
    siteId: string,
    verifiedUserId: string,
    sessionId: string,
    decisionId: string,
  ): Promise<boolean>;
}
