# Discoveries — defects found while building or verifying

One row per observation, classified per [AGENT-OPERATING-CONTRACT §6b](../AGENT-OPERATING-CONTRACT.md). A row
with no class, severity, owner or target is an **open triage item**, not a decision. The coordinator writes here;
lanes may add a row for something outside their scope but do not fix it.

| ID | Found | Surface | Expected | Seen | Class | Sev | Owner | Target | Status |
|---|---|---|---|---|---|---|---|---|---|
| **D-001** | 2026-12-04 live DSH walk | `/admin/orders` (demo admin) | panel renders with order data | "You do not have access to this panel" | **In-scope architecture gap** (edge identity omitted vertical roles) | P0 (was) | coordinator | done | **CLOSED** — merged `e270ae43`, edge restarted; `admin_orders` `dropped: []`; regression 6/6; live panel renders |
| **D-002** | 2026-12-04 lane L3 gate | `pnpm -r typecheck` in a lane worktree | green | client errors (`browser-sdk` unbuilt, `folder-tree` "missing") | **Environment / tooling** (false positive; main green) | P2 | coordinator | rule recorded | **CLOSED** |
| **D-003** | 2026-12-04 L1 outside-scope report | `packages/client/src/data/folder-tree.ts` | tracked source file | untracked; `.gitignore` `data/` matched `packages/client/src/data/`, so a required module existed only in the main worktree | **Repo integrity** | **P0** — a fresh clone/worktree cannot typecheck | coordinator | fixed | **CLOSED** (`51c57b8d`) |
| **D-004** | 2026-12-04 D-001c review | service roles in the edge assertion | a service role's permissions are assertable | `resolveIdentityFromTokenPayload` is platform-only; service roles were never asserted (pre-existing, unchanged by D-001c) | **Out-of-scope defect** | P2 | auth/edge owner | when a service consumer needs a projected surface | **OPEN** |
| **D-005** | 2026-12-04 D-001c review | assertion org vs project-grant org | a role granted for org A is not assertable for org B | `roleKeysFromTokenPayload` ignores the per-grant `orgId`; the assertion org is the request's org, and the proxy lets host/path beat the token org (pre-existing for `admin`, not widened by D-001c) | **Out-of-scope defect** (cross-tenant authorization) | **P1** | security/coordinator | before the first production deploy that enables a vertical | **OPEN** |
| **D-006** | 2026-12-05 L3 live smoke | `/api/releases/:id/gate` | the gate route is reachable | **404** — only the **attestation** router was mounted at `/api/releases` (`/:id/record`); the release control-plane router (create/list/prune/rollout/gate) was never mounted, so `/` and `/gate` were dead | **In-scope gap** (missing composition wiring) | **P1** | coordinator | fixed | **CLOSED** — control-plane router mounted at `/api/releases` (`e29183b0`); the mount guard now lists the path as deliberately composed with attestation (`ca61d875`); `/api/releases` 200, gate 403 for a tenant admin (fail-closed) |
| **D-007** | 2026-12-05 L2 merge | `packages/server/src/bootstrap.ts` | the composition root shrinks | C1's three read ports + the audit sink raised the line ratchet 753 → 765 | **Tech debt** (composition root) | P2 | coordinator | the `composition/reports.ts` extraction commit, which must return ≤753 | **OPEN** |
| **D-008** | 2026-12-05 L6 gate | `packages/server/src/tracing-start.test.ts` under `npx vitest run packages/server` | green with the lane's suite | `fails open when the SDK cannot start` times out at 15 s; the sibling asserts `start` called twice (leaked mock from the timeout) | **Out-of-scope defect** (load-sensitive test; constructs a real `NodeSDK`) | P2 | SRV-C-09 / tracing owner | next wave | **OPEN** |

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
2. **Seed post-condition (G-001):** still open as a follow-up — the seed/init should verify the demo admin's
   project roles after the grant and fail loudly when a required key is missing, with a test for the check.
3. **Assertion propagation (the remaining root cause): done and merged** (`e270ae43`, tag `d001c-merged`). The edge
   now carries declared vertical role keys (`verticalRoleKeysFromJwt`), one `ALL_VERTICAL_MANIFESTS` list is shared
   by edge/origin/eval, and the `app.ts` registration is tested through the entry point. Edge restarted;
   `GET /api/edge/schema?template=admin_orders` → `dropped: []`, `OrdersAdmin` present; **regression 6/6**; the live
   DSH walk renders the Orders nav and panel; full suite on main **617 files / 2984 tests passed**.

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

## D-008 — the tracing fail-open test is load-sensitive

Found by L6 while running the **full** server suite (`npx vitest run packages/server`, as the reviewer asked),
on `lane/L6` at `d6a8b3c5`. Not caused by a change in this lane: `git diff 675702f1..HEAD` touches neither
`tracing-start.test.ts` nor `tracing.ts`.

**Evidence.** Alone, the test passes in **9.8–10.5 s** across three runs (budget 15 s). In the full suite it
times out; the second test then sees `startTracing` called twice because the first test's `vi.doMock` state
leaked out of the timeout. With this lane's new test files excluded the full suite is green
(`406 files / 2 006 tests`), so the margin is the whole difference: the test builds a real `NodeSDK`, which is
slow here, and the 413-file parallel run pushes it past the ceiling.

**Proposed fix (owning lane).** Give the two `startTracing` tests an explicit timeout (`it(..., async () => …,
30_000)`), the same allowance `vitest.config.ts` already grants the 5 s eval checks under parallel load. Do not
delete the fail-open assertion: it pins the SRV-C-09 guarantee that an unreachable collector must not stop boot.
