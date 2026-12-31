# Isolating tenant code from auth, admin and checkout sessions: Shopify and comparable platforms

Research date: 2026-12-31
Scope: browser-side extension and server-side tenant-code isolation patterns applicable to Noname packs
Method: primary vendor documentation, source repositories, first-party engineering blogs and PCI SSC material; no live tenant access
Read alongside: [RFC-PACK-001 §2](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md#2-the-model-six-invariants) and [ANALYSIS-DEV-ONLY-SHORTCUTS F4](../2026-11-27/ANALYSIS-DEV-ONLY-SHORTCUTS.md#p0--security-or-data-loss)

## Short answer

Shopify does not run third-party code in the JavaScript context that holds a buyer's or admin's session. Checkout UI extensions run in isolated Web Workers with declarative remote components and a mediated API bridge: they cannot read checkout HTML, cookies, or payment fields. Server-side customization is WebAssembly that Shopify invokes on a typed input/output contract with hard resource limits and no direct I/O. Embedded admin apps run on the **app's own origin** in an iframe, authenticated by a short-lived, audience-bound ID token that the app's server exchanges for a scoped access token — never the merchant's admin cookie. The deliberate exception is the storefront: theme app extensions are first-party scripts on the storefront origin and can read the page; Shopify controls them by review, escaping and deployment rules, keeps them off checkout, and is retiring ScriptTags.

Comparable platforms repeat the split: Figma isolates privileged scene API code from browser UI (iframe, null origin); Salesforce virtualizes JavaScript per namespace (LWS) and caps server-side Apex per transaction; Cloudflare runs tenant Workers in V8 isolates with cache isolation, resource caps and optional egress mediation.

The transferable rule is **capability mediation + separate execution context + server-side enforcement**, not "iframe" alone.

## Comparison

| Platform / surface | Boundary | Tenant code can access | Cannot access | Limits / residual risk | Source |
|---|---|---|---|---|---|
| **Shopify Checkout UI extension** | Web Worker separate from checkout page and other extensions; remote-DOM UI; mediated `postMessage` | Declared target APIs, Polaris components, Storefront API (unauthenticated scopes), optional `fetch`, 5-min session token | Checkout DOM/assets, payment data, parent session/cookies | Worker origin may change; network needs approval and CORS `*`; token proves claims, not request origin | [1][2][3][4] |
| **Shopify Functions** | Host-invoked Wasm; GraphQL JSON input; declarative output | Only supplied input JSON | URL invocation, filesystem API, clock/randomness, stdout/stderr, direct network | 256 KiB binary, 10 MiB memory, 512 kB stack, 11 M instructions, 128 kB input/40 kB output; no dynamic code editing | [5][6][7] |
| **Shopify embedded admin app** | Cross-origin iframe on app-owned origin; App Bridge ID token; `frame-ancestors` | Full browser APIs on its origin; its backend; scoped Admin API via access token | Admin DOM/cookies/session; other stores | App must validate claims; third-party cookies unreliable; access token is a bearer credential | [8][9][10][19] |
| **Shopify theme app extension / ScriptTag** | First-party Liquid/JS injected into storefront; no documented runtime sandbox | Storefront DOM/globals; non-`HttpOnly` storefront cookies; Liquid scope | Checkout pages; parent section fields; `content_for_*`; server internals | Not isolated from storefront session; controls are review, versioned deploy, escaping, app-owned metafields, no runtime user code, network declaration; ScriptTags deprecated | [11][12][13][14][18] |
| **Figma plugin** | Main code in a no-browser-API sandbox; UI in an iframe; message passing; manifest allowlist | Scene API (main); browser APIs only in UI iframe; allowlisted domains | DOM/`fetch` in main sandbox; scene from UI iframe; undeclared domains | UI iframe has `null` origin and needs CORS `*`; allowlist excludes resources a rendered website loads; sandbox changed after a Realms escape | [20][21][22][23] |
| **Salesforce Lightning Web Security** | Browser virtualization; per-namespace sandbox; API distortion | Own namespace's globals, cookies, storage, network | Other namespaces' globals/cookies/storage/DOM; platform code | JS-level virtualization must track browsers; same-origin iframe content remains accessible | [24][25] |
| **Salesforce Apex** | Managed server runtime with per-transaction governor limits | Data/APIs allowed by permissions; approved callouts | Arbitrary native code; unlimited CPU/heap/SOQL/DML | Sync: 100 SOQL, 150 DML, 10 MB heap, 10 s CPU; 10-min transaction | [26] |
| **Cloudflare Workers for Platforms** | V8 isolates in a dispatch namespace; untrusted mode; process/OS and Spectre defenses; optional Outbound Worker | Request/response; granted bindings; HTTP `fetch` | Other Workers' memory/cache; `request.cf`; filesystem; raw sockets | Isolates share processes; architecture relies on Cloudflare's layered defenses and patch cadence; CPU 10 ms/5 min; 128 MB | [27][28][29][30] |
| **Wasmtime / WASI** | Wasm sandbox; imports are the only capability channel; capability-based WASI filesystem | Only linked imports | Host filesystem/network/OS unless exposed | Sandbox bugs possible; Spectre mitigation ongoing; embedder designs imports/limits | [31] |

## Shopify in depth

### Checkout UI extensions

- Shopify states they run in an **isolated sandbox, separate from the checkout page and other extensions**, with no access to sensitive payment information or checkout HTML/assets, limited to exposed components and APIs. [1]
- They run in a **Web Worker** (`window`/DOM unavailable). Only `self`, `console`, timers and `fetch`/`Headers`/`Request`/`Response` are guaranteed; other globals are overwritten to `undefined` or may be overwritten. [4] [1]
- UI uses Polaris web components with **remote-dom**, rendered as native HTML by the host. Shopify's engineering post says all custom code is isolated in Web Workers, no custom code executes in the parent page, state crosses a managed `postMessage` bridge, and only limited mutations reach the host. [1] [16]
- Capabilities are declared in `shopify.extension.toml`: `api_access`, `network_access`, `block_progress`, `collect_buyer_consent`. `network_access` must be requested; because the Worker origin may change, the server must return `Access-Control-Allow-Origin: *`. [2] `api_access` grants only **unauthenticated** Storefront API scopes; Shopify handles token acquisition. [2]
- The **Session Token API** issues a signed JWT with a five-minute TTL. The server may trust only its claims, not that the HTTP request came from Shopify; CORS preflights carry no token; reject admin-issued ID tokens whose `iss` ends in `/admin`. [3] [2]
- App Proxy requests are CORS, lack `logged_in_customer_id`, and do not share the parent window session. [2]

### Shopify Functions

- Any language compiling to WebAssembly (Rust recommended). Shopify invokes functions in commerce flows and **never directly by URL**. Input is JSON from a GraphQL query; output is declarative operations for Shopify to apply. [6] [5]
- No nondeterminism (no random/clock), no stdout/stderr debugging, and the App Store disallows apps providing dynamic editing and execution of function code. [5]
- Fixed limits: 256 KiB binary, 10 MiB linear memory, 512 kB stack, 10,000 table elements, 1 kB logs. Up to 200 line items: 11 M Wasm instructions, 128 kB input, 40 kB output; dynamic limits scale with cart lines. [5]
- No network call inside the module: a separate **fetch target** returns an `HttpRequest`, Shopify executes it, and the response becomes `run`-target input. Limited to specific Functions/Enterprise custom apps with approval; unsupported APIs return `502`. No filesystem API is documented. [7]

### App Bridge and embedded admin apps

- App Home: **developer-hosted iframe** (any framework, full browser APIs, full App Bridge, direct Admin API) or **Shopify-hosted UI extension** (Preact, 64 KB, subset browser APIs, focused target APIs). [8]
- Embedded app document requests are on the app's own domain; CSP `frame-ancestors` allows only the authenticated shop's domain and `https://admin.shopify.com` (or `'none'` when standalone). [10]
- **ID tokens** (formerly session tokens) are one-minute JWTs proving the user and store, carry no permissions, and are issued to the app frontend. The backend validates `exp`/`nbf`/`aud`/`iss`/`dest`, then exchanges them for an access token; they are never sent to a Shopify API. Third-party cookies are unreliable in the admin, so ID-token auth is mandatory there. [9]
- Access tokens carry merchant-approved scopes; online tokens are narrowed to the staff member's permissions; public apps need separate approval for protected customer data. The admin session is never exposed. [19]

### Storefront, ScriptTags and origin separation

- Theme app extensions ship Liquid **app blocks/app embed blocks** and assets injected into the storefront. They **cannot render on checkout pages** and have limited Liquid scope (no `content_for_header/index/layout`; parent section `id` only). [11] [12]
- Shopify does not document them as sandboxed; guidance is to escape values, use app-owned `$app` metafields, **never serve user-written JS/HTML/CSS** to storefronts, treat runtime config as data, and declare external hosts in `[network_access]` for Shopify's storefront CSP/Report-Only policy. [15] [13] [14]
- **Script tags are deprecated**: partners can't create/update since 2026-10-01 and they stop running on storefronts 2027-03-01; they "load code that merchants can't see or turn off". Replacements are theme app extensions or web pixels. [11] [18] [15]
- **Origin separation**: the Shopify-managed checkout parent page executes only Shopify-approved scripts; pixels/extensions use iframe elements and Web Workers with a sanitised `postMessage`/Remote DOM bridge; the payment form sits in a payment-page iframe. Shopify's mechanism list includes CSP allowlisting/reporting, SRI and CSP nonces, script inventory, and payment-form isolation. [16]
- PCI DSS v4 **6.4.3** (authorize, integrity, inventory) and **11.6.1** (tamper monitoring) cover the **parent page as well as the payment page** — the standards basis for no untrusted scripts on the origin that can influence payment fields. [17] [16]

## Patterns that emerge

1. **Remove ambient authority, not just DOM selectors.** Shopify's extension has no DOM/cookie/session access; Figma's main sandbox has no browser APIs; Cloudflare Workers have no filesystem or raw-network API. Capabilities exist only as explicit imports, messages or declarations.
2. **Separate origin, cross-origin iframe, scoped cookies.** Embedded admin apps are framed from the app's own origin with per-shop `frame-ancestors`; their cookies cannot read the admin origin's. Shopify's checkout sandbox shares neither storage nor session with the parent. [2] [9] [10]
3. **Declarative extension points over DOM mutation:** remote DOM/web components, target APIs, typed Wasm input/output. The host owns layout, accessibility and payment fields.
4. **Capability declaration, approval, and scoped short-lived tokens:** TOML capabilities, unauthenticated Storefront scopes, buyer session tokens with `aud`/`iss`/`dest`, and rejection of admin-audience tokens. [2] [3]
5. **Server-side execution is host-invoked, typed and resource-limited, with no default I/O:** Wasm (Functions, Wasmtime/WASI), V8 isolates, Apex governor limits.
6. **Signed/versioned artifacts, review and revocation are distribution controls, not isolation.** ScriptTags are being removed because merchants can't see or disable them. [11] [18]
7. **Protect what remains:** CSP allowlist/reporting, SRI, nonces, script inventory, monitoring; escaping and app-owned metafields; never serve user-written code at runtime. [15] [16] [17]
8. **Separate audiences:** staff ID tokens and buyer session tokens have different `iss`/`sub`; the server enforces which it accepts; merchant consent gates `block_progress`. [3] [19]

## What this means for Noname

Verified repo facts: RFC-PACK-001 §2 already sets the right invariants — **I1** origin = authority, **I2** no third-party code on payment/auth origins with CSP `script-src 'self'`, **I3** pack token + projections instead of the visitor session, **I4** declarative default with tiered/signed/revocable code. T2 is "React in iframe, opaque origin, message API"; R1–R7 map origin split, cookie flags, pack-gateway rejection of visitor credentials, projections, signature verification and revocation. RFC §6 and ANALYSIS F4 document the current auth shape: the visitor token is JavaScript-readable (Bearer in `sessionStorage` per RFC; `Domain=.localhost` cookie without `HttpOnly` per F4). **Any same-origin tenant JS therefore equals session theft or admin-as-session action today.** R1/R3 (origin split, host-only `HttpOnly __Host-` cookie) and R4 (pack API rejects visitor credentials) must land before any code tier is enabled. [RFC §2, §4, §6; ANALYSIS F4]

**Option A — safest, recommended default: T0 declarative + T2 isolated UI only.** No tenant JS beyond an isolated runtime for public packs. T2 runs on a dedicated pack origin in a cross-origin iframe (with `sandbox` where possible), or as a Web Worker with declarative components when embedded in host UI; it never shares the host DOM, cookies or storage. Communication is an allowlisted message API; server calls use pack tokens scoped to (tenant, pack, version, visitor, capabilities, TTL) and return projections. No pack code on `auth.` or `checkout.`. This implements I1–I4, T0/T2, R1–R7 and G1/G3, and goes beyond RFC T2's wording by removing host-page DOM access, not merely changing origin. [RFC §2–§3, §9]

**Option B — server-side extension logic as T3 Wasm (Functions model).** For pricing, validation or discount logic, host-invoke a signed Wasm module with typed input and declarative output; no network/filesystem by default, no clock/randomness, deterministic, fixed instruction/memory/input/output caps. Any external call is a host-executed capability, not a module API. This keeps RFC §7's "not a general FaaS" stance: compute is a pure function of platform-supplied input. Maps to T3, RFC-WORKFLOW-007, I3/I6. [RFC §3, §7; 5][6][7][31]

**Option C — partner admin apps on an app-owned origin (App Bridge model).** Replace T1's "signed React bundle on the same origin" for hosted partners with an embedded iframe served from the partner's own origin: Noname frames it with per-tenant `frame-ancestors`, issues a short-lived ID token (`aud`, `iss`, `dest`, `sub`), and the partner backend exchanges it server-side for a scoped access token. The Noname admin cookie is never shared. Keep same-origin T1 only for self-hosted instances (RFC open question 1), and only after the origin split. Maps to T1, I1/I2, open question 1. [8][9][10][19]

Across all three: sign and version artifacts, add CSP/SRI/nonce for anything on a page, escape every tenant value (I5), and keep sub-5-minute revocation plus audit (I6/R7).

## Limits and evidence quality

- Findings are documentation-based; no live Shopify tenant or payment flow was exercised. Some capabilities are gated: checkout extension `network_access` requires approval; Functions network access is limited to specific APIs/Enterprise custom apps. [2] [7]
- Browser sandboxes are enforced by the victim's browser; they do not bound what a hostile client asks the server to do. RFC §5.1 already separates these — R4/R5 (server capability checks and projections) remain load-bearing even with T2. [RFC §5.1]
- Figma's allowlist does not restrict resources a website rendered in a plugin iframe loads; Figma replaced its Realms-shim sandbox after a privately disclosed escape (now a JS VM compiled to WebAssembly). [20] [22] [23]
- Apex and LWS are namespace/multi-tenant controls, not a generic npm sandbox. Cloudflare's isolation depends on layered process/OS sandboxing and Spectre defenses; self-hosted Node would not reproduce them. [24] [26] [29] [30]

## Sources

All URLs accessed 2026-12-31. Vendor-owned official documentation, source repositories, first-party engineering blogs, or PCI SSC.

- [1] [Checkout UI extensions](https://shopify.dev/docs/api/checkout-ui-extensions/latest)
- [2] [Enable extension capabilities for checkout](https://shopify.dev/docs/apps/build/checkout/capabilities)
- [3] [Session Token API](https://shopify.dev/docs/api/checkout-ui-extensions/latest/target-apis/platform-apis/session-token-api)
- [4] [Runtime environment — Shopify/ui-extensions](https://github.com/Shopify/ui-extensions/blob/unstable/documentation/runtime-environment.md)
- [5] [Shopify Functions API limits](https://shopify.dev/docs/api/functions/latest)
- [6] [About Shopify Functions](https://shopify.dev/docs/apps/build/functions)
- [7] [About network access for Shopify Functions](https://shopify.dev/docs/apps/build/functions/network-access)
- [8] [Apps in App Home](https://shopify.dev/docs/apps/build/app-home)
- [9] [ID tokens](https://shopify.dev/docs/apps/build/authentication-authorization/id-tokens)
- [10] [Set up iframe protection](https://shopify.dev/docs/apps/build/security/app-server/set-up-iframe-protection)
- [11] [Apps in the online store](https://shopify.dev/docs/apps/build/online-store)
- [12] [Configure theme app extensions](https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/configuration)
- [13] [Don't serve user-written code to storefronts](https://shopify.dev/docs/apps/build/security/storefront/dont-serve-user-written-code)
- [14] [Declare your app's network access](https://shopify.dev/docs/apps/build/security/storefront/declare-network-access)
- [15] [About app security](https://shopify.dev/docs/apps/build/security)
- [16] [Powering Shopify's High-Performance, PCI DSS v4 Compliant Checkout with Sandboxing](https://www.shopify.com/partners/blog/checkout-compliance)
- [17] [PCI SSC — Payment Page Security and Preventing E-Skimming supplement](https://blog.pcisecuritystandards.org/new-information-supplement-payment-page-security-and-preventing-e-skimming)
- [18] [Script tag deprecation](https://shopify.dev/docs/apps/build/online-store/script-tag-deprecation)
- [19] [About app authentication](https://shopify.dev/docs/apps/build/authentication-authorization)
- [20] [Figma — How plugins run](https://developers.figma.com/docs/plugins/how-plugins-run/)
- [21] [Figma — Making network requests](https://developers.figma.com/docs/plugins/making-network-requests/)
- [22] [Figma — How to build a plugin system on the web and also sleep well at night](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/)
- [23] [Figma — An update on plugin security](https://www.figma.com/blog/an-update-on-plugin-security/)
- [24] [Salesforce — How Lightning Web Security works](https://developer.salesforce.com/docs/component-library/documentation/en/lwc/security_lwsec_architecture.html)
- [25] [Salesforce — Access to iframe content in LWS](https://developer.salesforce.com/docs/platform/lwc/guide/security-lwsec-iframes.html)
- [26] [Salesforce — Execution governors and limits](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/apex-gov-limits.html)
- [27] [Cloudflare — How Workers for Platforms works](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/how-workers-for-platforms-works/)
- [28] [Cloudflare — Worker isolation](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/worker-isolation/)
- [29] [Cloudflare — Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [30] [Cloudflare — Workers security model](https://developers.cloudflare.com/workers/reference/security-model/)
- [31] [Wasmtime — Security](https://docs.wasmtime.dev/security.html)
