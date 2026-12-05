# Discoveries — defects found while building or verifying

One row per observation, classified per [AGENT-OPERATING-CONTRACT §6b](../AGENT-OPERATING-CONTRACT.md). A row
with no class, severity, owner or target is an **open triage item**, not a decision. The coordinator writes here;
lanes may add a row for something outside their scope but do not fix it.

| ID | Found | Surface | Expected | Seen | Class | Sev | Owner | Target | Status |
|---|---|---|---|---|---|---|---|---|---|
| **D-001** | 2026-12-04 live DSH walk | `/admin/orders` (demo admin) | panel renders with order data | "You do not have access to this panel" | **In-scope architecture gap** (edge identity omits vertical roles); seed/project layers fixed | **P0** — regression gate red | coordinator | before the first wave merge | **OPEN — 3 of 4 layers fixed** |
| **D-002** | 2026-12-04 lane L3 gate | `pnpm -r typecheck` in a lane worktree | green | client errors (`browser-sdk` unbuilt, `folder-tree` "missing") | **Environment / tooling** (false positive; main green) | P2 | coordinator | rule recorded | **CLOSED** |
| **D-003** | 2026-12-04 L1 outside-scope report | `packages/client/src/data/folder-tree.ts` | tracked source file | untracked; `.gitignore` `data/` matched `packages/client/src/data/`, so a required module existed only in the main worktree | **Repo integrity** | **P0** — a fresh clone/worktree cannot typecheck | coordinator | fixed | **CLOSED** (`51c57b8d`) |
| **D-004** | 2026-12-04 D-001c review | service roles in the edge assertion | a service role's permissions are assertable | `resolveIdentityFromTokenPayload` is platform-only; service roles were never asserted (pre-existing, unchanged by D-001c) | **Out-of-scope defect** | P2 | auth/edge owner | when a service consumer needs a projected surface | **OPEN** |
| **D-005** | 2026-12-04 D-001c review | assertion org vs project-grant org | a role granted for org A is not assertable for org B | `roleKeysFromTokenPayload` ignores the per-grant `orgId`; the assertion org is the request's org, and the proxy lets host/path beat the token org (pre-existing for `admin`, not widened by D-001c) | **Out-of-scope defect** (cross-tenant authorization) | **P1** | security/coordinator | before the first production deploy that enables a vertical | **OPEN** |

## D-001 — demo admin loses the orders panel

**Evidence (read, not inferred):**

- session `GET /api/auth/yogastore/session` for the signed-in demo admin: `teamRole: "admin"`,
  `roles: ["admin"]`, permissions do **not** include `commerce:orders_view`.
- the seed expects `admin` **+** `commerce:operator`:
  `DEMO_ADMIN_ROLE_KEYS = ["admin", COMMERCE_ROLE_KEYS.OPERATOR]` (`packages/seeding/src/profiles/platform/demo-users.ts:144`),
  granted by `ensureDemoAdminRole` (`.../platform/index.ts:96`) when `ZITADEL_PROJECT_ID` is set — it **is** set in
  `.env`.
- the orders panel/nav is classified by the commerce vertical key `commerce:orders_view`
  (`packages/verticals/src/commerce/capabilities.ts:64,90,135`), and a platform role cannot hold a vertical key by
  construction (`packages/auth/src/permissions.test.ts` — "a platform role cannot hold a vertical key").

**Root cause.** The demo ZITADEL user holds only `admin`; the vertical grant has not been applied to the running
tenant (the seed was last run before the VER-03 role split). The seed's grant is best-effort: it warns and
returns when the project id or user is missing, and nothing verifies the *resulting* role set, so `seed:demo` can
"succeed" while the demo admin is locked out of a panel the product requires.

**Action.**

1. ~~**Remediate now:**~~ **done** — the ZITADEL project lacked the vertical role keys (`Role.NotFound`), so the
   demo admin's grant could never apply. Added `commerce:viewer`/`commerce:operator` to the project, granted
   `["admin","commerce:operator"]`; a fresh login now carries both role keys and the session permissions include
   `commerce:orders_view`.
2. ~~**Durable fix (G-001):**~~ **still open** — the seed/init verifies the demo admin's project roles after the
   grant and fails loudly when a required key is missing (post-condition, not a warning), plus a test for the
   missing-key check.
3. **Remaining root cause (P0):** the edge assertion carries only platform roles. `resolveIdentityFromTokenPayload`
   returns `PlatformRole[]`, and `proxy.ts:231` mints `roles: jwt.roles`, so `commerce:operator` never reaches the
   origin's projection. Evidence: `GET /api/edge/schema/yogastore?template=admin_orders` returns
   `dropped: [{component:"OrdersAdmin", reason:"permission"}]`; the shell nav has no orders item. The union fix in
   `schema-permissions.ts` is correct but unreachable while the assertion lacks the key. **Fix:** propagate the
   declared vertical role keys in the assertion (auth identity + workers + test), restart the edge, then rerun the
   regression and the live walk.

**Why it looked like a code defect.** The panel's guard is correct; it projected the surface away because the JWT
did not carry the key. The defect is in the demo's data/role provisioning, not in the projection.

## D-002 — lane-worktree typecheck false positives

L3 reported `pnpm -r typecheck` red on `main` from `packages/client` (missing `data/folder-tree`, missing
`browser-sdk` `dist`). Checked on `main` at `5a656f9f`: the file exists, `pnpm -r typecheck` is **green**.

Cause: a worktree is a fresh checkout — gitignored build artefacts (`packages/browser-sdk/dist`) are absent, and
any stale error from before a reset can be misread as a main defect.

**Rule (recorded):** a lane that needs a generated artefact builds it in its worktree
(`pnpm --filter @noname/browser-sdk build`) or reports it as environment; the coordinator verifies every
"pre-existing on main" claim on `main` before acting on it. Class **environment/tooling**, P2, closed.
