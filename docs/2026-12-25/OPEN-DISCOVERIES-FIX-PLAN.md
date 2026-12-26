# Open discoveries fix plan — 2026-12-25

**Owner request:** verify the listed open findings; fix every one that is genuinely open at the head, grouped into
disjoint lanes, each at root cause with OSS precedent and the recommended scalable shape (no shortcuts/quick fixes);
dual review, full gates, and live verification. Tooling debt is explicitly skipped by the owner.

## Pinned inputs

| Input | Value |
|---|---|
| `BACKLOG` | `docs/progress/discoveries.md` (D-043..D-047 from the combined walk + the older open rows) |
| `CONTRACT` | `docs/AGENT-OPERATING-CONTRACT.md` |
| `STATE` | `.dsh/runs/2026-12-25-open-discoveries/state.json` + `.dsh/current-run` |
| `LEDGER_DIR` | `docs/progress/L96.md` … `L101.md`, coordinator `docs/progress/coordinator.md` |
| `PLAN` | this file |
| `GATE_CMD` | `pnpm verify` |
| `UI_CMD` | DSH-sidebar browser walk on the merged head, writers stopped |
| `WALK_DIR` | `docs/2026-12-25/WALK-OPEN-DISCOVERIES.md` |
| base | `main` `4391aa6f` (walk closure `a8a0e68e` + prior-run snapshot) |

## Verification at HEAD (code read, not the walk narrative)

- **D-043 / D-044** — open. `provider-client.ts:36-49,108-159` treats any 2xx `/models` as a connection test
  (OpenRouter's catalogue is public); `refreshModels` (`service.ts:916-948`) runs provider fetch + 458 per-row
  statements (`adapters/postgres.ts:518-573`, non-atomic) synchronously, the edge gives it only the 10 s generic budget
  (`workers/routes/proxy.ts:394-399`, `http/src/index.ts:8`), and the client only reconciles on success.
- **D-045** — open. Tenant-switch card renders state/reason/timestamp only (`AgentPolicyForm.tsx:488-499`); agent
  table already renders `updatedBy`; column label is "Changed" while the policy says "Updated". API is correct.
- **D-046** — open. Folder picker fetch is unconditional (`ScopeCollectionPicker.tsx:52-67`; 403 because
  `scope:manage`/`auth:manage`), audience/snapshot fetches are unconditional and already tolerated
  (`use-preview-context.ts:62-84`), collab errors are treated as transient and surface as "DocHandle is not ready"
  (`use-layout-collab.ts:154,245-250`, `use-edit-page-orchestration.ts:258-259`). Walk evidence records only the
  collections/audiences/snapshots 403s; collab/document-ops claims are hypotheses to verify. Save path works.
- **D-047** — open. `LayoutEntryAdmin.tsx:519-538` hardcodes `setStatus("draft")` and "saved as draft" even though the
  PUT preserves `published`; `use-layout-draft.ts:101-117` does the same. The admin action discards the saved row.
- **D-004 / D-005 / D-019** — open. P1 D-005: ZITADEL claims are org-keyed maps, `jwt/roles.ts` reads only role
  names; host/path wins over the token org and roles are asserted unfiltered; guards/schema permissions expand token
  roles without the acting org. D-004: service authorization is grant-derived, edge asserts no service roles and the
  assertion schema path resolves service roles only for the platform org. D-019: no `workflows:draft`; authoring is
  human `runtime:define`; lifecycle and caller reject agents.
- **D-021** — open, all seven residuals re-confirmed: audit after IdP write non-atomic; audit occurrence time missing
  (inversion); DB lock test skips without `DATABASE_URL`; failed MFA read coerces `false`; lock holds a pool
  connection across IdP calls; bootstrap audit defaults untested; no unlock surface. LOCKED/SUSPENDED typed 409 is
  already fixed.
- **D-022** — narrowed. The membership summary shipped in `af7457ff` (`/scope/team/users/:userId/access`; drawer
  renders teams/folders); `096b38c9` fixed focus/keyboard/single-session/dead helpers. Remaining: summary excludes
  **direct document grants**, hint always renders, and the summary is an unbounded team×binding scan.
- **D-034** — open. Provisioning steps stop at `site_locale`; only `seed:demo` writes the `welcome` notification
  templates; `inviteTeamUser` swallows the NotFound and queues only set-password.
- **D-007 / D-009 / D-015 / D-017** — **SKIPPED by owner 2026-12-25** (tooling debt, do not fix). Rows updated.
- **D-039 – D-042** — not part of the requested set; remain as recorded (fetched-source batch import, fr-CA AI copy,
  unavailable pickers, platform Models table). Mentioned only so the ledger is honest.

## Lane grouping (disjoint write scopes; one heavy slot per full gate)

| Lane | Worktree | Findings | Write scope | Depends on |
|---|---|---|---|---|
| **L96** LLM truth + refresh | `C:\Workspace\noname-lane-L62` (`lane/L96-llm`) | D-043, D-044 | `domains/llm/**`, `contracts/src/llm.ts`, client LLM actions/components, LLM labels, edge proxy timeout module, queue/worker wiring for LLM | none |
| **L97** authz org + service roles | `C:\Workspace\noname-lane-L63` (`lane/L97-authz`) | D-005, D-004 | `auth/src/**`, `workers/src/{auth,routes/proxy,routes/resolve-proxy-org}*`, `server/src/kernel/auth/**`, `domains/edge/http/schema-permissions*` | none |
| **L98** admin/editor truth + degradation | `C:\Workspace\noname-lane-L64` (`lane/L98-admin-ui`) | D-045, D-046, D-047 | `client/src/admin/components/{agents,layout,shared,team? no}`, `client/src/editor/**` permission gates, layout action/editor status, catalog/layout labels, tests | none |
| **L99** workflow draft capability | reuse after wave 1 | D-019 | `auth/src/{permissions,actors}*`, `server/src/domains/workflows/{lifecycle,http/caller,http/api,service}*`, tests | L97 merged (shared auth files) |
| **L100** lifecycle residuals | reuse after wave 1 | D-021 | `server/src/domains/auth/**` lifecycle/identity/zitadel/composition, `client` team drawer, migrations if the audit protocol needs them | L97 merged if auth guard files overlap; L99 review ordering |
| **L101** access summary reverse read | reuse after L100 | D-022 | `server/src/domains/auth/scope/**`, Keto adapter, contracts scope, `TeamMemberDrawer.tsx` | L100 merged (drawer/team UI ownership) |
| **L102** provisioning notification templates | reuse after wave 1 | D-034 | `seeding` notification fixtures, `tenant-registry/provisioning/**`, `identity-service.ts` invite/welcome path, tests | none (bootstrap wiring owned by L100 if it overlaps) |

Wave 1: L96, L97, L98. Wave 2: L99, L100, L102. Wave 3: L101. L101 waits for L100 because both own the drawer/team UI.
D-019 is deliberately separate from L97 (new security-reviewed capability; must inherit L97's org filtering).

## OSS precedent / recommended shapes

- **D-043** — per-provider verification profiles (Nango `providers.yaml` verifies OpenRouter via `GET /api/v1/key`;
  LiteLLM model discovery uses the authenticated `/models/user`), a result field `credentialVerified` + method, and
  truthful copy. A public catalogue is returned only as "models listed — key not verified"; a 401/403 from the
  verification call is a typed invalid credential. Never infer validity from a bare 2xx.
- **D-044** — durable queue job + attempt state (existing BullMQ/provisioning queue precedent; Nango async
  syncs), coalesced per provider; atomic batched catalogue apply; bounded path budget for synchronous provider probes;
  client reconcile/poll on ambiguous 5xx/timeout so the applied row is visible. Rejected: synchronous 30 s refresh
  (still ambiguous/races duplicate imports), client retry alone, global 10 s raise.
- **D-005** — shared org-aware role parser + filtering at edge and guards; treat acting org vs token home and grant
  org explicitly (Keycloak organization-scoped roles, Keystone project-scoped tokens; ZITADEL's claim is org-keyed).
- **D-004** — origin-authoritative service-grant resolver keyed `(org, subject, project)` reused by schema
  permissions and guards (GitHub App installation tokens carry identity; permissions resolve server-side; Keycloak
  service-account roles from server-side mappings). Never assert service keys.
- **D-019** — distinct `workflows:draft` permission (not `runtime:define`), agent-holdable, drafter route mode,
  human-only publish/retire/start (GitHub App draft PR authoring vs protected merge).
- **D-045** — one shared actor+time renderer used by both kill-switch table and tenant card; one vocabulary
  ("Updated" matches field names; update labels/tests/checklist).
- **D-046** — permission-gated controls (GitHub/GCP hide unavailable actions; Kubernetes RBAC list filtering);
  optional live collab with a 403 classified as "live collaboration unavailable" and no reconnect loop; never widen
  `scope:manage`. Verify collab/document-ops 403s before changing them.
- **D-047** — server response is the source of truth; action returns saved DTO, both admin and visual editor
  display its status and truthful copy (GitHub/WordPress render mutation response). If true staged drafts are
  required that is a server model, not a label change.
- **D-021** — durable pending audit row/idempotent attempt (Temporal/Cadence saga, Debezium transactional outbox);
  occurrence-time `occurredAt` inside the lock (CloudTrail/Stripe event time); tri-state MFA (ZITADEL factor enum /
  Kubernetes Unknown); dedicated lock connection/queue (Redlock/Temporal per-key queue); explicit DB gate
  (Prisma/Rails integration job); unlock surfaced like Keycloak admin unlock.
- **D-022** — subject→object reverse read including direct document grants (OpenFGA `ListObjects`, Ory Keto tuple
  query) rather than scanning teams×bindings.
- **D-034** — provisioning step seeds the shared notification content type + published `welcome` templates
  idempotently (WordPress install defaults, Keycloak realm provisioning); no silent welcome catch.

## Gates per lane

Scoped typecheck + biome + touched suites with parent-failing cases; the coordinator runs full `pnpm verify`,
`pnpm -r build`, `pnpm check:surface`, dual Standards + Spec/DDD review on each lane, then the live browser walk on
the merged head. Heavy-work budget: at most 2 scoped heavy commands globally; full gates exclusive.

## Honest limits

- The dev stack is not running at run start (no listeners on 3300/8787/5173); the coordinator starts it once for
  final gates/walk.
- D-039 – D-042 are not in this owner-requested set and stay open.
