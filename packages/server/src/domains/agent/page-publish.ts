import { hasPermission, PERMISSIONS, type PermissionName, type WriteAudit } from "@noname/auth";
import { type AgentPagePublishResult, agentPageAddressSchema } from "@noname/contracts";
import { localizedRouteUrl } from "@noname/documents";
import { LAYOUT_CATALOGUE } from "@noname/layout-defaults";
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
import { noteSwallowed } from "../../platform/swallowed";
import { canonicalRouteLocale, canonicalRoutePath } from "../documents";
import type { AgentDraftDTO } from "./draft/ports";
import type { AgentTaskDTO } from "./ports";

/** The draft fields both the readiness projection and the publisher need. */
export interface PageDraftLike {
  kind: string;
  status: string;
  /** Review DTOs carry this at the top level; persisted drafts carry it in `payload`. */
  operation?: string | null;
  /** Review DTOs carry the locale at the top level; persisted drafts carry it in `payload`. */
  locale?: string | null;
  payload?: Record<string, unknown>;
}

/** What the page publisher resolves for a run before writing anything. */
export interface AgentPagePreview {
  runId: string;
  path: string;
  locale: string;
  layoutRef: string;
  contentRef: string | null;
}

export type PageDraftSelection<T extends PageDraftLike> =
  | { ok: true; layout: T; content: T | null }
  | { ok: false; reason: string };

const RESERVED_PAGE_PREFIXES = ["/admin", "/api", "/account"] as const;

function isReservedPagePath(path: string): boolean {
  if (RESERVED_PAGE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return true;
  }
  return LAYOUT_CATALOGUE.some((entry) =>
    (entry.paths ?? []).some((declared) =>
      declared.prefix
        ? path === declared.path || path.startsWith(`${declared.path}/`)
        : declared.path === path,
    ),
  );
}

function pageDraftOperation(draft: PageDraftLike): string {
  const value = draft.operation ?? draft.payload?.operation;
  return typeof value === "string" && value.trim() ? value.trim() : "create";
}

function pageDraftLocale(draft: PageDraftLike): string | null {
  const value = draft.locale ?? draft.payload?.locale;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Select the one layout and optional one content draft of a new page. Rejected drafts are not part
 * of the page. Update drafts are deliberately not publishable here: they target already-public
 * layout/content rows, so publishing them before a new route would change live pages through a
 * different visibility switch. That flow belongs to an explicit update use case.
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
  if ([...layouts, ...contents].some((draft) => pageDraftOperation(draft) !== "create")) {
    return {
      ok: false,
      reason: "The page flow publishes newly created layout and content drafts only",
    };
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

function contentDraftLocaleIsPage(content: PageDraftLike | null, pageLocale: string): boolean {
  if (!content) return true;
  const raw = pageDraftLocale(content);
  // Absent means the tenant's default locale; readiness cannot resolve that without settings, so the
  // publisher's exact check is the authority for that case.
  if (!raw) return true;
  try {
    return canonicalRouteLocale(raw, raw) === pageLocale;
  } catch (cause) {
    noteSwallowed("agent.page-publish.content-locale", cause);
    return false;
  }
}

function draftsReadyForPage(input: {
  task: Pick<AgentTaskDTO, "status" | "input">;
  drafts: readonly PageDraftLike[];
}):
  | {
      ok: true;
      selection: Extract<PageDraftSelection<PageDraftLike>, { ok: true }>;
      pageLocale: string;
    }
  | { ok: false } {
  if (input.task.status !== "completed") return { ok: false };
  const address = agentPageAddressSchema.safeParse(input.task.input.pageAddress);
  if (!address.success) return { ok: false };
  const selection = selectAgentPageDrafts(input.drafts);
  if (!selection.ok) return { ok: false };
  if (selection.layout.status !== "applied") return { ok: false };
  if (selection.content && selection.content.status !== "applied") return { ok: false };
  try {
    const pageLocale = canonicalRouteLocale(address.data.locale, "en-US");
    if (!contentDraftLocaleIsPage(selection.content, pageLocale)) return { ok: false };
  } catch (cause) {
    noteSwallowed("agent.page-publish.readiness-locale", cause);
    return { ok: false };
  }
  return { ok: true, selection, pageLocale: canonicalRouteLocale(address.data.locale, "en-US") };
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
  if (!input.enabled || !input.canReview) return false;
  const ready = draftsReadyForPage(input);
  if (!ready.ok) return false;
  const { selection } = ready;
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
  if (!draftsReadyForPage(input).ok) return false;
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
  routes: Pick<RouteService, "resolveUrl" | "createRoute">;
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
  /** Canonicalize and preflight the planned address without creating a run or writing anything. */
  checkPageAddress(input: {
    orgId: string;
    pageAddress: unknown;
  }): Promise<{ path: string; locale: string }>;
  /** Resolve the authoritative published-target refs for the creator's private preview. */
  resolvePreviewPage(input: {
    orgId: string;
    task: AgentTaskDTO;
    drafts: readonly AgentDraftDTO[];
  }): Promise<AgentPagePreview>;
}

interface CanonicalPageAddress {
  path: string;
  locale: string;
  fallbackLocale: string;
  settings: { locales?: string[]; defaultLocale?: string } | null;
}

async function canonicalPageAddress(
  deps: AgentPagePublisherDeps,
  orgId: string,
  raw: unknown,
): Promise<CanonicalPageAddress> {
  const parsed = agentPageAddressSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      "pageAddress",
      "A valid planned page address is required; start a page run with an address first",
    );
  }
  const settings = (await deps.tenantSettings?.get(orgId)) ?? null;
  const fallbackLocale = canonicalRouteLocale(settings?.defaultLocale, "en-US");
  const locale = canonicalRouteLocale(parsed.data.locale, fallbackLocale);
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
  const path = canonicalRoutePath(parsed.data.path);
  if (isReservedPagePath(path)) {
    throw new ValidationError("pageAddress.path", "This address is reserved by the platform");
  }
  return { path, locale, fallbackLocale, settings };
}

/**
 * The storefront resolver falls back to the tenant default locale. A new page may be planned for a
 * non-default locale at a path that has a default-locale route, so preflight accepts only an exact
 * locale match; `createRoute` enforces the same exact identity.
 */
async function assertPageAddressAvailable(
  deps: AgentPagePublisherDeps,
  orgId: string,
  address: Pick<CanonicalPageAddress, "path" | "locale" | "fallbackLocale">,
): Promise<void> {
  const existing = await deps.routes.resolveUrl(
    orgId,
    localizedRouteUrl(address.path, address.locale, address.fallbackLocale),
    { redirects: false },
  );
  if (existing.kind === "route" && existing.locale === address.locale) {
    throw new ConflictError(`A route already exists for ${address.path} (${address.locale})`, {
      path: address.path,
      locale: address.locale,
      routeId: existing.route.routeId,
    });
  }
}

interface AgentPagePlan {
  address: { path: string; locale: string };
  layoutDraft: AgentDraftDTO;
  contentDraft: AgentDraftDTO | null;
  layoutAppliedRef: string;
  contentAppliedRef: string | null;
  layoutId: string;
  layoutRef: string;
  contentType: string | null;
  contentId: string | null;
  contentRef: string | null;
  revision: number;
}

async function resolveAgentPagePlan(input: {
  orgId: string;
  task: AgentTaskDTO;
  drafts: readonly AgentDraftDTO[];
  deps: AgentPagePublisherDeps;
  checkRoute: boolean;
}): Promise<AgentPagePlan> {
  const { orgId, task, drafts, deps } = input;
  if (task.status !== "completed") {
    throw new ConflictError("The run must finish before its page can be published", {
      runId: task.id,
      status: task.status,
    });
  }
  const address = await canonicalPageAddress(deps, orgId, task.input.pageAddress);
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

  if (contentDraft) {
    const contentLocale = pageDraftLocale(contentDraft);
    const resolvedContentLocale = canonicalRouteLocale(
      contentLocale ?? undefined,
      address.fallbackLocale,
    );
    if (resolvedContentLocale !== address.locale) {
      throw new ValidationError(
        "contentDraft.locale",
        `The content draft is for '${resolvedContentLocale}', but the page address is '${address.locale}'`,
      );
    }
  }
  if (input.checkRoute) await assertPageAddressAvailable(deps, orgId, address);

  const layout = await deps.layout.get(orgId, layoutAppliedRef);
  if (!layout) throw new NotFoundError("Layout", layoutAppliedRef);
  const layoutRef = layout.key;

  let contentType: string | null = null;
  let contentId: string | null = null;
  let contentRef: string | null = null;
  let revision = 1;
  if (contentDraft && contentAppliedRef) {
    const payloadType = contentDraft.payload.contentType;
    if (typeof payloadType !== "string" || !payloadType.trim()) {
      throw new ValidationError("contentDraft", "The content draft does not name a content type");
    }
    contentType = payloadType.trim();
    if (!deps.content) {
      throw new ServiceUnavailableError("Content publishing is not wired on this deployment");
    }
    const found = await deps.content.findById(orgId, contentAppliedRef);
    if (!found || found.type !== contentType)
      throw new NotFoundError("Content entry", contentAppliedRef);
    contentId = found.id;
    contentRef = `${contentType}:${found.id}`;
    revision = found.revision ?? 1;
  }

  return {
    address: { path: address.path, locale: address.locale },
    layoutDraft,
    contentDraft,
    layoutAppliedRef,
    contentAppliedRef,
    layoutId: layout.id,
    layoutRef,
    contentType,
    contentId,
    contentRef,
    revision,
  };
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
    async checkPageAddress({ orgId, pageAddress }) {
      const address = await canonicalPageAddress(deps, orgId, pageAddress);
      await assertPageAddressAvailable(deps, orgId, address);
      return { path: address.path, locale: address.locale };
    },

    async resolvePreviewPage({ orgId, task, drafts }) {
      const plan = await resolveAgentPagePlan({ orgId, task, drafts, deps, checkRoute: false });
      return {
        runId: task.id,
        path: plan.address.path,
        locale: plan.address.locale,
        layoutRef: plan.layoutRef,
        contentRef: plan.contentRef,
      };
    },

    async publishPage({ orgId, task, drafts, audit }) {
      const plan = await resolveAgentPagePlan({ orgId, task, drafts, deps, checkRoute: true });
      const publishedLayout = await deps.layout.publish(orgId, plan.layoutId, audit);
      if (plan.contentId && plan.contentType) {
        await deps.content?.publish(orgId, plan.contentType, plan.contentId, {
          locales: [plan.address.locale],
          expectedRevision: plan.revision,
          ...(audit ? { audit } : {}),
        });
      }
      const route = await deps.routes.createRoute(orgId, {
        path: plan.address.path,
        locale: plan.address.locale,
        layoutRef: plan.layoutRef,
        contentRef: plan.contentRef,
      });

      return {
        runId: task.id,
        path: route.data.path,
        locale: route.data.locale,
        layoutId: plan.layoutId,
        layoutRef: publishedLayout.key || plan.layoutRef,
        contentRef: plan.contentRef,
        routeId: route.id,
        layoutPublished: true,
        contentPublished: plan.contentId !== null,
      };
    },
  };
}
