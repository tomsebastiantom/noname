# RFC — Permission Projection (what a session may see) and its boundary with flags and cohorts

> **Status:** **implemented locally 2026-11-16** · **Date:** 2026-11-16
> **Owner:** platform
> **Related:** [`PLATFORM-CONSOLE.md`](../2026-11-12/PLATFORM-CONSOLE.md) ·
> [`PLATFORM-AUDIT.md`](../2026-11-12/PLATFORM-AUDIT.md) ·
> [`TENANT-DIRECTORY.md`](../2026-11-12/TENANT-DIRECTORY.md) ·
> `skills/spec-driven-ui` · [`PERSONALIZATION-IMPLEMENTATION-PLAN.md`](../2026-09-26/PERSONALIZATION-IMPLEMENTATION-PLAN.md)
>
> **What landed (local):** capability tables + completeness test (`packages/auth`), `filter-spec` (pure, tested), edge
> wiring (`schema-permissions`, projection, `dropped[]`, `no_access` fallback), token forwarding for
> `/api/edge/schema/:site`, `NoAccessPanel` + seed, and the client rule table removed — route rules now live only in
> `@noname/auth`, nav arrives projected, and `AdminHome` links are filtered server-side. Proof: 11/11 browser checks,
> 83 unit tests, typecheck clean in auth/catalog/server/client/workers/seeding. Human operator login works
> (`op2@noname.local`). Still deferred by decision: entitlements (13). `no_access` now resolves from the shared
> layout core, so no per-org copy is required (see [`LAYOUT-CATALOGUE-RFC.md`](./LAYOUT-CATALOGUE-RFC.md) §9.6).

---

## 1. Problem

Every org-facing page is a layout document resolved through the edge schema and rendered by json-render. That pipeline
shapes the document **per session** already — audience cohorts pick a layout variant, feature flags feed conditional UI,
the editor gets drafts. **Permissions are the one session dimension that does not shape the document.**

The result is a UI that ships panels to people who cannot use them:

```
tenant admin → GET platform.localhost:5173/admin/platform
               200  /api/tenants/resolve/platform
               200  /api/auth/platform/session
               200  /api/edge/schema/platform
               403  /api/platform/tenants
               403  /api/platform/schedules
       renders: "Admin · Tenants · New tenant slug · Create · Backfill · Refresh
                 Forbidden · No tenants yet. · Schedules …"
```

The server guard is correct. The page is not. Rendering is not authorization, and today nothing between "signed in" and
"render the panel" asks whether the caller is a platform operator.

Three mechanisms can now change what a session sees — **permissions**, **flags**, **audience cohorts** — and nothing
states which one owns which question. That ambiguity is the second half of this RFC.

## 2. What already exists

| Mechanism | Where | Used for | Gap |
|---|---|---|---|
| Server guards (`requirePlatformOperator`, `denyUnless`) | `server/domains/release/platform-guard.ts`, `auth/guards.ts` | every privileged API | authority is correct; UI is not derived from it |
| `ADMIN_ROUTE_ACCESS` rule table | `client/src/auth/admin-routes.ts` | hiding **nav items** only | duplicates server rules; never blocks a page |
| `resolveAuthContextFromVerifiedPayload` | `@noname/auth` | roles + permissions for the session route | not consulted by the schema route |
| Audience cohorts → layout variant | `server/domains/edge/service.ts:62-77` | personalization | selects a document, never bounds it |
| Feature flags → `/flags/{key}` state | `server/domains/flags`, `client/platform/catalog-ui-shell.tsx` | conditional UI (`visible`, `$cond`) | client-evaluated; cannot grant or protect |
| Catalog component schemas | `packages/catalog/src/*` | props contract per component | no capability metadata |
| Bot schema cache | `workers/routes/storefront.ts` (`bot-schema:*`) | anonymous storefront HTML | must stay anonymous-only |

## 3. Evidence (observed 2026-11-14, local stack)

- Deep link as tenant admin renders the console panels and gets `403` on both platform endpoints (§1).
- Nav is role-filtered: the same admin's sidebar has **no** "Platform" entry — so normal navigation cannot reach the page;
  only a deep link can.
- `PLATFORM-CONSOLE.md` §5 claims platform human login returns `401 User.NotFound`. It no longer reproduces:

  | login name | server answer | meaning |
  |---|---|---|
  | `operator2@noname.local` | `User has not set a password` | account exists, never activated |
  | `op2@noname.local` | `Password is invalid` | account exists, ACTIVE, password set and unrecorded |
  | `nobody@noname.local` | `User could not be found` | the only genuine "not found" |

  The account named in the doc and the account that holds the role are different rows; the doc's stated cause
  (login adapter bound to the demo project's org) no longer matches the code path.
- `op2@noname.local` already holds `platform_operator` on platform project `399364357034606658`; the platform project has
  **zero OIDC applications**, while `packages/workers/wrangler.toml` still advertises
  `ZITADEL_PLATFORM_CLIENT_ID = "399599961710264429"` — an audience no token can carry.

## 4. Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | **One capability table** lives in `@noname/auth` (`COMPONENT_PERMISSIONS`, `ACTION_PERMISSIONS`, `ROUTE_PERMISSIONS`, `STAFF_PERMISSION_ANY`) | permissions are already defined there; a second table anywhere is drift by construction |
| 2 | **The edge resolver projects the document** (`filterSpecForPermissions`) using the caller's permissions | the resolver is already per-session; the client must not be trusted to hide what it was sent |
| 3 | **Rules support `any` and `all`**, not a flat list | today's table contains disjunctions (`users`, `scope`, `agents`) and "any staff permission" (`home`); a flat list cannot express them |
| 4 | **Fixed order: resolve → cohort variant → flags → authorization filter** | authorization (permissions — plus org features where they exist, decision 13) is the only hard filter; cohorts and flags may select or toggle, never grant |
| 5 | **Flags and cohorts are never authorization** | `visible` is evaluated in the browser after the payload shipped; using it as a control leaks data |
| 6 | **Atomic cutover, no temporary state**: the client rule table is deleted in the same change that starts serving projected specs; no runtime kill-switch | a half-migrated state is two sources of truth; rollback is a revert |
| 7 | **Missing classification: hidden for admin surfaces, public for core surfaces**, and a build-time completeness test requires an explicit entry for every component in the admin registry and every component used by an admin template | fail closed where a leak matters (operator tools); no boilerplate for public blocks; the test turns "forgot to classify" into a red build instead of a silent exposure |
| 8 | **Telemetry on every drop** (`component`, `permission`) | "my panel vanished" needs an answer that is not guesswork |
| 9 | **Cache the unfiltered document, never the filtered one** | per-user cache entries leak stale permissions after a revoke and multiply cardinality |
| 10 | **Projection applies to every *view*** — draft and published mode alike; the visual editor's authoring branch is exempt (decision 15) | one code path for reading; authoring is gated by `LAYOUT_DRAFT_WRITE` instead |
| 11 | **Machine principals use the same resolver** (service roles → permissions) | an agent token must not become a third, untested path |
| 12 | **The platform org check in `requirePlatformOperator` stays** | defense in depth; the projection is UX, not the boundary |
| 13 | **Entitlements are a per-org feature grant** in our data, composed as `AND` with permissions; a plan is a named bundle, never an authority. Not modelled until billing exists | the packaging question must never be answered with a per-user role — a tenant's own customers would each need it |
| 14 | **`visible` stays UX-only**; a security-relevant gate is a capability, never a flag | `visible` is evaluated in the browser after the payload shipped; two gate types would make "hidden" ambiguous |
| 15 | **Projection applies to viewing, not to authoring drafts** — the `edit` branch returns before projection and is gated by `LAYOUT_DRAFT_WRITE` | an author must be able to edit a block they may not use; hiding it from them in the editor buys nothing |
| 16 | **Three access layers, one direction**: capability (code-owned keys) → object relation (Keto) → packaging (org feature). A new domain adds keys and bundles, not a mechanism | keeps commerce, memberships and content/route access on one model; stops a fourth mechanism appearing |
| 17 | **Default visibility is tiered by registry**: unlisted `coreComponentSchemas` entries are public; unlisted `adminComponentSchemas` entries are hidden; admin classification is enforced by the completeness test, and `public: true` is a legal entry | one global default has to choose between boilerplate and silent exposure; splitting by surface pays neither — public blocks stay silent, operator surfaces fail closed and loudly |
| 18 | **Drops are counted, not audited**: a `spec_blocks_dropped_total{component,reason,principal}` counter plus a structured log for staff drops; guard `403`s are counted separately as the UI/API disagreement canary | dropping is normal filtering, not a privileged action; audit rows would bury real events under storefront traffic |
| 19 | **Root-drop returns a `NoAccessPanel` layout** (flat props, copy from the seed), not an empty shell and not a 404 | keeps the shell — nav, sign-out, a reason — and stays spec-driven; a React branch would recreate the hand-written route this RFC removes |
| 20 | **The projection runs on every template with `default = public`**, and a parity test asserts the storefront spec is byte-identical for every permission set | one code path; public blocks need no rules, so storefront output cannot silently change per role |
| 21 | **The `/admin` entry check is derived from the projected home spec**; `hasStaffAdminAccess` is deleted with the rest of the client rule table | leaving one client-side permission read keeps two sources of truth alive and invites the same drift back |

## 5. Principal model and the three access layers

A layout is projected for **a principal**, not for "a user". The same resolver must answer for a staff member, a tenant's
own customer, an agent, and a platform operator — the origin of the permissions differs, the projection does not.

| Principal | Identity from | Permissions from |
|---|---|---|
| Staff user | ZITADEL (tenant org) | ZITADEL project roles → `ROLE_PERMISSIONS` |
| End user / customer | ZITADEL (tenant org) | tenant grants, falling back to the `customer` default (`storefront:view`) |
| Agent / machine | ZITADEL service account or token exchange | service roles / scoped grants |
| Platform operator | ZITADEL (platform org) | platform project roles |

Delegation is an **intersection** (an agent acting for a user holds at most the user's permissions), and anonymous access
is an explicit `public` principal with a minimal key set — never "empty means allowed".

Access itself is three layers, applied in one direction:

| Layer | Unit | Question | Mechanism |
|---|---|---|---|
| **Capability (RBAC)** | `domain:action` key | may this principal do X? | `PERMISSIONS` in code; role bundles / grants resolve to a set |
| **Object access (ReBAC)** | relation on an object | may they this record? | Keto tuples (`Store`/`Document`/`Team`/`Collection#editors`) |
| **Packaging (entitlement)** | org feature | is it included for this org? | per-org feature grant (deferred, decision 13) |

A second domain — commerce today, memberships or content/route access later — adds permission keys and role bundles; the
mechanism does not change. Two things it must not add: a permission key per object (that is ReBAC's job) or a role per
plan (that is the entitlement's job).

## 6. Permissions vs. flags vs. cohorts — one mechanism per question

The three overlap in *effect* (all can remove UI) and differ in *authority*:

| | Permissions | Feature flags | Audience cohorts |
|---|---|---|---|
| Question | *may* this principal see it? | *should* this principal see it now? | *which* document does this principal get? |
| Enforced | server, hard filter | client + server evaluation, soft | server, selects variant |
| Failure mode | request 403 | value falls back to default | falls back to default variant |
| Safe to use as security | **yes** (with guards) | **never** | **never** |
| Evaluated | per request, from role map | per request (server) + live (client) | per request, membership |
| Attribution | guard + audit | `matchedRule`, `reason` | decision id |
| Owner | `@noname/auth` | `domains/flags` | `domains/audiences` |

Legal combinations:

- cohort picks `variant-b`, flag hides a block inside it, projection bounds the whole document — fine.
- flag hides the schedules panel from an operator — fine.
- flag **shows** a panel to a non-operator — impossible: the panel is not in their projected spec.

Illegal by decision:

- a flag or cohort used to grant a capability ("operators cohort" → operator panel);
- a `visible: false` used where the payload must not contain the data;
- per-role layout forks; use one document + projection.

**The reason this matters beyond tidiness:** with three mechanisms that can hide a block, "why is this missing?" has three
possible answers. Attribution must be per mechanism: guard/audit for permissions, `matchedRule`/`reason` for flags,
decision id for cohorts, and the drop counter for the projection.

## 7. Design

```
GET /api/edge/schema/:siteId
  ├─ identity: requireAuthenticatedUser(c)                     (existing)
  ├─ permissions: resolveAuthContextFromVerifiedPayload(...)   (same call as /api/auth/:slug/session)
  ├─ layout.resolve(org, template, variant)                    (existing; variant from cohorts)
  ├─ flags.evaluate(...)                                       (existing)
  └─ filterSpecForPermissions(spec, permissions)               (new, pure)
       • drop elements whose component/action rule is unmet
       • prune children; if the root drops → no-access layout
       • filter shell nav by ROUTE_PERMISSIONS
       • strip write actions when the write permission is missing
       • record dropped (component, permission)
  → response: spec containing only what this session may see
```

Contract:

```ts
type PermissionRule = { all?: PermissionKey[]; any?: PermissionKey[] };
COMPONENT_PERMISSIONS: Record<string, PermissionRule>;   // "PlatformTenantsAdmin": { all: [RELEASES_PLATFORM_READ] }
ACTION_PERMISSIONS:    Record<string, PermissionRule>;
ROUTE_PERMISSIONS:     Record<string, PermissionRule>;   // href prefix → rule
STAFF_PERMISSION_ANY:  PermissionKey[];                  // derived from the role→permission map
```

Rules are **optional**; the default depends on the surface (decision 17): an unlisted core component is public, an
unlisted admin component is hidden, and the completeness test requires every admin component to be classified (a
`public: true` entry is a valid classification).

Placement: `packages/auth/src/capabilities.ts`. The layout seeds stay copy and shape only — `adminPlatformSpec` does not
learn about permissions.

## 8. Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Route-level `canAccessAdminRoute` guard only | duplicates the server's rules in the client; the exact drift this RFC removes (and it still ships the payload if the guard is bypassed) |
| CSS/DOM hiding | the data is already in the response; `visible` is not a boundary |
| Per-role layout variants (`admin_platform_operator`) | copy and structure drift; N roles × M templates |
| Derive the client table from the server table "for now" | a temporary second source is still a second source |
| Runtime feature flag around the projection | a permanent kill-switch becomes a permanent second code path |
| Filter on the client after delivery | leaks the document; every client becomes a security boundary |

## 9. Migration — one atomic change

1. `@noname/auth`: capability tables + completeness test against `coreComponentSchemas` / `adminComponentSchemas`
   (decision 17).
2. `server/domains/edge/filter-spec.ts`: pure function + unit tests (drop, prune, re-root to `NoAccessPanel`, nav,
   actions, `any`/`all`) — decisions 19 and 20.
3. `edge/api.ts` + `edge/service.ts`: compute permissions, project, count drops (decision 18); contract tests at the API
   boundary.
4. Client cutover in the same change: delete `ADMIN_ROUTE_ACCESS` / `canAccessAdminRoute` /
   `adminRouteVisibleWhileLoading` / `hasStaffAdminAccess` (decision 21); nav renders the projected props; skeleton while
   the schema loads; panel permission reads (`AgentsAdminForm`) move to projected values.
5. Docs: correct `PLATFORM-CONSOLE.md` §5; state the owner table (§6 here) in `spec-driven-ui`; retire the stale
   `ZITADEL_PLATFORM_CLIENT_ID` or create the platform application it names.
6. Data: every org that can render a gated layout needs a resolvable `no_access` layout. **Implemented:** product
   chrome (`no_access`, admin panels, the shell, `login`) resolves from the shared catalogue in
   `@noname/layout-defaults`; only tenant-owned keys (`home`) are materialized per org. A fresh tenant receives `home`
   and resolves the rest from the core, so a new org cannot be missing `no_access`
   (`packages/server/src/domains/documents/services/layout-defaults.ts`). The platform org holds zero layout documents.
   The old source-org copy, `TENANT_DEFAULT_LAYOUT_ORG_ID` and `.tools/platform-layouts.sql` are removed.

   > **Superseded by [`LAYOUT-CATALOGUE-RFC.md`](./LAYOUT-CATALOGUE-RFC.md)** (implemented locally 2026-11-20). Keep
   > the requirement (every org can resolve `no_access`); the mechanism is now the shared core.

Definition of done:

- tenant admin deep link → shell + no-access panel, zero `/api/platform/*` calls;
- `rg "RELEASES_PLATFORM_READ" packages/client/src/admin` → no hits;
- contract matrix green: anonymous / analyst / editor / tenant admin / operator × `admin_home`, `admin_platform`,
  `admin_orders`;
- storefront specs byte-identical for every permission set.

## 10. Risks

| Risk | Mitigation |
|---|---|
| A wrong rule removes a nav item | completeness test + per-role browser smoke; revert is one commit |
| Role resolution cost on every schema request | claims-first; measure; TTL cache only if the fallback path is hot |
| Flag/cohort variant containing a panel above the caller's rights | projection runs after variant selection; a variant can never grant |
| Draft/editor regression | editor in the contract matrix; write permission required |
| Silent over-filtering | parity canary: operator projected spec ≡ unprojected spec |
| Stale per-user cache | rule 9: cache unfiltered only |

## 11. Open questions

**Resolved in this revision:** per-tenant capability overrides → decision 13 (org feature axis, deferred, never in the
permission table); server-side `visible` → decision 14 (policy: no, a security gate is a capability); tenant-defined roles
inside ZITADEL → non-goal (one shared tenant project makes any new role global, and grants are per user while packaging
is per org); public-vs-privileged default → decision 17 (tiered by registry); drop telemetry → decision 18 (counter +
staff log, no audit); root-drop fallback → decision 19 (`NoAccessPanel`); storefront scope → decision 20 (every template,
`default = public`, parity test); nav after cutover → decision 21 (derived from the spec, `hasStaffAdminAccess` deleted).

**The contract is closed. Nothing below blocks implementation.**

Open, and deliberately left until the cutover is merged:

1. **Agent principals.** Do agents resolve through service roles exactly like operators (today's path), or get a distinct
   scoped capability set? Today's path works and is already tested; a distinct set is a resolution-layer change, not a
   projection change.
2. **Nav caching.** Per-session nav — cache by permission-set hash, or leave uncached? Measure first; the schema request
   is cheap and the per-user key cardinality is the risk.
3. **CI drift gate.** Beyond the completeness test, should a `COMPONENT_PERMISSIONS` diff require a platform reviewer
   (CODEOWNERS on one file)?

## 12. Appendix — anchors

| Concern | File |
|---|---|
| Platform guard | `packages/server/src/domains/release/platform-guard.ts` |
| Session permission resolution | `packages/server/src/domains/auth/routes/session.ts:25` |
| Edge schema route | `packages/server/src/domains/edge/api.ts:13` |
| Edge resolver | `packages/server/src/domains/edge/service.ts:35-192` |
| Pure spec transform precedent | `packages/server/src/domains/edge/resolve-spec.ts` |
| Client rule table (to delete) | `packages/client/src/auth/admin-routes.ts` |
| Nav filtering (to delete) | `packages/client/src/admin/components/shell/AdminHome.tsx:56` |
| Flags → state mirror | `packages/client/src/platform/catalog-ui-shell.tsx:79-87` |
| Flag contract | `packages/server/src/domains/flags/ports.ts` |
| Platform layout seed | `packages/seeding/src/profiles/platform/demo-specs.ts:816` |
