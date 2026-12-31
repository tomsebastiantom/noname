# Tenant domain topology — storefront, admin, checkout and auth

**Date:** 2026-12-31
**Status:** owner-approved direction; not implemented
**Related:** [Encrypted-cookie session ADR](ADR-ENCRYPTED-COOKIE-SESSION.md) · [Login session fix](LOGIN-SESSION-FIX.md) · [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md) · [RFC-PACK-001](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md)

**Scope:** domain/origin layout for a tenant slug (for example `yogastore`), its storefront, admin, checkout and auth. DNS/certificate migration and code changes are future work. This document does not claim any host or tenant-code implementation is done.

## Decision in one box

`yogastore` is a **tenant/storefront name**, not the host that holds the admin session.

| Surface | Host | Tenant routing | Runs tenant code? |
|---|---|---|---|
| Tenant storefront | `yogastore.<storefront-domain>` and/or a merchant custom domain | Host resolves the tenant | **Yes**, only here (T2/T1 rules; see below) |
| Tenant admin | `admin.<platform-domain>/store/yogastore` | Authenticated session + path/slug | No |
| Platform staff admin | `platform.<platform-domain>` (if separate) | Staff session | No |
| Auth | ZITADEL issuer, or `auth.<platform-domain>` | Per request / callback | No |
| Checkout | `checkout.<platform-domain>`, or `checkout.<merchant-domain>` pointing at the platform | Cart/order/session context | No |
| Admin/storefront APIs | Same origin as the surface using them | Session | Only pack APIs on the storefront origin, with pack tokens |

`<platform-domain>` (Noname-operated admin/auth/checkout site) and `<storefront-domain>` (Noname-managed tenant storefront base) should be **different registrable domains** where feasible. A merchant custom domain is naturally a different site.

## Shopify precedent

Shopify's layout:

- **Admin** is the platform domain: log in at `shopify.com/admin` / `admin.shopify.com`; the store is selected by the account/store handle. It is not a path under the storefront or custom domain ([Shopify admin](https://help.shopify.com/en/manual/shopify-admin)).
- **Storefront** is `yourstore.myshopify.com` by default and can be replaced or supplemented by a merchant custom domain such as `www.example.com` ([Domains](https://help.shopify.com/en/manual/domains)).
- **Checkout** is Shopify-hosted and platform-controlled, but it is **not always a separate origin** from the storefront. A headless store can keep its storefront on `example.com` and put Shopify checkout on `checkout.example.com` (a CNAME to `shops.myshopify.com`) ([Hydrogen go-live](https://shopify.dev/docs/storefronts/hydrogen/deploy/go-live)); standard guest checkout can remain on the store's own domain, and Shop Pay can move checkout to `shop.app` ([Shopify community thread](https://community.shopify.dev/t/checkout-domain-name-shop-app/39173)).

Why this is safe:

- `admin.shopify.com` and `yourstore.myshopify.com` are different **sites**; merchant custom domains are different sites too. The admin cookie cannot be read by the storefront, and SameSite does not attach it to ordinary cross-site storefront requests.
- Checkout is platform-controlled. When it is placed on `checkout.example.com`, it is a separate **origin** from the storefront and the merchant's storefront/theme code does not run there. Shopify can run sandboxed Checkout UI extensions — including third-party app extensions — in its own worker sandbox; it does not load the merchant's theme code at checkout ([tenant-code research](../research/2026-12-31-tenant-code-isolation-shopify.md)). Its checkout session is separate from admin/storefront sessions.
- Storefront app/theme code is allowed only on the storefront origin. It cannot render or run on checkout/admin.

The transferable rule for Noname: **the tenant's customer-facing domain is the storefront; the control plane lives on the platform's own admin domain; checkout is its own origin with no tenant code.** Shopify itself does not always move checkout to a separate origin, but it keeps checkout platform-controlled and does not run storefront/theme code there.

## Other SaaS precedent

- **Wix:** the dashboard is a Wix-hosted management hub; a customer-owned domain is connected to and served from a Wix site ([Wix dashboard](https://support.wix.com/en/article/about-your-wix-dashboard), [Wix connecting a domain](https://support.wix.com/en/article/connecting-a-domain-to-wix-using-the-pointing-method)).
- **Squarespace:** login/account management is at `squarespace.com` / `account.squarespace.com`; the public site is reached at the customer's domain ([Squarespace login help](https://support.squarespace.com/hc/en-us/articles/206537207-I-can-t-log-in)).

These are the same split: vendor control-plane domain for administration, customer/tenant domain for the public site. A tenant-specific admin subdomain is not required; a shared admin host with the tenant in the path/session is simpler and matches Shopify.

## Proposed Noname map for `yogastore`

```
admin.<platform-domain>/store/yogastore     tenant admin UI + admin BFF/API
platform.<platform-domain>                  platform staff admin (optional separate host)
auth.<platform-domain> or ZITADEL issuer    sign-in/auth endpoints
checkout.<platform-domain>                  checkout (platform code only)
yogastore.<storefront-domain>               tenant storefront
yogastore.com                               merchant custom domain → same storefront
```

1. **Storefront.** `yogastore.<storefront-domain>` and every connected custom domain resolve the tenant from the request host and serve only the customer-facing storefront. This is the only surface where tenant/theme code may run. Public code is T2 (isolated iframe/Worker + pack token); T1/private same-origin code is restricted to non-admin, non-checkout storefront surfaces; T3 server logic is Wasm/capability mediated.
2. **Admin.** `admin.<platform-domain>/store/yogastore` serves all tenant admins from one platform host. The authenticated session plus the slug/path selects the tenant. The admin host never serves tenant code and never accepts a tenant custom domain as an admin origin. A storefront "Admin" link may redirect here.
3. **Platform staff admin.** If staff and tenant-admin authorities differ, use `platform.<platform-domain>`; keep its cookie host-only and its routes separate from tenant admin.
4. **Checkout.** Prefer `checkout.<platform-domain>` for a single hardened origin. If branded checkout on the merchant's domain is required, `checkout.<merchant-domain>` may CNAME to the platform as Shopify does. It is **same-site with the storefront**, so "platform code only" is not sufficient by itself: it must also enforce the same host-only cookie, exact Origin + CSRF on unsafe requests, CORS allowlist and ticketed WS/SSE rules. It loads no tenant scripts/HTML/CSS and must not reuse the storefront/admin cookie. The central host is simpler and avoids tenant DNS/content ownership risk.
5. **Auth.** ZITADEL (or a platform auth host) owns sign-in. Register explicit redirect URIs per surface/admin host (and storefront/custom domains only if login is offered there); never use wildcard redirects. The current external-IdP redirect is hard-coded to `localhost:5173` ([oauth.ts](../../packages/client/src/auth/oauth.ts)) and must be fixed per host when this lands.
6. **APIs/BFF.** Keep each surface's API on the **same origin** as its UI: admin `/api` on `admin.<platform-domain>`, storefront `/api` on the storefront host, checkout `/api` on checkout. Do not expose the admin API on the storefront host. Do not put admin UI and its API on different hosts without an explicit CORS/cookie design.
7. **Cookies.** The stateless encrypted-cookie session in the [ADR](ADR-ENCRYPTED-COOKIE-SESSION.md) is **host-only per host**: admin session on the admin host, storefront customer session on the storefront host, checkout session on checkout. No `Domain=<parent>` cookie; no `Domain=.localhost`; no cookie shared across surfaces.

## Tenant routing rules

- **Storefront:** resolve tenant from the request host (`yogastore.<storefront-domain>` or a verified custom-domain alias). Custom domains are aliases for the storefront only.
- **Admin:** never derive tenant authority from a tenant-controlled host. Resolve from the authenticated session and the slug/path (`/store/yogastore`), and authorize the user for that tenant. A tenant custom domain must not serve an admin UI.
- **Checkout:** tenant/order comes from the cart/order/session token. It does not rely on admin auth and does not share the admin cookie.
- **DNS/TLS:** platform hosts use platform certificates. Storefront custom domains use verified DNS/CNAME and platform-managed certificates. A tenant cannot point its domain at the admin host to obtain an admin certificate/UI.

## Same-site warning (do not skip)

Different hosts are different origins, but `yogastore.<platform-domain>` and `admin.<platform-domain>` would be the **same site**:

- A host-only admin cookie is not readable by storefront JS and is not sent to the storefront host.
- Storefront JS can still send `fetch(..., { credentials: "include" })` or a WebSocket **to** `admin.<platform-domain>`; the browser may attach the admin cookie because the target host matches.
- `SameSite=Lax`/`Strict` does not help between sibling subdomains (they are same-site).
- Simple/form/WebSocket requests may still be sent; CORS preflight can block non-simple requests, but CORS is not CSRF protection and WebSocket is not protected by CORS.

Therefore:

- Put admin on a platform domain **separate from the tenant storefront base** where feasible (Shopify's `shopify.com` vs `myshopify.com`/custom domain).
- Regardless, the admin server must reject cross-origin cookie use: require an exact `Origin` match on unsafe cookie-authenticated requests (POST/PUT/PATCH/DELETE) and WebSocket upgrades, use CSRF tokens on mutations, keep GETs safe/idempotent and rely on SameSite plus Fetch Metadata, allow CORS only from the admin origin, and require short-lived tickets for WS/SSE (`collab_ticket`, notification `stream_ticket`; the flags stream ticket is an anonymous org-scoped capability, not admin auth).
- Checkout on a tenant subdomain (`checkout.example.com`) is same-site with the storefront. "Platform code only" is not sufficient by itself: tenant/storefront JS can send credentialed requests to checkout; the host-only cookie prevents reading, not ambient requests. Use a tenant-subdomain checkout only if it serves no tenant HTML/CSS/JS **and** enforces the same host-only cookie, exact Origin + CSRF on unsafe requests, CORS allowlist and ticketed WS/SSE rules; otherwise use a central platform checkout host.
- If admin and storefront share a parent site because of a product constraint, the Origin/CSRF/ticket rules are mandatory, not optional.

## What this means for the current `yogastore` URL

- `yogastore.<storefront-domain>` is the tenant's storefront/customer domain; keep it customer-facing.
- `yogastore.<storefront-domain>/admin` is removed or hard-redirected to `admin.<platform-domain>/store/yogastore` once the admin host exists; it must not render the admin.
- The tenant admin URL lives on the platform admin host; `yogastore` is the tenant slug, not a shared cookie domain.
- `yogastore` custom-domain customers still use the same admin URL on the platform host.

## Out of scope / deferred

- DNS/CNAME migration, certificate issuance, host-based routing and the actual admin host split.
- ZITADEL client/redirect-URI changes and the localhost redirect fix.
- Tenant-code isolation implementation; see the [tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md) and [RFC-PACK-001](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md). Tenant code must not run on admin/auth/checkout; the admin host split is required before enabling tenant code on the storefront origin.
- Server-side session store, per-device revocation and active-session management; see the [session ADR](ADR-ENCRYPTED-COOKIE-SESSION.md).

## Acceptance checks for the future implementation

1. Requesting `https://yogastore.<storefront-domain>/admin` renders no admin UI (redirect/404); the admin is reachable only on `admin.<platform-domain>/store/yogastore`.
2. The admin cookie is host-only to the admin host and is absent from storefront requests; the storefront cookie is absent from admin requests; checkout has its own cookie; no cookie has a shared `Domain`.
3. A credentialed `fetch`/form from the storefront origin to an admin mutation, or to a checkout mutation, is rejected by the same `Origin`/CSRF/CORS/ticket rules; a WebSocket without a valid ticket closes `4401`; a notification SSE without a ticket returns `401` and the BFF does not inject `Authorization` there.
4. A verified custom domain resolves only the storefront tenant; it cannot serve the admin host/UI or obtain an admin session cookie.
5. `checkout.<platform-domain>` (or `checkout.<merchant-domain>` CNAME) serves platform checkout code only, no tenant scripts/HTML/CSS, does not share the storefront/admin cookie, and rejects cross-origin credentialed checkout requests via Origin/CSRF/CORS/tickets.
6. ZITADEL redirect URIs are explicit per host; a callback issued to the admin host cannot be replayed on the storefront host and vice versa.
7. Tenant selection on the admin host uses session + path/slug; a forged `Host`/`x-org-id` header alone does not change the tenant authority.

## References

- [Shopify admin](https://help.shopify.com/en/manual/shopify-admin), [Shopify domains](https://help.shopify.com/en/manual/domains), [Hydrogen go-live: checkout subdomain](https://shopify.dev/docs/storefronts/hydrogen/deploy/go-live), [Shop Pay/checkout domain note](https://community.shopify.dev/t/checkout-domain-name-shop-app/39173)
- [Wix dashboard](https://support.wix.com/en/article/about-your-wix-dashboard), [Wix connecting a domain](https://support.wix.com/en/article/connecting-a-domain-to-wix-using-the-pointing-method), [Squarespace login/account](https://support.squarespace.com/hc/en-us/articles/206537207-I-can-t-log-in)
- [Encrypted-cookie session ADR](ADR-ENCRYPTED-COOKIE-SESSION.md), [Login session fix](LOGIN-SESSION-FIX.md)
- [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md), [RFC-PACK-001](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md)
