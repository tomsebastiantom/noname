/**
 * The wire contract lives in `@noname/contracts` so the client and the server cannot drift.
 * Imported for local use here, and re-exported because this module is the domain's public surface for
 * the rest of the server.
 */
import type { EdgeSchemaResponse } from "@noname/contracts";
import type { PreviewPageDraft } from "@noname/contracts/edge";

export type {
  EdgeSchemaResponse,
  ExperienceAttribution,
  ExperiencePreview,
  LayoutRenderAs,
} from "@noname/contracts";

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
   * The signed preview session's unpublished page draft. Applied only to an editor request for the
   * planned path; never set from a public query parameter.
   */
  previewPageDraft?: PreviewPageDraft;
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
