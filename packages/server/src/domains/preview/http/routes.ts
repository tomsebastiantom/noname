import { PERMISSIONS } from "@noname/auth";
import {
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
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, error, ok } from "../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../platform/org";
import { requireHumanPermission } from "../../auth/http/middleware";
import { createReviewShareService, normalizeSharePath, type PreviewShareStore } from "../shares";
import {
  PREVIEW_SESSION_TTL_MS,
  type PreviewSessionPayload,
  previewCookieName,
  previewCookieSecure,
  REVIEW_SHARE_SESSION_TTL_MS,
  signPreviewSession,
  verifyPreviewSession,
} from "../token";
import { canonicalAudienceKey, canonicalLocale, canonicalSnapshotId } from "../view-context";
import { renderReviewError, renderReviewPage } from "./review-page";

/** The active preview session for this request, if the cookie is valid and unexpired. */
export function readPreviewSession(c: Context, now = Date.now()): PreviewSessionPayload | null {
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

    const { token, expiresAt } = signPreviewSession({
      orgId,
      environment: body.environment ?? "preview",
      snapshotId,
      audienceKey,
      locale,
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
    return c.html(
      renderReviewPage({
        record: loaded.record,
        status,
        approvalPath: `/api/preview/share/${encodeURIComponent(token)}/approval`,
      }),
    );
  });

  /** Machine-readable state of one link: the editor's "is it approved yet" read. */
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
      return error(c, "Review link not found", 404);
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

  return routes;
}
