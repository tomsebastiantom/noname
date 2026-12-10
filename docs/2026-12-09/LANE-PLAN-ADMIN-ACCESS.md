# Lane plan — admin access, account and user lifecycle

**Run:** `2026-12-09-admin-access` · **Base:** `eb163647` (`origin/main`) · **Coordinator:** lead, generation 1
**Spec of record:** [`docs/2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md`](../2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md)
**Avatar RFC:** [`docs/2026-12-09/RFC-AVATAR-STORAGE-AND-DELIVERY.md`](RFC-AVATAR-STORAGE-AND-DELIVERY.md) (L60, separate lane)
**Status vocabulary:** `OPEN → BUILT (walk owed) → VERIFIED`; no “partial”.

## 1. Inputs

| Input | Value |
|---|---|
| `BACKLOG` | this plan (the five rows below; the admin spec holds the findings) |
| `CONTRACT` | [`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md) |
| `STATE` | `.dsh/runs/2026-12-09-admin-access/state.json` + `.dsh/current-run` (untracked) |
| `LEDGER_DIR` | `docs/progress/L57.md`, `L58.md`, `L59.md`; coordinator: `docs/progress/coordinator.md` |
| `PLAN` | this file |
| `GATE_CMD` | `pnpm verify` |
| `UI_CMD` | `node scripts/verify-ui.mjs` → 6/6 |
| `WALK_DIR` | `docs/2026-12-09/WALK-*.md`, indexed in `docs/progress/WALKS.md` |

Scratch is **one folder per run**: `.dsh/scratch/2026-12-09-admin-access/`. No `tmp/`, `regression/` or
`*-export/` siblings. Tracked evidence (this plan, walks) belongs in the dated doc folder.

## 2. Owner decisions (recorded 2026-12-09)

1. **Nav:** hide items the session cannot open; no disabled admin items. A single “request access” line lives in
   the account panel.
2. **Account surface:** new `/admin/settings/account` page; Account security links from it.
3. **Profile picture:** initials now; upload later.
4. **Lifecycle:** deactivate/reactivate and “remove from store” now; hard delete later (C2). Owner decision
   2026-12-08.
5. **Last admin:** **block** the 1 → 0 transition for demotion, deactivation and deletion. Add another admin
   first. No typed-warning bypass.

## 3. Rows, lanes and write scopes

### L57 — server/contracts foundation (wave 1, worktree `noname-lane-L21`, branch `lane/L57`)

**Behaviour**

- `/session` returns `email`, `displayName` and optional `avatarUrl` alongside the existing authority fields.
- Identity port/adapter gains `deactivateUser`, `reactivateUser`, `removeStaffRole`, `resetMfa`, `updateProfile`.
  Hard delete is **not** in this run.
- Routes: `POST .../users/:userId/deactivate`, `POST .../reactivate`, `DELETE .../users/:userId/role`,
  `POST .../users/:userId/mfa/reset`, `POST .../users/:userId/password-reset`, `PATCH .../users/:userId/profile`.
- Last-admin guard: an action may not take active admins from 1 → 0; count active admins from ZITADEL; serialize
  or re-check after the write. Self-targeting allowed only when another active admin remains.
- Access-manager cap unchanged (cannot grant admin, cannot target an admin for lifecycle actions).
- Audit every lifecycle action with actor, target, before/after.

**Paths**

```
packages/contracts/src/team.ts
packages/server/src/domains/auth/ports.ts
packages/server/src/domains/auth/identity-service.ts
packages/server/src/domains/auth/adapters/zitadel/users.ts
packages/server/src/domains/auth/http/routes/team.ts
packages/server/src/domains/auth/http/routes/session.ts
packages/server/src/domains/auth/http/routes/schemas.ts
packages/server/src/domains/auth/http/routes/deps.ts
packages/server/src/domains/auth/http/api.ts                 # required withOrgLock wiring (review R1)
packages/server/src/domains/auth/composition.ts              # createOrgLock + required audit sink (R1/R2)
packages/server/src/bootstrap.ts                             # audit actor/subject labels (R2)
packages/server/src/domains/auth/scope/last-admin.ts        # new
packages/server/src/domains/auth/scope/role-assignment.ts
+ the matching tests
```

**Widened after dual review (2026-12-09):** `bootstrap.ts`, `composition.ts`, `http/api.ts` and `routes/deps.ts`
carry the cross-replica advisory lock and the audit actor/subject labels. No client/layout/edge changes. No
migration (the lock is an existing Postgres feature); use the existing audit port.

### L58 — nav/session correctness (wave 1, worktree `noname-lane-L23`, branch `lane/L58`)

**Behaviour**

- `forms` gets a real rule (`content:draft_write`, matching `FormsAdmin`); the completeness test is derived from
  the seed nav/link configs instead of a hand-copied list.
- The client no longer renders a permission message for a panel the server already projected in. Split “may open”
  (server answer) from “may write” (affordance); a failed session read renders “couldn’t verify + retry”, never
  “requires role”.
- Remove the route-access `canX === false → forbidden` branches from **non-team** panels. Team panels are L59.
- Invalidate the cached shell when identity/permissions change or a panel load returns 401/403.
- The Account security link goes through the same filtered nav path.
- A panel deep link whose public wrapper root survives a dropped content component renders the honest
  `NoAccessPanel`, not a blank page.

**Paths**

```
packages/auth/src/capabilities.ts
packages/auth/src/capabilities.test.ts
packages/client/src/auth/admin-access.ts
packages/client/src/admin/components/**            # all non-team panels + shell
packages/client/src/platform/use-app-page-loader.ts
packages/server/src/domains/edge/service.ts
packages/server/src/domains/edge/service.test.ts
+ the matching tests
```

**Must not touch** `packages/client/src/admin/components/team/**` (L59 owns it) or any server auth file (L57).

### L59 — account + team UI (wave 2, worktree `noname-lane-L24`, branch `lane/L59`)

**Depends on:** L57 and L58 merged. Rebase/retarget from the merged `origin/main` before starting.

**Behaviour**

- `/admin/settings/account`: initials avatar, display name, email, store, role, “what you can open” (from session
  permissions), MFA state, sign out, send password reset, **edit own display name**.
- Add the one server route this needs: `PATCH /api/auth/:orgId/me/profile`, authenticated **self only** (derives the
  user from the session; no admin cap), reusing `teamProfileUpdateSchema` + `identity.updateProfile` and the audit
  path. This is the only server file L59 may touch; the manager route stays for the team drawer. No avatar upload this run.
- Team members user detail drawer: identity, role, object-access summary, deactivate/reactivate, remove from
  store, reset MFA, send password reset; “You” badge; self/last-admin controls disabled with the reason.
- Wire the L57 endpoints through `auth/team-users.ts`, `core/actions/team.ts`, admin state and schemas.
- Delete is absent; the drawer says deletion is deferred.

**Paths**

```
packages/layout-defaults/src/index.ts
packages/layout-defaults/src/specs.ts
packages/layout-defaults/src/labels.ts
packages/client/src/admin/registry.ts
packages/client/src/admin/schemas/**               # component/action declarations
packages/client/src/admin/components/account/**    # new
packages/client/src/admin/components/team/**       # users + scope + drawer
packages/client/src/core/actions/team.ts
packages/client/src/core/admin-state.ts
packages/client/src/auth/team-users.ts
packages/auth/src/capabilities.ts                 # account:{} self-service nav rule (one line + test)
packages/contracts/src/team.ts                    # tighten email/displayName/avatarUrl (optional -> required-nullable) after L57 merges
packages/server/src/domains/auth/http/routes/team.ts  # self-only PATCH /me/profile (one route)
+ the matching tests, including every client fixture that builds AuthSessionStatus literals
```

L59 may touch `packages/contracts/src/team.ts` (tighten) and **one** server route for the account page's self
display-name edit (`PATCH /api/auth/:orgId/me/profile`, authenticated self only). Every other server-auth file is
L57-owned; read the contract, do not edit it.

### L60 — avatar storage and delivery (wave 3, separate lane, worktree reuse after L59)

**Depends on:** L57 (session identity) and L59 (account UI). **RFC:**
[`RFC-AVATAR-STORAGE-AND-DELIVERY.md`](RFC-AVATAR-STORAGE-AND-DELIVERY.md).

**Behaviour**

- Private R2 bucket, prefix `avatars/v1/<org>/<userId>/<version>`; **no public bucket promotion**.
- `AvatarStorage` port (put/delete/signedUrl) implemented by an R2 adapter; auth does not import documents.
- Self-only `POST /api/auth/:org/me/avatar`; `DELETE` to remove; stable
  `GET /api/auth/:org/users/:userId/avatar?v=<version>`; `/session` returns `avatarUrl` + `avatarVersion`.
- **Tenant visibility** `avatarVisibility: "team" | "public"`, default `team`; admin-only toggle in Auth settings
  with a warning + audit. Public mode is the **same route** (no auth, `public` cache), not a public bucket.
- Per-user versioned key; replace deletes the old version; delete/deactivate deletes all versions.
- Re-encode and validate: JPEG/PNG/WebP, ≤5 MB, ≤4096 px, no SVG/GIF, strip EXIF; rate-limit; audit.
- Initials fallback; optional OIDC `picture` off by default; no Gravatar.
- **One lane, both modes:** no separate public-delivery lane; a CDN can be layered in later.

**Paths**

```
packages/server/src/domains/auth/ports.ts                 # AvatarStorage port
packages/server/src/domains/auth/identity-service.ts      # avatar orchestration
packages/server/src/domains/auth/http/routes/team.ts      # upload/read/delete routes
packages/server/src/domains/auth/http/routes/session.ts   # avatarUrl/avatarVersion
packages/server/src/composition/**                        # R2 adapter wiring
packages/server/src/kernel/documents/ports.ts             # tenant settings shape (auth.avatarVisibility)
packages/client/src/admin/components/account/**           # upload/replace/remove control
packages/client/src/admin/components/auth-settings/**     # tenant visibility toggle + warning
packages/client/src/auth/team-users.ts                    # avatar API client
packages/contracts/src/team.ts                            # avatar fields (only if not already added by L57)
+ tests
```

**Do not** reuse `packages/server/src/domains/documents/**` or the document asset route; if a shared image
helper is needed, extract it to a kernel media module as a named refactor, not an auth→documents import.

## 4. Dependency and merge order

```
L57 ──┐
      ├──> L59 ──> L60
L58 ──┘
```

- Wave 1 dispatches L57 and L58 together (disjoint paths).
- Merge L57, then L58 (or vice versa) after each dual review and the coordinator's gates.
- Retarget L24 from the merged `origin/main`, then dispatch L59.
- After L59 merges, reuse the free worktree (L24 or L25) for L60; the avatar UI shares the account surface, so
  it is sequential, not parallel.
- Never merge on a red full gate; tag each merge `l57-merged`, `l58-merged`, `l59-merged`, `l60-merged`.

## 5. Gates

| Scope | Command |
|---|---|
| L57 scoped | `pnpm --filter @noname/server typecheck`; `pnpm --filter @noname/contracts typecheck`; `npx vitest run packages/server/src/domains/auth packages/contracts`; `npx biome check <changed paths>` |
| L58 scoped | `pnpm --filter @noname/client typecheck`; `pnpm --filter @noname/auth test`; `npx vitest run packages/server/src/domains/edge`; `npx biome check <changed paths>` |
| L59 scoped | `pnpm --filter @noname/client typecheck`; layout/registry completeness tests; `npx biome check <changed paths>` |
| L60 scoped | `pnpm --filter @noname/server typecheck`; `pnpm --filter @noname/client typecheck`; avatar port/adapter/route tests; `npx biome check <changed paths>` |
| Coordinator | `pnpm verify` · `pnpm -r build` · `node scripts/verify-ui.mjs` 6/6 |

Every lane states which tests fail on the parent and records the command + exit code in its ledger. Full suite is
the coordinator's.

## 6. Walks (from the merged SHA)

| Walk | Acceptance |
|---|---|
| `W-ADMIN-NAV` | admin sees Content access/Forms; editor loses both; access manager sees Content access, not Forms; direct `/admin/settings/scope` as editor renders no-access, not a blank shell; hard reload after a role change updates the nav |
| `W-ADMIN-ACCOUNT` | `/admin/settings/account` shows name/email/role/abilities/MFA for password, OIDC and MFA logins; initials fallback works |
| `W-ADMIN-LIFECYCLE` | deactivate a demo user → login blocked → reactivate → login works; remove role → no staff nav; last-admin self-demotion rejected with “add another admin first”; audit rows show actor/target. Use a disposable org/test path for the 1→0 case, never the demo admin |
| `W-AVATAR` | team mode: upload JPEG/PNG/WebP → account shows it → replace → old object gone → delete → initials; anonymous and other-org reads 401/404; oversized/SVG refused. Public mode: toggle → anonymous read 200 with `public` cache → toggle back → anonymous 401 |

Walk evidence: commands, URLs, observed text/values, IDs, DB rows, and what is **not** proved. Index in
`docs/progress/WALKS.md`; only then flip the row to VERIFIED.

## 7. Risks

- **L58 touches many panels.** Mechanical, but the access/write split needs care: remove the route denial, keep
  the write affordance. If it grows, split the non-team panels into a follow-up lane rather than weakening gating.
- **L60 now carries both modes.** Public mode is route-level, so it does not add a bucket/promotion path, but the
  tenant toggle, warning, audit and cache matrix do add surface. Keep it one lane; if it overruns, cut the
  optional OIDC fallback first, not the privacy controls.
- **Session contract is shared.** L59 must not invent fields; read L57's contract.
- **Last-admin live test** can lock the demo org if the guard is wrong. Prove the 1→0 case in tests/scratch; the
  live walk only checks the disabled control and a 2→1 demotion on a disposable org.
- **Live stack**: API/edge/client answered 200 at 2026-12-09 20:00; re-check ZITADEL/Postgres before the walk.
- **Concurrent writers**: stage named files only; never `git add docs` wholesale.
- **ZITADEL image** is `latest`; session adapters must use the v2 endpoints the spike verified.

## 8. Definition of done

- [ ] L57, L58, L59, L60 merged and tagged; each with dual review and delta re-review.
- [ ] `pnpm verify` 0, `pnpm -r build` 0, `verify-ui` 6/6 on the final head.
- [ ] Four walks recorded + indexed; every row VERIFIED.
- [ ] Owner decisions recorded; deletion and avatar upload named as deferred.
- [ ] Run state closed: snapshot committed, `.dsh/runs/2026-12-09-admin-access` and the run scratch deleted,
      `.dsh/current-run` points at the closed run.
