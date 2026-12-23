import { hasPermission, PERMISSIONS, type PermissionKey } from "@noname/auth";
import {
  type PreviewPageDraft,
  previewCommentDtoSchema,
  previewCommentInputSchema,
  previewCommentListQuerySchema,
  previewCommentListSchema,
  previewCommentResolveInputSchema,
  previewCommentReviewerInputSchema,
  previewDecisionTraceSchema,
  previewSessionExitSchema,
  previewSessionInputSchema,
  previewSessionMintedSchema,
  previewSessionStateSchema,
  reviewShareApprovalInputSchema,
  reviewShareCreatedSchema,
  reviewShareCreateInputSchema,
  reviewShareStatusSchema,
} from "@noname/contracts/edge";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, error, ok } from "../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../platform/org";
import { requireHumanPermission } from "../../auth/http/middleware";
import {
  createPreviewCommentService,
  type PreviewCommentService,
  type PreviewCommentStore,
} from "../comments";
import {
  assertPreviewCommentCursorPosition,
  lazyPreviewCursorCodec,
  PREVIEW_COMMENTS_CURSOR_KIND,
  type PreviewCommentCursorPosition,
  previewCommentsFingerprint,
} from "../pagination";
import { createReviewShareService, normalizeSharePath, type PreviewShareStore } from "../shares";
import {
  PREVIEW_SESSION_TTL_MS,
  type PreviewSessionClaims,
  previewCookieName,
  previewCookieSecure,
  REVIEW_SHARE_SESSION_TTL_MS,
  signPreviewSession,
  verifyPreviewSession,
} from "../token";
import {
  createPreviewTraceService,
  type PreviewAuditReader,
  type PreviewTraceService,
} from "../trace";
import { canonicalAudienceKey, canonicalLocale, canonicalSnapshotId } from "../view-context";
import { renderReviewError, renderReviewPage } from "./review-page";

/** The active preview session for this request, if the cookie is valid and unexpired. */
export function readPreviewSession(c: Context, now = Date.now()): PreviewSessionClaims | null {
  const raw = getCookie(c, previewCookieName());
  return raw ? verifyPreviewSession(raw, now) : null;
}

/**
 * The route dependencies.
 *
 * `shareStore` is injected by the composition root (`bootstrap.ts`), like every other domain's storage: the
 * preview domain must not import drizzle and must not build an adapter itself (SRV-C-08). Without it the
 * session routes still work — they need no storage — and the share routes answer 503 with a message that
 * says what is missing instead of pretending the feature exists.
 */
export interface PreviewRouteDeps {
  shareStore?: PreviewShareStore;
  /** The audit reader used to attribute a promotion in the trace. Without it the step says `unattributed`. */
  audit?: PreviewAuditReader;
  /** `preview_comments` storage. Without it the comment and trace routes answer 503. */
  commentStore?: PreviewCommentStore;
  /** Resolves and authorizes a run-scoped unpublished page draft; the client's refs are never trusted. */
  authorizePageDraft?: (input: {
    orgId: string;
    userId: string;
    permissions: readonly PermissionKey[];
    pageDraft: PreviewPageDraft;
  }) => Promise<PreviewPageDraft | null>;
  /** Test/deployment cursor codec for the paged preview comment thread. */
  cursorCodec?: CursorCodec;
  now?: () => number;
}

function setPreviewCookie(c: Context, token: string, maxAgeSeconds: number): void {
  const name = previewCookieName();
  setCookie(c, name, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.max(1, Math.floor(maxAgeSeconds)),
    // Secure (and the `__Host-` prefix that requires it) is on whenever production is configured;
    // plain HTTP dev keeps the plain name. `previewCookieSecure` derives this from the name too, so a
    // `__Host-` cookie can never be emitted without `Secure` (the browser would reject it).
    secure: previewCookieSecure(process.env, name),
  });
}

function wantsJson(c: Context): boolean {
  return (c.req.header("content-type") ?? "").includes("application/json");
}

/**
 * Everything about a review link is per-request state: the public HTML pages are never cached (a revoked
 * link must stop rendering immediately, including from a shared cache) and the JSON is tenant data.
 */
function noStore(c: Context): void {
  c.header("cache-control", "no-store");
}

function noStoreHtml(c: Context): void {
  noStore(c);
  // The link is a credential; following a link away from it must not leak the token in a Referer.
  c.header("referrer-policy", "no-referrer");
}

function shareUnavailable(c: Context) {
  noStore(c);
  return error(
    c,
    "Review links need the preview share store, which the composition root has not mounted yet",
    503,
  );
}

function commentsUnavailable(c: Context) {
  noStore(c);
  return error(
    c,
    "Preview comments need the preview comment store, which the composition root has not mounted yet",
    503,
  );
}

const UUID = z.string().uuid();

/**
 * Preview sessions and review shares, mounted at `/api/preview`.
 *
 * **Everything lives under `/api` on purpose.** In development the client (:5173) proxies only `/api/*` to the
 * edge, so a route at `/preview/enter` was not proxied at all — the enter link hit the SPA fallback and the
 * exit button could not clear the cookie. Production serves both from one origin, but a flow that only works
 * there is a flow nobody can test; `/api/preview/...` behaves the same in both.
 *
 * **Authorization is server-side on every route.** Minting needs `content:draft_write` (and `tenant:manage`
 * for the audience axis, the same permission the edge route enforces); the reviewer's routes need the signed
 * share token *and* a live row, and they never consult a session — an anonymous reviewer is the point.
 */
export function createPreviewRoutes(deps: PreviewRouteDeps = {}): Hono {
  const routes = new Hono();
  const now = deps.now ?? Date.now;
  const shares = deps.shareStore ? createReviewShareService(deps.shareStore, { now }) : null;
  const comments: PreviewCommentService | null =
    deps.commentStore && deps.shareStore
      ? createPreviewCommentService(
          { comments: deps.commentStore, documents: deps.shareStore },
          { now, ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}) },
        )
      : null;
  const traces: PreviewTraceService | null =
    deps.shareStore && shares && comments
      ? createPreviewTraceService(
          { documents: deps.shareStore, shares, comments, audit: deps.audit },
          { now },
        )
      : null;

  /**
   * Mint **and activate** in one request. The caller is authorized by its bearer token (the admin UI),
   * and the response sets the preview cookie — so the credential that authorizes is the credential that
   * arrives. The previous shape returned an `enterUrl` for a plain navigation; that navigation can only
   * carry a cookie, and the admin's JWT lives in `sessionStorage` (mirrored to a `Domain=.localhost`
   * cookie Chrome drops for subdomains), so it arrived with no credential and got 401.
   *
   * The body is the **whole view context**, not one axis: the toolbar sends locale, audience, revision and
   * environment together, so a change to any one of them can never leave a half-applied context behind.
   */
  routes.post("/sessions", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);

    const parsed = previewSessionInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid preview session", 400);
    const body = parsed.data;

    // The audience axis is an admin capability, checked here exactly as the edge route checks it: moving
    // the parameter from the URL into a cookie must not lower the bar for who may use it.
    if (body.audienceKey) {
      const admin = await requireHumanPermission(c, PERMISSIONS.TENANT_MANAGE);
      if (admin instanceof Response) return admin;
    }

    const audienceKey = canonicalAudienceKey(body.audienceKey);
    if (body.audienceKey && !audienceKey) return error(c, "Invalid preview audience", 400);
    const locale =
      body.locale === null || body.locale === undefined ? null : canonicalLocale(body.locale);
    if (body.locale && !locale) return error(c, "Invalid preview locale", 400);
    const snapshotId = canonicalSnapshotId(body.snapshotId);
    if (body.snapshotId && !snapshotId) return error(c, "Invalid preview snapshot", 400);
    let pageDraft: PreviewPageDraft | null = null;
    if (body.pageDraft) {
      if (!hasPermission(actor.permissions, PERMISSIONS.LAYOUT_DRAFT_WRITE)) {
        return error(c, "Previewing a page draft requires layout draft permission", 403);
      }
      if (!deps.authorizePageDraft) {
        return error(c, "Page draft previews are not wired on this deployment", 503);
      }
      pageDraft = await deps.authorizePageDraft({
        orgId,
        userId: actor.userId,
        permissions: actor.permissions,
        pageDraft: body.pageDraft,
      });
      if (!pageDraft) return error(c, "Page draft preview not available", 403);
      if (body.locale && locale !== pageDraft.locale) {
        return error(c, "This page draft can only be previewed in its planned locale", 409);
      }
    }
    const sessionLocale = pageDraft?.locale ?? locale;

    const { token, expiresAt } = signPreviewSession({
      orgId,
      environment: body.environment ?? "preview",
      snapshotId,
      audienceKey,
      locale: sessionLocale,
      pageDraft,
    });
    setPreviewCookie(c, token, PREVIEW_SESSION_TTL_MS / 1000);
    return created(
      c,
      parseWire(
        previewSessionMintedSchema,
        { active: true, expiresAt: expiresAt.toISOString() },
        "preview session",
      ),
    );
  });

  /**
   * Exit is deliberately **public**: it only deletes the caller's own preview cookie. The toolbar lives
   * on the storefront, where the editor's fetch carries no bearer header, and a CSRF that clears someone's
   * preview cookie accomplishes nothing an attacker can observe — it can read no data and grants nothing.
   * Requiring a session here bought no security and made the button unusable.
   */
  routes.post("/exit", async (c) => {
    // Clear under the configured name; when production switched to `__Host-`, the plain dev name may
    // also linger on a browser that visited before the deploy, so clear both.
    deleteCookie(c, previewCookieName(), { path: "/" });
    deleteCookie(c, "nn_preview", { path: "/" });
    return ok(c, parseWire(previewSessionExitSchema, { active: false }, "preview exit"));
  });

  /** Read-only probe for the toolbar; the storefront still derives preview mode from the page response. */
  routes.get("/session", async (c) => {
    const session = readPreviewSession(c, now());
    const requestOrg = getOrgId(c);
    // A cookie is host-scoped, and one tenant can be reached on more than one host: a session minted for
    // org A must never describe a context on org B's request, so the mismatch reads as "no session".
    const applies = Boolean(session) && (!requestOrg || session?.orgId === requestOrg);
    const state =
      session && applies
        ? {
            active: true,
            orgId: session.orgId,
            environment: session.environment,
            snapshotId: session.snapshotId,
            audienceKey: session.audienceKey,
            locale: session.locale,
            shareId: session.shareId,
            pageDraft: session.pageDraft,
            expiresAt: new Date(session.exp).toISOString(),
          }
        : { active: false };
    noStore(c);
    return ok(c, parseWire(previewSessionStateSchema, state, "preview session"));
  });

  /**
   * Create a review link. Authorized like minting: the person handing work to a client is the person who
   * may draft. The snapshot is required because an approval has to bind to a changeset — and it is
   * **resolved**, not merely parsed: a well-formed id for a changeset that does not exist, belongs to
   * another tenant or has already been promoted would approve nothing while looking like a review.
   */
  routes.post("/shares", async (c) => {
    if (!shares) return shareUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);

    const parsed = reviewShareCreateInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid review share", 400);
    const body = parsed.data;

    if (body.audienceKey) {
      const admin = await requireHumanPermission(c, PERMISSIONS.TENANT_MANAGE);
      if (admin instanceof Response) return admin;
    }
    const audienceKey = canonicalAudienceKey(body.audienceKey);
    if (body.audienceKey && !audienceKey) return error(c, "Invalid review audience", 400);
    const locale =
      body.locale === null || body.locale === undefined ? null : canonicalLocale(body.locale);
    if (body.locale && !locale) return error(c, "Invalid review locale", 400);
    const snapshotId = canonicalSnapshotId(body.snapshotId);
    if (!snapshotId) return error(c, "Invalid review snapshot", 400);

    const snapshot = await deps.shareStore?.getSnapshot(orgId, snapshotId);
    if (!snapshot) return error(c, "Changeset not found", 404);
    if (snapshot.state !== "open") {
      return error(
        c,
        "This changeset is no longer open; publish the current drafts to preview before sharing",
        409,
      );
    }

    const share = await shares.create({
      orgId,
      createdBy: getUserId(c) ?? "unknown",
      snapshotId,
      audienceKey,
      locale,
      path: normalizeSharePath(body.path),
      expiresInDays: body.expiresInDays,
    });
    return created(
      c,
      parseWire(
        reviewShareCreatedSchema,
        {
          shareId: share.shareId,
          path: `/api/preview/share/${encodeURIComponent(share.token)}`,
          expiresAt: share.expiresAt,
        },
        "review share",
      ),
    );
  });

  /**
   * The reviewer's link. Public by design — no session, no login redirect — because the audience is a
   * client who will not accept an account. Authorization is the signed token plus the live row: revoked,
   * expired and unknown links all stop here, and the page says which.
   *
   * Opening the link activates the view context (HttpOnly cookie) so the page it points at resolves the
   * same snapshot, locale and audience without any query string. The cookie is **clamped** to
   * `REVIEW_SHARE_SESSION_TTL_MS`: revocation can only be re-checked against the row with a lookup this
   * path does not have per request, so the window is stated rather than left at an hour.
   */
  routes.get("/share/:token", async (c) => {
    if (!shares) return shareUnavailable(c);
    const token = c.req.param("token") ?? "";
    const loaded = await shares.load(token);
    if (loaded.kind !== "ok") {
      const [status, title, message] =
        loaded.kind === "expired"
          ? [
              410,
              "This review link has expired",
              "Review links are time-limited so a forwarded link stops working.",
            ]
          : loaded.kind === "revoked"
            ? [404, "This review link is no longer available", "The agency has revoked it."]
            : [404, "This review link is not valid", "The link is incomplete or was never issued."];
      noStoreHtml(c);
      return c.html(renderReviewError(status, title, message), status as 404 | 410);
    }

    // Status first: if it cannot be read, no cookie is set, so a failure does not leave the browser in a
    // half-entered state it cannot explain.
    const status = await shares.status(token);
    if (!status) {
      noStoreHtml(c);
      return c.html(
        renderReviewError(404, "This review link is not valid", "The link could not be loaded."),
        404,
      );
    }

    // Awaited: the view record must not race the approval that may land next, and the service re-reads the
    // row so a decision written between page load and this call is preserved.
    await shares.markViewed(loaded.row.orgId, loaded.row.key);

    const remainingMs = Date.parse(loaded.record.expiresAt) - now();
    const ttlMs = Math.min(
      PREVIEW_SESSION_TTL_MS,
      REVIEW_SHARE_SESSION_TTL_MS,
      Math.max(1_000, remainingMs),
    );
    const { token: sessionToken } = signPreviewSession(
      {
        orgId: loaded.row.orgId,
        environment: "preview",
        snapshotId: loaded.record.snapshotId,
        audienceKey: loaded.record.audienceKey,
        locale: loaded.record.locale,
        // The reviewer's session is a distinct fact: the edge honours this share's audience without
        // `tenant:manage`, because the row was authorized when the share was created.
        shareId: loaded.row.key,
      },
      now(),
      ttlMs,
    );
    setPreviewCookie(c, sessionToken, ttlMs / 1000);

    noStoreHtml(c);
    // Every thread written on **this** changeset, read-only: the reviewer must be able to see the section
    // remarks they are approving against, not only the version-level notes. Carried threads from earlier
    // changesets stay in the editor (they describe a version this link is not about).
    const threads =
      (await comments?.allForSnapshot(loaded.row.orgId, loaded.record.snapshotId)) ?? [];
    return c.html(
      renderReviewPage({
        record: loaded.record,
        status,
        approvalPath: `/api/preview/share/${encodeURIComponent(token)}/approval`,
        commentsPath: `/api/preview/share/${encodeURIComponent(token)}/comments`,
        commentsEnabled: comments !== null,
        comments: threads,
      }),
    );
  });

  /** Structured state of one link: the editor's "is it approved yet" read. */
  routes.get("/share/:token/status", async (c) => {
    if (!shares) return shareUnavailable(c);
    const token = c.req.param("token") ?? "";
    const status = await shares.status(token);
    if (status) {
      noStore(c);
      return ok(c, parseWire(reviewShareStatusSchema, status, "review share status"));
    }
    const loaded = await shares.load(token);
    noStore(c);
    if (loaded.kind === "expired") return error(c, "This review link has expired", 410);
    return error(c, "Review link not found", 404);
  });

  /**
   * Revoke a link. Editor-side, authenticated: the person who handed the work out is the person who can
   * take the link back. The token names the share, the session names the tenant, and both must agree — a
   * share id from another org is indistinguishable from a missing one.
   */
  routes.post("/share/:token/revoke", async (c) => {
    if (!shares) return shareUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const token = c.req.param("token") ?? "";
    const loaded = await shares.load(token);
    if (loaded.kind !== "ok" || loaded.row.orgId !== orgId) {
      noStore(c);
      return error(c, "Review link not found", 404);
    }
    const status = await shares.revoke(orgId, loaded.row.key);
    if (!status) {
      noStore(c);
      return error(c, "Review link not found", 404);
    }
    noStore(c);
    return ok(c, parseWire(reviewShareStatusSchema, status, "review share revocation"));
  });

  /**
   * The approval action. Two callers, one authorization: the review page's HTML form (published by the
   * server) and the editor's JSON client. The server decides from the token and the row; the request body
   * only names the decision.
   */
  routes.post("/share/:token/approval", async (c) => {
    if (!shares) return shareUnavailable(c);
    const token = c.req.param("token") ?? "";
    const json = wantsJson(c);
    const body = json
      ? await c.req.json().catch(() => null)
      : await c.req.parseBody().catch(() => null);
    const parsed = reviewShareApprovalInputSchema.safeParse(body);
    if (!parsed.success) {
      noStore(c);
      if (json) return error(c, "Invalid review decision", 400);
      c.header("referrer-policy", "no-referrer");
      return c.html(
        renderReviewError(400, "That action is not valid", "Choose Approve or Request changes."),
        400,
      );
    }

    const result = await shares.decide(token, parsed.data.decision);
    if (result.kind === "ok") {
      noStore(c);
      if (json) return ok(c, parseWire(reviewShareStatusSchema, result.status, "review approval"));
      // Post/Redirect/Get: a refresh of the confirmation must not re-record the decision.
      return c.redirect(`/api/preview/share/${encodeURIComponent(token)}`, 303);
    }
    noStore(c);
    if (json) {
      if (result.kind === "expired") return error(c, "This review link has expired", 410);
      if (result.kind === "too_large") {
        return error(
          c,
          "This changeset is too large to approve: its revision cannot be verified against every document",
          409,
        );
      }
      return error(c, "Review link not found", 404);
    }
    if (result.kind === "too_large") {
      c.header("referrer-policy", "no-referrer");
      return c.html(
        renderReviewError(
          409,
          "This version is too large to approve",
          "Its contents cannot be verified against every document, so an approval would not be trustworthy. Ask the agency to split the changeset.",
        ),
        409,
      );
    }
    const [status, title, message] =
      result.kind === "expired"
        ? [
            410,
            "This review link has expired",
            "Review links are time-limited so a forwarded link stops working.",
          ]
        : result.kind === "revoked"
          ? [404, "This review link is no longer available", "The agency has revoked it."]
          : [404, "This review link is not valid", "The link is incomplete or was never issued."];
    c.header("referrer-policy", "no-referrer");
    return c.html(renderReviewError(status, title, message), status as 404 | 410);
  });

  /**
   * The reviewer's comment write (P4).
   *
   * Authorized by the **signed share token plus the live row** — the same credential and the same rule the
   * approval uses, and the reason this is not an anonymous write: a revoked or expired link stops here, the
   * changeset comes from the token rather than the body, and the author is the share itself. A reviewer
   * cannot resolve, delete, or name themselves.
   */
  routes.post("/share/:token/comments", async (c) => {
    const token = c.req.param("token") ?? "";
    const json = wantsJson(c);
    if (!comments || !shares) {
      // A browser form post must get a styled page, not a JSON 503 it would render as raw text.
      if (json) return commentsUnavailable(c);
      noStoreHtml(c);
      return c.html(
        renderReviewError(
          503,
          "Comments are not available yet",
          "This deployment has not mounted comment storage. Ask the agency.",
        ),
        503,
      );
    }
    const body = json
      ? await c.req.json().catch(() => null)
      : await c.req.parseBody().catch(() => null);
    const parsed = previewCommentReviewerInputSchema.safeParse(body);
    if (!parsed.success) {
      noStore(c);
      if (json) return error(c, "A comment needs a body (max 4000 characters)", 400);
      c.header("referrer-policy", "no-referrer");
      return c.html(
        renderReviewError(400, "That comment is empty", "Write something first, then send it."),
        400,
      );
    }
    const loaded = await shares.load(token);
    if (loaded.kind !== "ok") {
      noStoreHtml(c);
      const [status, title] =
        loaded.kind === "expired"
          ? [410, "This review link has expired"]
          : [404, "This review link is not available"];
      if (json) return error(c, title, status as 404 | 410);
      return c.html(renderReviewError(status, title, "Ask for a new link."), status as 404 | 410);
    }
    const result = await comments.add({
      orgId: loaded.row.orgId,
      snapshotId: loaded.record.snapshotId,
      pageKey: "",
      locale: loaded.record.locale,
      body: parsed.data.body,
      author: {
        kind: "reviewer",
        id: `share:${loaded.row.key}`,
        shareId: loaded.row.key,
      },
    });
    noStoreHtml(c);
    if (result.kind === "ok") {
      if (json) {
        return created(c, parseWire(previewCommentDtoSchema, result.comment, "preview comment"));
      }
      // Post/Redirect/Get: a refresh must not post the same note twice.
      return c.redirect(`/api/preview/share/${encodeURIComponent(token)}`, 303);
    }
    if (json) {
      if (result.kind === "closed") {
        return error(c, "This changeset is no longer open for comments", 409);
      }
      return error(c, "The comment could not be added", result.kind === "invalid" ? 400 : 404);
    }
    c.header("referrer-policy", "no-referrer");
    const closed = result.kind === "closed";
    return c.html(
      closed
        ? renderReviewError(
            409,
            "This version is closed for comments",
            "It has been promoted or discarded; comments belong to an open review.",
          )
        : renderReviewError(
            400,
            "That comment could not be added",
            "The comment must have a body of at most 4000 characters.",
          ),
      closed ? 409 : 400,
    );
  });

  /**
   * The editor's thread for one changeset and page.
   *
   * Reading needs `content:draft_write` — the same permission that mints a preview context and issues a
   * link. Comments are tenant data about unpublished content, so the read is authorized like the review,
   * not like a public page.
   */
  routes.get("/comments", async (c) => {
    if (!comments) return commentsUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const parsed = previewCommentListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "Invalid preview comment query",
      );
    }
    const snapshotId = canonicalSnapshotId(parsed.data.snapshotId);
    if (!snapshotId) return error(c, "Invalid preview changeset", 400);
    const pageKey = (parsed.data.pageKey ?? "").trim();
    if (pageKey.length > 200) return error(c, "Invalid page key", 400);
    const request = parsePageRequest<PreviewCommentCursorPosition>(c, {
      codec: deps.cursorCodec ?? lazyPreviewCursorCodec(),
      kind: PREVIEW_COMMENTS_CURSOR_KIND,
      fingerprint: previewCommentsFingerprint(orgId, snapshotId, pageKey),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const list = await comments.listPage({
      orgId,
      snapshotId,
      pageKey,
      limit: request.limit,
      position:
        request.position === null ? null : assertPreviewCommentCursorPosition(request.position),
    });
    if (!list) return error(c, "Changeset not found", 404);
    noStore(c);
    return ok(c, parseWire(previewCommentListSchema, list, "preview comments"));
  });

  /** Add a comment as the signed-in member. Resolving is separate so the anchor cannot be rewritten. */
  routes.post("/comments", async (c) => {
    if (!comments) return commentsUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const parsed = previewCommentInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid comment", 400);
    const snapshotId = canonicalSnapshotId(parsed.data.snapshotId);
    if (!snapshotId) return error(c, "Invalid preview changeset", 400);
    const result = await comments.add({
      ...parsed.data,
      orgId,
      snapshotId,
      author: { kind: "member", id: actor.userId },
    });
    if (result.kind === "not_found") return error(c, "Changeset not found", 404);
    if (result.kind === "closed") {
      return error(c, "This changeset is no longer open for comments", 409);
    }
    if (result.kind === "not_in_changeset") {
      return error(
        c,
        "That section is not in this changeset; publish the current drafts to preview first",
        409,
      );
    }
    if (result.kind === "invalid") return error(c, "Invalid comment", 400);
    noStore(c);
    return created(c, parseWire(previewCommentDtoSchema, result.comment, "preview comment"));
  });

  /**
   * Resolve or reopen a thread. Agency-only: the reviewer's token has no route to this, which is the P4
   * acceptance criterion "a client cannot resolve or delete".
   */
  routes.post("/comments/:id/resolve", async (c) => {
    if (!comments) return commentsUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const id = c.req.param("id") ?? "";
    if (!UUID.safeParse(id).success) return error(c, "Invalid comment id", 400);
    const parsed = previewCommentResolveInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid resolution", 400);
    const result = await comments.resolve({
      orgId,
      id,
      resolved: parsed.data.resolved,
      actorId: actor.userId,
    });
    if (result.kind === "not_found") return error(c, "Comment not found", 404);
    if (result.kind === "invalid") return error(c, "Comment not found", 404);
    noStore(c);
    return ok(c, parseWire(previewCommentDtoSchema, result.comment, "preview comment"));
  });

  /**
   * Why this changeset is (or is not) promotable — the readable decision trace.
   *
   * Admin-only, like every other preview read: it names the members, the reviewer's verdict and the
   * revision, and it exists so nobody has to impersonate a user to answer "why did this version go live".
   */
  routes.get("/changesets/:id/trace", async (c) => {
    if (!traces) return commentsUnavailable(c);
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const snapshotId = canonicalSnapshotId(c.req.param("id"));
    if (!snapshotId) return error(c, "Invalid preview changeset", 400);
    const trace = await traces.trace(orgId, snapshotId);
    if (!trace) return error(c, "Changeset not found", 404);
    noStore(c);
    return ok(c, parseWire(previewDecisionTraceSchema, trace, "preview decision trace"));
  });

  return routes;
}
