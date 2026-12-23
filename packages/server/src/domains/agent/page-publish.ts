import { hasPermission, PERMISSIONS, type PermissionName, type WriteAudit } from "@noname/auth";
import { type AgentPagePublishResult, agentPageAddressSchema } from "@noname/contracts";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  RouteService,
} from "../../kernel/documents/ports";
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { canonicalRouteLocale, canonicalRoutePath } from "../documents";
import type { AgentDraftDTO } from "./draft/ports";
import type { AgentTaskDTO } from "./ports";

/** The draft fields both the readiness projection and the publisher need. */
export interface PageDraftLike {
  kind: string;
  status: string;
}

export type PageDraftSelection<T extends PageDraftLike> =
  | { ok: true; layout: T; content: T | null }
  | { ok: false; reason: string };

/**
 * Select the one layout and optional one content draft of a page. Rejected drafts are not part of the
 * page; any other draft kind means this run is not a page and cannot be published as one.
 */
export function selectAgentPageDrafts<T extends PageDraftLike>(
  drafts: readonly T[],
): PageDraftSelection<T> {
  const active = drafts.filter((draft) => draft.status !== "rejected");
  const layouts = active.filter((draft) => draft.kind === "layout");
  const contents = active.filter((draft) => draft.kind === "content");
  const other = active.filter((draft) => draft.kind !== "layout" && draft.kind !== "content");
  if (other.length > 0) {
    return { ok: false, reason: "Only layout and content drafts can be published as a page" };
  }
  if (layouts.length === 0) return { ok: false, reason: "The run has no layout draft to publish" };
  if (layouts.length > 1) {
    return {
      ok: false,
      reason: "The run has more than one layout draft; publish one page at a time",
    };
  }
  if (contents.length > 1) {
    return {
      ok: false,
      reason: "The run has more than one content draft; publish the page with one content draft",
    };
  }
  return { ok: true, layout: layouts[0] as T, content: contents[0] ?? null };
}

/**
 * The server-projected "this viewer can publish this page now" flag for the run review surface. It is
 * deliberately one rule with the publisher: the same page-address shape, draft selection, applied state
 * and human permissions. Route existence and the final canonical address are checked at publish time.
 */
export function canPublishAgentPage(input: {
  task: Pick<AgentTaskDTO, "status" | "input">;
  drafts: readonly PageDraftLike[];
  permissions: readonly PermissionName[];
  canReview: boolean;
  enabled: boolean;
}): boolean {
  if (!input.enabled || !input.canReview || input.task.status !== "completed") return false;
  if (!agentPageAddressSchema.safeParse(input.task.input.pageAddress).success) return false;
  const selection = selectAgentPageDrafts(input.drafts);
  if (!selection.ok) return false;
  if (selection.layout.status !== "applied") return false;
  if (selection.content && selection.content.status !== "applied") return false;
  const required = [
    PERMISSIONS.LAYOUT_PUBLISH,
    PERMISSIONS.PAGE_DRAFT_WRITE,
    ...(selection.content ? [PERMISSIONS.CONTENT_PUBLISH] : []),
  ];
  return required.every((permission) => hasPermission(input.permissions, permission));
}

/**
 * The server-projected "this viewer can open a private visual-editor preview" flag. Previewing loads the
 * applied layout/content working copies, so it needs the two draft permissions even when the page has no
 * content or the viewer cannot publish yet.
 */
export function canPreviewAgentPage(input: {
  task: Pick<AgentTaskDTO, "status" | "input">;
  drafts: readonly PageDraftLike[];
  permissions: readonly PermissionName[];
}): boolean {
  if (input.task.status !== "completed") return false;
  if (!agentPageAddressSchema.safeParse(input.task.input.pageAddress).success) return false;
  const selection = selectAgentPageDrafts(input.drafts);
  if (!selection.ok) return false;
  if (selection.layout.status !== "applied") return false;
  if (selection.content && selection.content.status !== "applied") return false;
  return [PERMISSIONS.LAYOUT_DRAFT_WRITE, PERMISSIONS.CONTENT_DRAFT_WRITE].every((permission) =>
    hasPermission(input.permissions, permission),
  );
}

export interface AgentPagePublishInput {
  orgId: string;
  task: AgentTaskDTO;
  drafts: readonly AgentDraftDTO[];
  audit?: WriteAudit;
}

export interface AgentPagePublisherDeps {
  layout: Pick<LayoutDocumentService, "get" | "publish">;
  content?: Pick<ContentDocumentService, "findById" | "publish">;
  routes: Pick<RouteService, "resolveByUrl" | "createRoute">;
  tenantSettings?: {
    get(orgId: string): Promise<{ locales?: string[]; defaultLocale?: string } | null>;
  };
}

/**
 * One grouping for the agent's document services: the layout/content appliers and the page publisher
 * share the same instances. The bootstrap call stays short, and the composition edges stay in one place.
 */
export function createAgentDocumentDeps(services: {
  layout: LayoutDocumentService;
  content?: ContentDocumentService;
  routes: AgentPagePublisherDeps["routes"];
  tenantSettings?: AgentPagePublisherDeps["tenantSettings"];
}): {
  layout: LayoutDocumentService;
  content?: ContentDocumentService;
  pagePublish: AgentPagePublisherDeps;
} {
  return {
    layout: services.layout,
    ...(services.content ? { content: services.content } : {}),
    pagePublish: {
      layout: services.layout,
      ...(services.content ? { content: services.content } : {}),
      routes: services.routes,
      ...(services.tenantSettings ? { tenantSettings: services.tenantSettings } : {}),
    },
  };
}

export interface AgentPagePublisher {
  publishPage(input: AgentPagePublishInput): Promise<AgentPagePublishResult>;
}

/**
 * Publish an agent run's page as one action.
 *
 * The route is the public visibility switch, so it is created last: layout and content are published
 * first, then the route is created and immediately validated against those live targets. A conflict or
 * invalid address is checked before any of those writes. The run itself stays propose-only; this service
 * is called only by the human review route with the reviewer's own audit.
 */
export function createAgentPagePublisher(deps: AgentPagePublisherDeps): AgentPagePublisher {
  return {
    async publishPage({ orgId, task, drafts, audit }) {
      if (task.status !== "completed") {
        throw new ConflictError("The run must finish before its page can be published", {
          runId: task.id,
          status: task.status,
        });
      }
      const address = agentPageAddressSchema.safeParse(task.input.pageAddress);
      if (!address.success) {
        throw new ValidationError(
          "pageAddress",
          "The run has no valid planned page address; start a page run with an address first",
        );
      }
      const selection = selectAgentPageDrafts(drafts);
      if (!selection.ok) throw new ValidationError("pageDrafts", selection.reason);
      const layoutDraft = selection.layout;
      const contentDraft = selection.content;
      const appliedRefOf = (draft: AgentDraftDTO, label: string): string => {
        if (draft.status !== "applied" || !draft.appliedRef) {
          throw new ConflictError(`Apply the ${label} draft before publishing the page`, {
            draftId: draft.id,
            status: draft.status,
          });
        }
        return draft.appliedRef;
      };
      const layoutAppliedRef = appliedRefOf(layoutDraft, "layout");
      const contentAppliedRef = contentDraft ? appliedRefOf(contentDraft, "content") : null;

      const settings = await deps.tenantSettings?.get(orgId);
      const fallbackLocale = settings?.defaultLocale?.trim() || "en-US";
      const locale = canonicalRouteLocale(address.data.locale, fallbackLocale);
      if (settings?.locales && settings.locales.length > 0) {
        const enabled = settings.locales.map((candidate) =>
          canonicalRouteLocale(candidate, fallbackLocale),
        );
        if (!enabled.includes(locale)) {
          throw new ValidationError(
            "pageAddress.locale",
            `locale '${locale}' is not enabled for this tenant`,
          );
        }
      }
      const path = canonicalRoutePath(address.data.path);
      const existing = await deps.routes.resolveByUrl(orgId, path, locale);
      if (existing) {
        throw new ConflictError(`A route already exists for ${path} (${locale})`, {
          path,
          locale,
          routeId: existing.routeId,
        });
      }

      const layout = await deps.layout.get(orgId, layoutAppliedRef);
      if (!layout) throw new NotFoundError("Layout", layoutAppliedRef);
      const layoutRef = layout.key;

      let contentType: string | null = null;
      let contentDoc: Awaited<ReturnType<ContentDocumentService["findById"]>> | null = null;
      if (contentDraft && contentAppliedRef) {
        const payloadType = contentDraft.payload.contentType;
        if (typeof payloadType !== "string" || !payloadType.trim()) {
          throw new ValidationError(
            "contentDraft",
            "The content draft does not name a content type",
          );
        }
        contentType = payloadType.trim();
        if (!deps.content) {
          throw new ServiceUnavailableError("Content publishing is not wired on this deployment");
        }
        const found = await deps.content.findById(orgId, contentAppliedRef);
        if (!found || found.type !== contentType) {
          throw new NotFoundError("Content entry", contentAppliedRef);
        }
        contentDoc = found;
      }

      const publishedLayout = await deps.layout.publish(orgId, layout.id, audit);
      let contentRef: string | null = null;
      if (contentDoc && contentType) {
        await deps.content?.publish(orgId, contentType, contentDoc.id, {
          locales: [locale],
          expectedRevision: contentDoc.revision ?? 1,
          ...(audit ? { audit } : {}),
        });
        contentRef = `${contentType}:${contentDoc.id}`;
      }
      const route = await deps.routes.createRoute(orgId, {
        path,
        locale,
        layoutRef,
        contentRef,
      });

      return {
        runId: task.id,
        path: route.data.path,
        locale: route.data.locale,
        layoutId: layout.id,
        layoutRef: publishedLayout.key || layoutRef,
        contentRef,
        routeId: route.id,
        layoutPublished: true,
        contentPublished: contentDoc !== null,
      };
    },
  };
}
