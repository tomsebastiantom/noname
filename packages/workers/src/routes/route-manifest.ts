/**
 * What a path *is* — one table.
 *
 * Four tables used to answer this independently (`PUBLIC_ROUTES`, the proxy's path checks, `siteIdFromPath`,
 * `strip-public-org`), so adding a tenant-scoped route meant editing four files and missing one failed silently: a
 * path could be public for auth, yet resolve its org from Host instead of the path, while leaving a client `orgId`
 * in the forwarded body (WRK-05).
 *
 * Every entry declares the whole policy. The concerns derive from this table; none of them re-derives the path.
 */
import { MCP_ENDPOINT_PATH } from "@noname/contracts/mcp";

export interface RoutePolicy {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "*";
  pattern: RegExp;
  /** Skip the JWT requirement entirely (anonymous caller). */
  public: boolean;
  /** A presented credential must still validate, but is not required. */
  optionalAuth: boolean;
  /**
   * Treat a failed optional credential as anonymous instead of rejecting the request.
   *
   * Public browser-ingest batches may carry a stale or expired token from SDK storage. Losing
   * the batch is worse than attributing it anonymously; no identity is asserted on this path.
   */
  anonymousOnInvalidCredential?: boolean;
  /**
   * Forward the caller's own credential to the origin.
   *
   * Absent means the lane's default: `optionalAuth` lanes are **assertion-only** (the edge-signed identity is the
   * origin's whole contract, so no bearer crosses the hop), every other lane forwards it (the origin is the only
   * verifier). Set it explicitly where both are true — a lane that must validate a presented credential *and* give
   * the origin the credential it authorizes by (E-06: `commerce.checkout` takes a publishable key from a guest and
   * the caller's own token from a signed-in owner, and the origin is the only authority for the second).
   */
  forwardCredential?: boolean;
  /** Where the tenant comes from: a path capture named `siteId`, the Host header, or the JWT. */
  orgFrom: "path" | "host" | "jwt" | "none";
  /** Drop a client-supplied `orgId` before forwarding (the edge resolved the org). */
  stripOrg: "body" | "query" | "none";
  /** The slug-resolution entry point itself: no org required, no org to sign. */
  resolveSlug: boolean;
  /** Forward the browser session id to the origin (schema reads and render attribution). */
  forwardSessionId: boolean;
  /**
   * The origin performs a multi-step identity-provider flow for this lane. Use the auth-upstream
   * budget instead of the generic origin budget so a slow credential check is not cut off by the
   * edge before the IdP answers (including its intentional delay for failed passwords).
   */
  authFlow?: boolean;
}

const GET = "GET" as const;
const POST = "POST" as const;

export const ROUTE_POLICIES: readonly RoutePolicy[] = [
  // --- storefront + tenant discovery (anonymous) -------------------------------------------------
  {
    method: GET,
    pattern: /^\/api\/edge\/schema\/(?<siteId>[^/]+)$/,
    public: true,
    optionalAuth: true,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: true,
  },
  {
    method: GET,
    pattern: /^\/api\/tenants\/resolve\/(?<siteId>[^/]+)$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: true,
    forwardSessionId: false,
  },
  // F4 D7 / L44: the edge's per-site redirect map read. Public like the schema read beside it — a redirect is
  // storefront data, the caller is an anonymous browser via the edge, and the tenant comes from the path. The edge
  // signs the call; the origin answers only a *published* map and validates it against the documents model.
  {
    method: GET,
    pattern: /^\/api\/edge\/redirects\/(?<siteId>[^/]+)$/,
    public: true,
    optionalAuth: true,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/tenants\/(?<siteId>[^/]+)\/bootstrap$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- auth flows (anonymous; org from the path segment) -----------------------------------------
  {
    method: GET,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/config$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/idp\/[^/]+\/start$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/login$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/register$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/password-reset\/request$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/password-reset\/confirm$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/mfa\/verify$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  {
    method: POST,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/callback$/,
    public: true,
    optionalAuth: false,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
    authFlow: true,
  },
  /**
   * The stable avatar read (L60, RFC D4/D12).
   *
   * The **origin** decides whether this is team-only or public (`auth.avatarVisibility`), so the edge must not require a
   * token: doing that would 401 a public avatar before the origin could answer. `optionalAuth` still validates a token
   * that is presented, and `forwardCredential: true` hands that token to the origin, which is the authority for team mode;
   * an anonymous request is signed with the edge's empty identity, exactly like the schema read. The tenant comes from the
   * path (that is the `:org` the origin resolves), never from the Host.
   */
  {
    method: GET,
    pattern: /^\/api\/auth\/(?<siteId>[^/]+)\/users\/[^/]+\/avatar$/,
    public: true,
    optionalAuth: true,
    forwardCredential: true,
    orgFrom: "path",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- browser SDK ingest (anonymous; org from Host, client orgId stripped) -----------------------
  {
    method: POST,
    pattern: /^\/api\/analytics\/track$/,
    public: true,
    // A presented bearer validates at the edge and its verified actor is asserted to the origin.
    // The origin never trusts the browser-supplied userId; anonymous callers stay anonymous.
    optionalAuth: true,
    anonymousOnInvalidCredential: true,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/analytics\/error$/,
    public: true,
    optionalAuth: true,
    anonymousOnInvalidCredential: true,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/analytics\/replay$/,
    public: true,
    optionalAuth: true,
    anonymousOnInvalidCredential: true,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/flags\/evaluate$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- flags: public metadata, SSE, ticket minting -----------------------------------------------
  {
    method: GET,
    pattern: /^\/api\/flags\/public$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/flags\/stream$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "query",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/flags\/stream\/ticket$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- provider callbacks (public; the provider's own signature is the credential) ---------------
  {
    method: POST,
    pattern: /^\/api\/webhooks\/inbound\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/notifications\/webhooks\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/notifications\/unsubscribe\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/notifications\/unsubscribe\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/notifications\/contact\/timezone$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  // The form password gate (RFC-FORM-003 §5.3): a visitor has no account and the password is the credential. The
  // origin verifies it, rate-limits per form per address and answers a short-lived signed token; the edge only
  // admits the path and forwards the tenant.
  {
    method: POST,
    pattern: /^\/api\/forms\/public\/[^/]+\/password$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/integrations\/nango\/webhook$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/integrations\/nango\/incoming$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- capabilities: publishable key at origin; **checkout only** also accepts an optional JWT ----
  //
  // Checkout is the one capability a storefront caller reaches with either credential, so it is the one public route
  // that must both validate a presented credential here and hand it to the origin: the origin's capability gate
  // authorizes a signed-in actor by re-verifying that actor's token (`requireAuthenticatedActor`), and it cannot
  // authorize an actor from the edge-signed identity alone unless this deployment has configured the (optional)
  // identity assertion. Declaring `optionalAuth` without `forwardCredential` — the previous shape — told the proxy
  // "assertion-only", so the origin got a user id it could not verify and answered 401 to every signed-in checkout
  // (E-06). A guest caller is still anonymous here: no credential is presented, nothing is forwarded, and the origin
  // verifies the publishable key itself.
  {
    method: POST,
    pattern: /^\/api\/capabilities\/commerce\.checkout$/,
    public: true,
    optionalAuth: true,
    forwardCredential: true,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/capabilities\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  // --- MCP endpoint: the caller's bearer is forwarded so the origin can resolve an external connection credential
  //     (`nmec_`, connection-only — never a user JWT or publishable key) and enforce its explicit grants. The path
  //     constant is the one source. ---
  {
    method: POST,
    pattern: new RegExp(`^${MCP_ENDPOINT_PATH}/?$`),
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- workflow API (A3): the external surface. Anonymous-capable, the caller's credential forwarded so the
  //     origin is the only authority — a session JWT it verifies itself, or a scoped workflow token it verifies
  //     against its own key and revocation row. The edge must **not** parse the credential (an `nnwf_` value is not
  //     a JWT) and must **not** strip it: `public: true, optionalAuth: false` is that combination, the same shape the
  //     MCP endpoint uses for the same reason. Only the seven operations whose `auth` is `either` are listed; the
  //     authoring and token-management routes stay behind the JWT gate (their callers are the admin panel).
  {
    method: GET,
    pattern: /^\/api\/workflows\/runs$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/workflows\/runs$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/workflows\/runs\/[^/]+$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/workflows\/runs\/[^/]+\/events$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/workflows\/runs\/[^/]+\/resume$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/workflows\/runs\/[^/]+\/cancel$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/workflows\/events$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "body",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- self-serve signup (G3): the tenant acquisition path, anonymous by definition -----------------
  // A person with no tenant and no session is exactly the caller, so an authenticated-by-default entry here
  // would answer 401 at the edge before the origin ever saw the request (which is what happened before these
  // entries existed: the client posts to a relative /api path, the dev proxy targets this worker, and every
  // "Create my site" click died at the gate). The org comes from the **Host** — the platform host resolves to
  // `PLATFORM_ORG_ID`, which is the org that owns the signup mail — and nothing is stripped, because the bodies
  // carry an email and a slug, never an `orgId`.
  {
    method: POST,
    pattern: /^\/api\/signup\/?$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/signup\/verify\/?$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/signup\/status\/?$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/signup\/retry\/?$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/signup\/slug\/?$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- render attribution (authenticated; forwards the session id) --------------------------------
  {
    method: POST,
    pattern: /^\/api\/edge\/experience\/rendered$/,
    public: false,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: true,
  },

  // --- preview exit: deletes only the caller's own cookie ------------------------------------------
  {
    method: POST,
    pattern: /^\/api\/preview\/exit$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- preview review links: the reviewer has no account by design --------------------------------
  //
  // A review link is handed to a client who will not accept an account, so these three are public and
  // carry their own credential: the signed share token in the URL, verified at the origin against the
  // row. `orgFrom: "host"` because the link is opened on the tenant's host — the token names the org and
  // the origin checks they agree with the request's tenant.
  //
  // Deliberately **not** here: `POST /api/preview/sessions` and `POST /api/preview/shares` (an editor
  // must present a JWT — the origin authorizes draft write), and `POST /api/preview/share/:token/revoke`
  // (editor-only, same reason). Leaving them undeclared means the JWT gate applies, which is the intent.
  {
    method: GET,
    pattern: /^\/api\/preview\/session$/,
    public: true,
    // A presented editor token must still validate; an anonymous caller gets `{active:false}`.
    optionalAuth: true,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/preview\/share\/(?<token>[^/]+)$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/api\/preview\/share\/(?<token>[^/]+)\/status$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: POST,
    pattern: /^\/api\/preview\/share\/(?<token>[^/]+)\/approval$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },

  // --- operational endpoints --------------------------------------------------------------------
  {
    method: GET,
    pattern: /^\/health$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/ready$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
  {
    method: GET,
    pattern: /^\/\.well-known\/jwks\.json$/,
    public: true,
    optionalAuth: false,
    orgFrom: "none",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
];

/** The policy for this method+path, or `null` when the route is authenticated (the default). */
export function policyFor(method: string, pathname: string): RoutePolicy | null {
  const upper = method.toUpperCase();
  for (const policy of ROUTE_POLICIES) {
    if (policy.method !== "*" && policy.method !== upper) continue;
    if (policy.pattern.test(pathname)) return policy;
  }
  return null;
}

/** The `siteId` capture for a policy that takes the org from the path. */
export function siteIdFromPolicy(policy: RoutePolicy, pathname: string): string {
  if (policy.orgFrom !== "path") return "";
  const match = policy.pattern.exec(pathname);
  return match?.groups?.siteId?.trim() ?? "";
}

export function isPublicRoute(method: string, pathname: string): boolean {
  return policyFor(method, pathname)?.public ?? false;
}

export function isResolveSlugRoute(pathname: string): boolean {
  return policyFor(GET, pathname)?.resolveSlug ?? false;
}

export function prefersOptionalAuth(method: string, pathname: string): boolean {
  return policyFor(method, pathname)?.optionalAuth ?? false;
}

/**
 * Does the edge forward the caller's own credential to the origin?
 *
 * One rule, used by the proxy and by the tests that pin it: an assertion-only lane (`optionalAuth`, and not marked
 * `forwardCredential`) keeps the bearer at the edge because the edge-signed identity is the origin's contract; every
 * other lane — an authenticated route or a credential-neutral public one — forwards it, because the origin is the only
 * verifier. Undeclared routes are authenticated, so they forward.
 */
export function forwardsCredential(method: string, pathname: string): boolean {
  const policy = policyFor(method, pathname);
  if (!policy) return true;
  return policy.forwardCredential ?? !policy.optionalAuth;
}

/**
 * The origin's avatar upload ceiling, mirrored on the edge: 5 MB of file plus multipart framing (L60).
 *
 * The proxy rebuilds headers and forwards the body as a stream, so a proxied upload arrives chunked with no
 * `Content-Length`. When the caller *does* declare one, the edge can either refuse an oversized upload without sending a
 * byte upstream or pass the declared length on so the origin's own guard applies. The origin also caps the stream itself;
 * this is the cheap half of the rule, not the only one.
 */
export const AVATAR_UPLOAD_BODY_LIMIT_BYTES = 5 * 1024 * 1024 + 64 * 1024;

const AVATAR_UPLOAD_PATH = /^\/api\/auth\/[^/]+\/me\/avatar$/;

export type AvatarUploadBodyDecision =
  | { kind: "none" }
  | { kind: "too_large"; declaredBytes: number }
  | { kind: "declared"; declaredBytes: number };

export function avatarUploadBodyDecision(
  method: string,
  pathname: string,
  contentLength: string | undefined,
): AvatarUploadBodyDecision {
  if (method.toUpperCase() !== "POST" || !AVATAR_UPLOAD_PATH.test(pathname))
    return { kind: "none" };
  const declared = Number.parseInt(contentLength ?? "", 10);
  if (!Number.isFinite(declared) || declared <= 0) return { kind: "none" };
  if (declared > AVATAR_UPLOAD_BODY_LIMIT_BYTES) {
    return { kind: "too_large", declaredBytes: declared };
  }
  return { kind: "declared", declaredBytes: declared };
}
