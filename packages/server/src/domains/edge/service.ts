import { canDraftFromPermissions } from "@noname/auth";
import { isTransparent } from "@noname/catalog/capabilities";
import type { EdgeRedirect } from "@noname/contracts";
import type { LoginBrandingPatch } from "@noname/documents";
import { overlayLoginBranding } from "@noname/documents";
import { extensionAdminNavIdsNotInstalled } from "@noname/extensions/admin-panels";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  ResolvedLayout,
  RouteService,
  TenantSettingsService,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import { NotFoundError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceExperienceMatch,
  AudienceMembershipService,
  ExperienceDecisionDimensions,
} from "../audiences/ports";
import { redactAuthProviderSecrets } from "../documents";
import { routePathFromUrl } from "../documents/services/routes.service";
import type { FlagService } from "../flags/ports";
import type { PublicSiteReadiness } from "../tenant-registry/ports";
import { type DroppedBlock, filterSpecForPermissions } from "./filter-spec";
import { evaluationsToFlagMap } from "./flags-map";
import type {
  EdgeSchemaResponse,
  EdgeService,
  ExperienceAttribution,
  ExperiencePreview,
  GetSchemaOptions,
  LayoutRenderAs,
} from "./ports";
import { parseContentRef, resolveSpecWithState } from "./resolve-spec";

const VISUAL_EDITOR_SHELL_REF = "visual_editor";
const NO_ACCESS_TEMPLATE = "no_access";
const DEFAULT_LAYOUT_VARIANT = "default";
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Product auth/account/admin templates that stay reachable for a tenant that is not publicly ready.
 *
 * Login, signup and the account pages are how a tenant's people get in; the admin surface resolves
 * from the signed-in manifest, not this service. None of these is tenant public content, so gating
 * them on readiness would lock an operator out of a tenant they are still provisioning.
 */
const READINESS_EXEMPT_TEMPLATES: ReadonlySet<string> = new Set([
  "login",
  "signup",
  "no_access",
  "admin_shell",
  "visual_editor",
  "account_security",
  "account_notifications",
  "account_communication_preferences",
]);

/**
 * Product URL namespaces that stay reachable while a tenant is not publicly ready.
 *
 * Derived from the catalogue entries whose templates are exempt (`login` → `/login` and
 * `/auth/callback`; `signup` → `/signup`; `account_*` → their declared path prefixes), plus the
 * reserved `/admin` prefix below. Deliberately **not** broader prefixes such as `/auth` or
 * `/account`: only the declared product paths are reserved, so a tenant can publish a route at
 * `/auth` or `/account/foo` and that content must be gated like any other public page. `/f` (form
 * pages) is public site content and is gated too.
 */
const READINESS_EXEMPT_PATH_DECLARATIONS: ReadonlyArray<{
  template: string;
  path: string;
  prefix?: boolean;
}> = LAYOUT_CATALOGUE.filter((entry) => READINESS_EXEMPT_TEMPLATES.has(entry.key)).flatMap(
  (entry) => (entry.paths ?? []).map((declared) => ({ template: entry.key, ...declared })),
);

function pathnameOf(url: string): string {
  const raw = url.split("?")[0]?.split("#")[0] ?? "/";
  return raw.startsWith("/") ? raw : `/${raw}`;
}

function pathMatchesDeclaration(
  path: string,
  declared: { path: string; prefix?: boolean },
): boolean {
  return declared.prefix
    ? path === declared.path || path.startsWith(`${declared.path}/`)
    : path === declared.path;
}

/**
 * The product template a URL names, or null when the URL is not a declared product path.
 *
 * Used to tell a genuine product render (`/login` → `login`, `/auth/callback` → `login`,
 * `/account/security` → `account_security`) from a caller-supplied template riding on an exempt URL.
 * `/admin` is a reserved platform prefix, not an edge template (`admin_*` resolve from the manifest).
 */
function exemptProductTemplateForUrl(url: string): string | null {
  const path = pathnameOf(url);
  if (path === "/admin" || path.startsWith("/admin/")) return null;
  return (
    READINESS_EXEMPT_PATH_DECLARATIONS.find((declared) => pathMatchesDeclaration(path, declared))
      ?.template ?? null
  );
}

function urlIsReadinessExempt(url: string): boolean {
  const path = pathnameOf(url);
  if (path === "/admin" || path.startsWith("/admin/")) return true;
  return exemptProductTemplateForUrl(url) !== null;
}

/**
 * Whether this schema request is outside the public-storefront readiness gate.
 *
 * Exempt only when proven: the platform org (caller checks that before asking); the editor lane for
 * a caller carrying draft authority; signed preview lanes (the route derives environment/page-draft
 * from the signed, org-scoped preview cookie and the QA audience override from `tenant:manage`); and
 * the product auth/account templates or their declared URL paths (plus the reserved `/admin`
 * prefix). Everything else — a `url` storefront request, `home`, `form_page`/`/f/...`, or any
 * tenant-owned page template — is gated on the readiness authority.
 */
function isReadinessExempt(options: GetSchemaOptions): boolean {
  if (options.edit) {
    // The route requires draft authority (worker-style `canDraft`) and answers 403 otherwise. A
    // projected permission set — what the route always passes — must also carry a draft capability;
    // only an unprojected authoring call (`permissions` omitted) is trusted as the editor lane.
    return options.permissions === undefined || canDraftFromPermissions(options.permissions);
  }
  // Signed preview lanes: environment/pageDraft/audience only ever come from the signed, org-scoped
  // preview session or the tenant-manage QA override the route enforces.
  if (options.previewEnvironment || options.preview || options.previewPageDraft) {
    return true;
  }
  if (options.url) {
    // A URL drives resolution: a caller-supplied `template` is not evidence (it may be a fallback
    // only), so exemption comes from the URL namespace alone.
    return urlIsReadinessExempt(options.url);
  }
  return Boolean(options.template && READINESS_EXEMPT_TEMPLATES.has(options.template));
}

/**
 * Whether the readiness gate was skipped solely because the URL names an exempt product namespace.
 *
 * Distinct from the platform org, the editor lane and signed previews: those exemptions authorize the
 * caller; a URL exemption only proves the URL is a product namespace. When such a request resolves a
 * legacy tenant route, redirects, or falls through to a caller-supplied template (e.g.
 * `?url=/login&template=home`), that fallback must not serve tenant content for a not-ready tenant.
 */
function readinessBypassedByExemptUrl(options: GetSchemaOptions): boolean {
  if (options.edit || options.previewEnvironment || options.preview || options.previewPageDraft) {
    return false;
  }
  return Boolean(options.url && urlIsReadinessExempt(options.url));
}

/**
 * Tenant settings → branding patch.
 *
 * The element/prop mapping lives in `@noname/documents` so the admin editor and this response path cannot
 * drift apart. Only the value policy is local: settings are authoritative when present, and an empty login
 * title/subtitle leaves the product default in place rather than blanking it.
 */
function loginBrandingPatch(settings: TenantSettingsView): LoginBrandingPatch {
  const branding = settings.branding ?? {};
  const login = settings.auth?.login ?? {};
  const hasTitle = typeof login.title === "string" && login.title.trim() !== "";
  const hasSubtitle = typeof login.subtitle === "string" && login.subtitle.trim() !== "";
  // Failure copy: only the sentences the store actually set, so an unset key keeps the shipped one. The vocabulary
  // was already narrowed on write (`normalizeAuthConfig`); this only drops blanks.
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(login.errors ?? {})) {
    if (typeof value === "string" && value.trim() !== "") errors[key] = value.trim();
  }

  return {
    layout: login.layout,
    brandTitle: branding.displayName,
    brandSubtitle: branding.brandSubtitle,
    logoUrl: branding.logoUrl,
    footerText: branding.footerText,
    ...(hasTitle ? { title: login.title } : {}),
    ...(hasSubtitle ? { subtitle: login.subtitle } : {}),
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
  };
}

function rootChildCount(spec: Record<string, unknown> | null): number {
  if (!spec) return 0;
  const root = typeof spec.root === "string" ? spec.root : null;
  const elements = spec.elements as Record<string, { children?: unknown }> | undefined;
  const children = root && elements ? elements[root]?.children : undefined;
  return Array.isArray(children) ? children.length : 0;
}

/**
 * Did the caller end up with nothing to see?
 *
 * `null` after projection means the root itself was withheld. A root that had children before projection and has none
 * after it means every block the caller was allowed to see is gone.
 *
 * A third case is the one a deep link produces (ADMIN-ACCESS §2.4): most admin panels are a `StackBase` root with
 * `[MountAction, Panel]`. `MountAction` is deliberately not in `ACTION_PERMISSIONS` — a data load is not a write — and
 * a stack is transparent, so when the panel component is dropped the root still has one child and the child-count test
 * was blind to it: the caller got an empty page inside the shell instead of the honest no-access panel. "Nothing to
 * see" is therefore a **structural** question: every surviving element is a transparent wrapper, and something was
 * actually removed. Both facts come from the catalogue's capabilities, not from component names.
 *
 * A root that had no children to begin with is a structural problem in the document, not a permission outcome, and
 * must not be answered with the no-access fallback.
 */
function nothingVisibleAfterProjection(
  rootChildrenBefore: number,
  projected: Record<string, unknown> | null,
  droppedCount: number,
): boolean {
  if (!projected) return true;
  if (rootChildrenBefore > 0 && rootChildCount(projected) === 0) return true;
  return droppedCount > 0 && !hasVisibleContent(projected);
}

/** Whether any surviving element is content of its own (a transparent wrapper — stack, mount action — is not). */
function hasVisibleContent(spec: Record<string, unknown>): boolean {
  const elements = spec.elements as Record<string, { type?: unknown }> | undefined;
  if (!elements) return false;
  return Object.values(elements).some(
    (element) => typeof element?.type === "string" && !isTransparent(element.type),
  );
}

/**
 * Analytics is a side effect of serving, not part of serving (SRV-DO-02).
 *
 * These ingests were awaited inline in the render path, so a ClickHouse slowdown became page latency and a sink
 * outage failed the render. They are dispatched and never awaited: a failed ingest is logged and the page is
 * served, because losing an analytics row is cheaper than losing a page.
 */
function ingestOffPath(
  analytics: AnalyticsService,
  event: string,
  payload: Parameters<AnalyticsService["ingestServerEvent"]>[1],
): void {
  try {
    void Promise.resolve(analytics.ingestServerEvent(event, payload)).catch((cause: unknown) => {
      console.error(`[edge] analytics ingest "${event}" failed: ${String(cause)}`);
    });
  } catch (cause) {
    console.error(`[edge] analytics ingest "${event}" threw synchronously: ${String(cause)}`);
  }
}

export function createEdgeService(
  layout: LayoutDocumentService,
  content: ContentDocumentService,
  tenantSettings: TenantSettingsService,
  audiences: AudienceMembershipService & AudienceExperienceDeliveryService,
  flagService: FlagService,
  analytics: AnalyticsService,
  routes: RouteService,
  publicReadiness: PublicSiteReadiness,
  extensionInstalls?: { enabledNames(orgId: string): Promise<string[]> },
): EdgeService {
  // Read once at construction: the surface decision is configuration, not request state, and resolving it here
  // keeps `getSchema` testable without touching `process.env` mid-request.
  const platformOrgId = process.env.PLATFORM_ORG_ID?.trim() || null;
  /** Which catalogue surface this org serves. The platform org is the only platform-surface org. */
  const surfaceFor = (siteId: string): "tenant" | "platform" =>
    platformOrgId && siteId === platformOrgId ? "platform" : "tenant";

  return {
    async getSchema(siteId, options: GetSchemaOptions = {}) {
      const surface = surfaceFor(siteId);
      // Public readiness gate. The platform org and the auth/account/preview lanes are exempt; every
      // other request is a public storefront render and is refused until the directory is active and
      // ready AND an explicit default locale is configured. 404 is the documented answer: no
      // implicit `en-US`, no setup page, no language.
      if (surface !== "platform" && !isReadinessExempt(options)) {
        const readiness = await publicReadiness.status(siteId);
        if (!readiness.ready) {
          throw new NotFoundError("Page", options.url ?? options.template ?? "home");
        }
      }
      // One settings read per request. Route resolution, the content merge and the login overlay all need it; the
      // service caches, but the request should not depend on that cache for its shape.
      let settingsPromise: Promise<TenantSettingsView> | null = null;
      const settings = () => (settingsPromise ??= tenantSettings.get(siteId));
      // Extension installs are read only for surfaces that can carry an extension panel or its nav item; a
      // storefront page must not pay for an extra query.
      let enabledExtensionsPromise: Promise<string[]> | null = null;
      const enabledExtensions = () => {
        if (enabledExtensionsPromise) return enabledExtensionsPromise;
        enabledExtensionsPromise = extensionInstalls
          ? extensionInstalls.enabledNames(siteId).catch((cause: unknown) => {
              noteSwallowed("edge.service#extensions", cause);
              return [] as string[];
            })
          : Promise.resolve([] as string[]);
        return enabledExtensionsPromise;
      };

      const pageRequest = await resolvePageRequest(routes, settings, siteId, options);
      // A URL exemption only proves the URL is a product namespace (`/login`, `/signup`,
      // `/auth/callback`, `/account/security|notifications|communication-preferences`, `/admin`). If
      // resolution does not produce that namespace's declared product template — a caller-template
      // fallback (`?url=/login&template=home`), a legacy tenant route, or a redirect — the request is
      // ordinary tenant content and must prove readiness. Genuine product templates still render for a
      // not-ready tenant; a ready tenant keeps the old fallback behaviour.
      if (readinessBypassedByExemptUrl(options)) {
        const expectedTemplate = exemptProductTemplateForUrl(options.url ?? "");
        const servesOnlyProductTemplate =
          pageRequest.kind === "render" && pageRequest.template === expectedTemplate;
        if (!servesOnlyProductTemplate) {
          const readiness = await publicReadiness.status(siteId);
          if (!readiness.ready) {
            throw new NotFoundError(
              "Page",
              options.url ?? (pageRequest.kind === "render" ? pageRequest.template : "page"),
            );
          }
        }
      }
      if (pageRequest.kind === "redirect") {
        return buildSchemaResponse({
          siteId,
          layout: null,
          templateName: "redirect",
          renderAs: "standalone",
          shell: null,
          shellRef: null,
          flags: {},
          pageKey: pageRequest.path,
          locale: pageRequest.locale,
          experience: null,
          preview: null,
          previewMode: options.previewEnvironment ?? null,
          contentRef: null,
          state: null,
          dropped: [],
          redirect: { to: pageRequest.to, status: pageRequest.status },
        });
      }
      if (pageRequest.kind === "not_found") {
        throw new NotFoundError("Page", pageRequest.path);
      }
      const {
        template: requestedTemplate,
        contentRef,
        locale,
        pageKey,
        previewDraftPage,
        previewDraftContent,
      } = pageRequest;
      // Preview environment (PREVIEW-IMPLEMENTATION-PLAN P1–P2): every layout read resolves the
      // preview rows instead of live ones, so the page the editor sees is the snapshot, not a merge. The
      // signed unpublished page preview always reads its applied live draft row, even when the editor's
      // other preview axes are set.
      const layoutSurface = {
        surface,
        ...(options.previewEnvironment && !previewDraftPage
          ? { environment: "preview" as const }
          : {}),
      };
      // Admin routes/panels are resolved from the signed-in caller's manifest on the client now; the
      // edge no longer rewrites or resolves admin templates. The org's surface still governs any
      // remaining layout resolve (public/storefront and the admin shell fallback).
      const template = requestedTemplate;
      const verifiedUserId = options.verifiedUserId?.trim() || null;
      const sessionId = validSessionId(options.sessionId);
      const memberships = verifiedUserId
        ? await audiences.getActiveMemberships(siteId, verifiedUserId)
        : [];

      const { layoutVariant, resolved, previewVariant, experience, preview } =
        await resolveVariantLane({
          layout,
          audiences,
          siteId,
          template,
          pageKey,
          locale,
          layoutSurface,
          options,
          verifiedUserId,
          sessionId,
        });

      // An extension-owned panel exists only for an org that has the extension installed. Resolving it as the
      // no-access panel (the same fallback as a permission drop) keeps a deep link honest instead of rendering a
      // component the store's catalog never loaded.
      const requiredExtension = layoutEntry(template)?.requiresExtension;
      let effectiveResolved = resolved;
      if (requiredExtension && !(await enabledExtensions()).includes(requiredExtension)) {
        effectiveResolved = await layout.resolve(
          siteId,
          NO_ACCESS_TEMPLATE,
          DEFAULT_LAYOUT_VARIANT,
          layoutSurface,
        );
      }

      const effectiveContentRef = contentRef ?? effectiveResolved?.contentRef ?? null;
      const subject = verifiedUserId
        ? { kind: "account" as const, key: verifiedUserId }
        : sessionId
          ? { kind: "session" as const, key: sessionId }
          : { kind: "global" as const, key: "global" };
      const contextProperties = Object.fromEntries(
        Object.entries({
          pageKey,
          locale,
          layoutVariant: experience?.variantId ?? previewVariant ?? undefined,
        }).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );

      const flags = await flagService.evaluate(siteId, {
        orgId: siteId,
        subject,
        audienceKeys: memberships.map((membership) => membership.audienceKey),
        contextProperties,
        schemaId: experience?.schemaId ?? null,
        // Experience variantId is the string layout segment, not the UUID flag-scope ID.
        // Expose it as the server-derived `layoutVariant` property instead.
        variantId: null,
      });
      const flagMap = evaluationsToFlagMap(flags);

      let renderAs = effectiveResolved?.renderAs ?? "standalone";
      let shellRef = effectiveResolved?.shellRef ?? null;
      let layoutSpec = effectiveResolved?.spec ?? null;
      let shellSpec: Record<string, unknown> | null = null;

      if (renderAs === "panel" && shellRef) {
        const shellResolved = await layout.resolve(siteId, shellRef, layoutVariant, layoutSurface);
        shellSpec = shellResolved?.spec ?? null;
      }

      if (layoutSpec) {
        layoutSpec = await mergeContentIntoSpec(siteId, layoutSpec, {
          contentRef: effectiveContentRef,
          locale: locale ?? undefined,
          settings,
          content,
          ...(previewDraftContent ? { source: "draft" as const } : {}),
          ...(options.previewEnvironment && !previewDraftPage
            ? {
                preview: {
                  environment: "preview" as const,
                  snapshotId: options.previewSnapshotId ?? null,
                },
              }
            : {}),
        });
      }

      // Login is shared product UI; its tenant-specific branding is data, injected before the response
      // (never fetched after render). This is what lets the platform and every tenant share one spec.
      //
      // Never on the editor lane: the visual editor is handed the stored document and may save it back, so
      // injecting derived branding here would persist tenant settings into the layout document.
      if (!options.edit && template === "login" && layoutSpec) {
        const overlay = overlayLoginBranding(layoutSpec, loginBrandingPatch(await settings()));
        layoutSpec = overlay.spec;
        // A reshaped login spec silently loses branding otherwise: the tenant sees product defaults and the
        // only evidence is this line.
        if (!overlay.matched) {
          console.info("[edge] login.branding.skipped", { orgId: siteId, template });
        }
      }

      if (options.edit) {
        const editorShellResolved = await layout.resolve(
          siteId,
          VISUAL_EDITOR_SHELL_REF,
          DEFAULT_LAYOUT_VARIANT,
          layoutSurface,
        );
        const editorShellSpec = editorShellResolved?.spec ?? null;
        if (!editorShellSpec) {
          throw new NotFoundError("Editor shell layout", VISUAL_EDITOR_SHELL_REF);
        }

        return buildSchemaResponse({
          siteId,
          layout: layoutSpec,
          templateName: template,
          renderAs: "editor",
          shell: editorShellSpec,
          shellRef: VISUAL_EDITOR_SHELL_REF,
          flags: flagMap,
          pageKey,
          locale,
          experience: null,
          preview: null,
          previewMode: options.previewEnvironment ?? null,
          contentRef: effectiveContentRef,
          state: await listStateForRepeat(
            siteId,
            layoutSpec,
            content,
            locale,
            (await settings()).defaultLocale,
          ),
          dropped: [],
        });
      }

      // Permission projection (RFC decisions 1-2, 20-21). The editor's authoring branch returned above and is
      // deliberately exempt (decision 15).
      const visibility = await projectVisibility({
        layout,
        siteId,
        template,
        layoutSurface,
        permissions: options.permissions,
        layoutSpec,
        shellSpec,
        renderAs,
        shellRef,
        hiddenNavIds:
          layoutEntry(template)?.requiresExtension || shellRef
            ? extensionAdminNavIdsNotInstalled(await enabledExtensions())
            : [],
      });
      layoutSpec = visibility.layoutSpec;
      shellSpec = visibility.shellSpec;
      renderAs = visibility.renderAs;
      shellRef = visibility.shellRef;
      const dropped = visibility.dropped;

      if (experience) {
        ingestOffPath(analytics, "experience.served", {
          orgId: siteId,
          sessionId: sessionId ?? "",
          audienceKey: experience.audienceKey,
          audienceDefinitionVersion: experience.audienceDefinitionVersion,
          bindingId: experience.bindingId,
          bindingVersion: experience.bindingVersion,
          decisionId: experience.decisionId,
          pageKey: experience.pageKey,
          locale: experience.locale,
          schemaId: experience.schemaId,
          variantId: experience.variantId,
        });
      }

      return buildSchemaResponse({
        siteId,
        layout: layoutSpec,
        templateName: template,
        renderAs,
        shell: shellSpec,
        shellRef,
        flags: flagMap,
        pageKey,
        locale,
        experience,
        preview,
        previewMode: options.previewEnvironment ?? null,
        contentRef: effectiveContentRef,
        state: await listStateForRepeat(
          siteId,
          layoutSpec,
          content,
          locale,
          (await settings()).defaultLocale,
        ),
        dropped,
      });
    },

    async recordExperienceRendered(siteId, verifiedUserId, sessionId, decisionId) {
      const marked = await audiences.markExperienceDecisionRendered(
        siteId,
        verifiedUserId,
        sessionId,
        decisionId,
      );
      if (!marked) return false;

      const dimensions = marked.dimensions;
      ingestOffPath(analytics, "experience.rendered", {
        orgId: siteId,
        sessionId: dimensions.sessionId,
        audienceKey: dimensions.audienceKey,
        audienceDefinitionVersion: dimensions.audienceDefinitionVersion,
        bindingId: dimensions.bindingId,
        bindingVersion: dimensions.bindingVersion,
        decisionId: dimensions.decisionId,
        pageKey: dimensions.pageKey,
        locale: dimensions.locale,
        schemaId: dimensions.schemaId,
        variantId: dimensions.variantId,
      });
      return true;
    },
  };
}

/** What `layout.resolve` accepts — kept derived so a change to the port surfaces here. */
type LayoutSurface = NonNullable<Parameters<LayoutDocumentService["resolve"]>[3]>;

interface VariantLane {
  layoutVariant: string;
  resolved: ResolvedLayout | null;
  previewVariant: string | null;
  experience: ExperienceAttribution | null;
  /** Normalized admin preview request, or null when this request is not a preview. */
  preview: ExperiencePreview | null;
}

/**
 * Variant phase: which published layout segment this request renders, and the attribution for it.
 *
 * Precedence is admin preview → personalized experience → default. Every fallback re-resolves the default
 * segment rather than returning a partially attributed page: the response always names the variant it served.
 */
async function resolveVariantLane(input: {
  layout: LayoutDocumentService;
  audiences: AudienceMembershipService & AudienceExperienceDeliveryService;
  siteId: string;
  template: string;
  pageKey: string;
  locale: string | null;
  layoutSurface: LayoutSurface;
  options: GetSchemaOptions;
  verifiedUserId: string | null;
  sessionId: string | null;
}): Promise<VariantLane> {
  const { layout, audiences, siteId, template, pageKey, locale, layoutSurface, options } = input;
  const { verifiedUserId, sessionId } = input;

  // Admin preview (RFC-PREVIEW-001): authorized at the route, resolves one named audience's binding
  // without membership. It creates no decision and emits no experience analytics.
  const preview = options.preview && !options.edit ? options.preview : null;
  const previewBinding = preview
    ? await audiences.resolveAudienceBinding(siteId, preview.audienceKey, { pageKey, locale })
    : null;

  let experienceMatch: AudienceExperienceMatch | null = null;
  if (!preview && verifiedUserId && options.url && !options.edit) {
    experienceMatch = await audiences.resolveExperience(siteId, verifiedUserId, {
      pageKey,
      locale,
    });
  }

  // A binding selects only a published layout variant and an attributable request. Missing decision
  // context or a stale/misconfigured binding falls back to the default segment.
  let layoutVariant =
    previewBinding?.variantId ?? experienceMatch?.binding.variantId ?? DEFAULT_LAYOUT_VARIANT;
  let resolved = await layout.resolve(siteId, template, layoutVariant, layoutSurface);
  let previewVariant: string | null = null;

  if (previewBinding) {
    if (resolved) {
      previewVariant = previewBinding.variantId;
    } else {
      // The audience's variant is not published for this template: preview the default and report the
      // fallback, rather than rendering nothing.
      layoutVariant = DEFAULT_LAYOUT_VARIANT;
      resolved = await layout.resolve(siteId, template, layoutVariant, layoutSurface);
    }
  } else if (experienceMatch && (!resolved || !verifiedUserId || !sessionId)) {
    experienceMatch = null;
    layoutVariant = DEFAULT_LAYOUT_VARIANT;
    resolved = await layout.resolve(siteId, template, layoutVariant, layoutSurface);
  }

  let experience: ExperienceAttribution | null = null;
  if (experienceMatch && verifiedUserId && sessionId) {
    try {
      const decision = await audiences.createExperienceDecision(
        siteId,
        verifiedUserId,
        sessionId,
        experienceMatch,
      );
      experience = toExperienceAttribution(decision);
    } catch (cause) {
      noteSwallowed("edge.service#3", cause);
      layoutVariant = DEFAULT_LAYOUT_VARIANT;
      resolved = await layout.resolve(siteId, template, layoutVariant, layoutSurface);
    }
  }

  return {
    layoutVariant,
    resolved,
    previewVariant,
    experience,
    preview: preview
      ? { audienceKey: preview.audienceKey, variantId: previewVariant, pageKey }
      : null,
  };
}

interface VisibilityResult {
  layoutSpec: Record<string, unknown> | null;
  shellSpec: Record<string, unknown> | null;
  renderAs: LayoutRenderAs;
  shellRef: string | null;
  dropped: DroppedBlock[];
}

/**
 * Permission phase (RFC decisions 1-2, 20-21): remove everything this session may not see, then make a
 * decision about an empty result.
 *
 * Runs after the variant and flags and before the response is assembled. The editor lane never reaches it
 * (decision 15), so an author keeps the whole document they are editing.
 */
async function projectVisibility(input: {
  layout: LayoutDocumentService;
  siteId: string;
  template: string;
  layoutSurface: LayoutSurface;
  permissions: ReadonlySet<string> | undefined;
  layoutSpec: Record<string, unknown> | null;
  shellSpec: Record<string, unknown> | null;
  renderAs: LayoutRenderAs;
  shellRef: string | null;
  hiddenNavIds: readonly string[];
}): Promise<VisibilityResult> {
  const { permissions, layoutSurface, layout, siteId, hiddenNavIds } = input;
  let { layoutSpec, shellSpec, renderAs, shellRef } = input;
  const dropped: DroppedBlock[] = [];

  if (!permissions) return { layoutSpec, shellSpec, renderAs, shellRef, dropped };

  const rootChildrenBefore = rootChildCount(layoutSpec);
  let layoutDroppedCount = 0;
  if (layoutSpec) {
    const projected = filterSpecForPermissions(layoutSpec, permissions, { hiddenNavIds });
    layoutSpec = projected.spec;
    layoutDroppedCount = projected.dropped.length;
    dropped.push(...projected.dropped);
  }
  if (shellSpec) {
    const projectedShell = filterSpecForPermissions(shellSpec, permissions, { hiddenNavIds });
    shellSpec = projectedShell.spec ?? shellSpec;
    dropped.push(...projectedShell.dropped);
  }

  if (nothingVisibleAfterProjection(rootChildrenBefore, layoutSpec, layoutDroppedCount)) {
    // Nothing this caller may see: send the honest fallback layout instead of an empty shell (decision 19).
    const fallback = await layout.resolve(
      siteId,
      NO_ACCESS_TEMPLATE,
      DEFAULT_LAYOUT_VARIANT,
      layoutSurface,
    );
    if (fallback?.spec) {
      const fallbackShell = fallback.shellRef
        ? await layout.resolve(siteId, fallback.shellRef, DEFAULT_LAYOUT_VARIANT, layoutSurface)
        : null;
      layoutSpec = fallback.spec;
      renderAs = fallback.renderAs;
      shellRef = fallback.shellRef;
      shellSpec = fallbackShell?.spec ?? shellSpec;
      if (shellSpec) {
        // The fallback shell is resolved fresh, so it must be projected too — otherwise the caller gets the
        // unfiltered nav back with the no-access panel.
        shellSpec =
          filterSpecForPermissions(shellSpec, permissions, { hiddenNavIds }).spec ?? shellSpec;
      }
    }
  }

  // One event per request, not one per block: the response already carries the full `dropped` list.
  if (dropped.length > 0) {
    console.info("[edge] schema.blocks.dropped", {
      orgId: siteId,
      template: input.template,
      count: dropped.length,
      components: dropped.map((entry) => entry.component),
    });
  }

  return { layoutSpec, shellSpec, renderAs, shellRef, dropped };
}

/**
 * The one place either lane assembles the wire response. The editor and visitor lanes differ in what they
 * pass; they must not differ in what the client receives.
 */
function buildSchemaResponse(input: {
  siteId: string;
  layout: Record<string, unknown> | null;
  templateName: string;
  renderAs: LayoutRenderAs;
  shell: Record<string, unknown> | null;
  shellRef: string | null;
  flags: Record<string, unknown>;
  pageKey: string;
  locale: string | null;
  experience: ExperienceAttribution | null;
  preview: ExperiencePreview | null;
  /** Non-null only for a signed preview session: the page resolved preview rows. */
  previewMode: "preview" | null;
  contentRef: string | null;
  /** Bounded initial state for list-driven layouts (SRV-C-03). */
  state?: Record<string, unknown> | null;
  redirect?: EdgeRedirect | null;
  dropped: DroppedBlock[];
}): EdgeSchemaResponse {
  return {
    siteId: input.siteId,
    layout: input.layout,
    templateName: input.templateName,
    renderAs: input.renderAs,
    shell: input.shell,
    shellRef: input.shellRef,
    flags: input.flags,
    requestContext: { pageKey: input.pageKey, locale: input.locale },
    experience: input.experience,
    preview: input.preview,
    previewMode: input.previewMode,
    contentRef: input.contentRef,
    state: input.state ?? null,
    ...(input.redirect ? { redirect: input.redirect } : {}),
    dropped: input.dropped,
  };
}

interface PageRenderInput {
  template: string;
  contentRef: string | null;
  locale: string | null;
  pageKey: string;
  /** The signed page draft resolved for this exact request path. */
  previewDraftPage: boolean;
  /** The merged content came from the signed page draft's own content reference. */
  previewDraftContent: boolean;
}

type PageRequestResolution =
  | (PageRenderInput & { kind: "render" })
  | {
      kind: "redirect";
      to: string;
      status: 301 | 302;
      locale: string;
      path: string;
    }
  | { kind: "not_found"; locale: string; path: string };

/**
 * Route phase: request → template, content ref, locale, page key.
 *
 * A URL that matches a route wins over the `template` option. A URL with no route is a 404 unless the
 * caller explicitly supplied a template (platform/auth pages), which remains the template render path.
 */
async function resolvePageRequest(
  routes: RouteService,
  settings: () => Promise<TenantSettingsView>,
  siteId: string,
  options: GetSchemaOptions,
): Promise<PageRequestResolution> {
  let template = options.template ?? "home";
  let contentRef = options.contentRef ?? null;
  let locale: string | null = options.locale ?? null;

  let draftPage: GetSchemaOptions["previewPageDraft"] | null = null;
  if (options.url || options.previewPageDraft) {
    const requestSettings = await settings();
    // The configured default, never a synthesized `en-US`. The readiness gate above refuses a public
    // request with no configured default; a draft/preview lane may carry its own explicit locale.
    locale = canonicalLocale(locale ?? requestSettings.defaultLocale);
    if (
      options.previewPageDraft &&
      options.url &&
      routePathFromUrl(options.url) === routePathFromUrl(options.previewPageDraft.path) &&
      locale === options.previewPageDraft.locale
    ) {
      draftPage = options.previewPageDraft;
    }
  }
  if (draftPage) {
    template = draftPage.layoutRef || template;
    // The signed draft context is authoritative for its own page: do not inherit a content ref
    // from the route, and only read that content's working copy when the draft named it.
    contentRef = draftPage.contentRef;
    return {
      kind: "render",
      template,
      contentRef,
      locale,
      pageKey: normalizePageKey(options.url, template),
      previewDraftPage: true,
      previewDraftContent: draftPage.contentRef != null,
    };
  }
  if (options.url) {
    const resolved = await routes.resolveUrl(siteId, options.url, {
      localeOverride: options.locale,
      // A preview/editor URL is an inspection surface: canonicalization must not navigate the operator
      // out of the draft they are looking at.
      redirects: !options.edit && !options.locale,
    });
    if (resolved.kind === "redirect") {
      return {
        kind: "redirect",
        to: resolved.to,
        status: resolved.status,
        locale: resolved.locale,
        path: resolved.path,
      };
    }
    if (resolved.kind === "not_found") {
      if (options.template) {
        const requestSettings = await settings();
        return {
          kind: "render",
          template,
          contentRef,
          locale: canonicalLocale(resolved.locale) ?? requestSettings.defaultLocale,
          pageKey: normalizePageKey(options.url, template),
          previewDraftPage: false,
          previewDraftContent: false,
        };
      }
      return { kind: "not_found", locale: resolved.locale, path: resolved.path };
    }
    template = resolved.route.layoutRef || template;
    contentRef = resolved.route.contentRef || contentRef;
    locale = resolved.locale;
    return {
      kind: "render",
      template,
      contentRef,
      locale,
      pageKey: resolved.path,
      previewDraftPage: false,
      previewDraftContent: false,
    };
  }
  locale = canonicalLocale(locale);

  return {
    kind: "render",
    template,
    contentRef,
    locale,
    pageKey: normalizePageKey(options.url, template),
    previewDraftPage: false,
    previewDraftContent: false,
  };
}

function toExperienceAttribution(decision: ExperienceDecisionDimensions): ExperienceAttribution {
  return {
    audienceKey: decision.audienceKey,
    audienceDefinitionVersion: decision.audienceDefinitionVersion,
    bindingId: decision.bindingId,
    bindingVersion: decision.bindingVersion,
    decisionId: decision.decisionId,
    pageKey: decision.pageKey,
    locale: decision.locale,
    schemaId: decision.schemaId,
    variantId: decision.variantId,
  };
}

function normalizePageKey(url: string | undefined, template: string): string {
  if (!url) return template;
  return routePathFromUrl(url);
}

function canonicalLocale(locale: string | null): string | null {
  if (!locale?.trim()) return null;
  try {
    return Intl.getCanonicalLocales(locale.trim())[0] ?? null;
  } catch (cause) {
    noteSwallowed("edge.service", cause);
    return null;
  }
}

function validSessionId(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized && SESSION_ID_RE.test(normalized) ? normalized : null;
}

/**
 * Initial state for a layout that **repeats** over a collection (SRV-C-03).
 *
 * A repeat names a state path (`/products`), and the renderer iterates whatever array sits there. A content-bound page needs none of this — its props are resolved from one
 * ref — but a list page has no ref, so the edge supplies the array. **Bounded by the storefront's own limit**, because an unbounded embed turns a page response into a catalogue
 * dump; the renderer's pagination story is out of scope for this fix and named as such.
 */
export const STOREFRONT_PRODUCT_LIMIT = 24;

function repeatPaths(spec: Record<string, unknown> | null): string[] {
  const elements = (
    spec as { elements?: Record<string, { repeat?: { statePath?: unknown } }> } | null
  )?.elements;
  if (!elements) return [];
  const paths: string[] = [];
  for (const element of Object.values(elements)) {
    const path = element?.repeat?.statePath;
    if (typeof path === "string") paths.push(path);
  }
  return paths;
}

async function listStateForRepeat(
  orgId: string,
  spec: Record<string, unknown> | null,
  content: ContentDocumentService,
  locale: string | null,
  defaultLocale: string | null,
): Promise<Record<string, unknown> | null> {
  const paths = repeatPaths(spec);
  if (!paths.some((path) => path === "/products" || path.startsWith("/products/"))) return null;
  const resolvedLocale = locale ?? defaultLocale;
  // No configured language: nothing localized can be listed. Public requests were gated before here.
  if (!resolvedLocale) return null;
  // Public storefront state: compose only published slices; the admin list (findByType) would leak drafts.
  const entries = await content.listPublished(orgId, "product", {
    locale: resolvedLocale,
    limit: STOREFRONT_PRODUCT_LIMIT,
  });
  const products = entries.flatMap((entry) => {
    const data = entry.data as {
      productId?: unknown;
      title?: unknown;
      price?: unknown;
      currency?: unknown;
    };
    if (typeof data?.productId !== "string") return [];
    return [
      {
        id: entry.id,
        productId: data.productId,
        title: (typeof data.title === "string" ? data.title : undefined) ?? data.productId,
        price: typeof data.price === "number" ? data.price : Number(data.price ?? Number.NaN),
        currency: typeof data.currency === "string" ? data.currency : "CAD",
      },
    ];
  });
  return { products };
}

async function mergeContentIntoSpec(
  orgId: string,
  spec: Record<string, unknown>,
  ctx: {
    contentRef: string | null;
    locale?: string;
    /** Read the working copy of the referenced content (the creator's unpublished page preview). */
    source?: "draft";
    /** Same per-request read as the route phase — never a second fetch of the same row. */
    settings: () => Promise<TenantSettingsView>;
    content: ContentDocumentService;
    /** Preview session: read the snapshot's copy of the entry, not the live one. */
    preview?: { environment: "preview"; snapshotId: string | null };
  },
): Promise<Record<string, unknown>> {
  const contentRef = ctx.contentRef;
  if (!contentRef) return spec;

  const parsed = parseContentRef(contentRef);
  if (!parsed) return spec;

  const requestSettings = await ctx.settings();
  // No implicit en-US: without a configured default there is no language to resolve localizable
  // content in. Public serving was gated before this; an exempt auth template has no content to merge.
  const locale = ctx.locale ?? requestSettings.defaultLocale;
  if (!locale) return spec;
  const stateModel = await ctx.content.resolve(orgId, parsed.type, parsed.id, locale, {
    ...(ctx.preview ?? {}),
    ...(ctx.source ? { source: ctx.source } : {}),
  });
  if (!stateModel) return spec;

  // Provider credentials live in content data; never merge them into a public spec.
  const safeState = redactAuthProviderSecrets({
    type: parsed.type,
    data: (stateModel as { data?: unknown }).data,
  });
  return resolveSpecWithState(spec, safeState as typeof stateModel);
}
