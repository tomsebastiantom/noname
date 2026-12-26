# Walk — open discoveries closure — 2026-12-26

**Stack:** API `3300`, edge `8787`, client `5173` (`http://yogastore.localhost:5173`); remote k3s infra
(Postgres/Redis/ClickHouse/Zitadel/Keto/Vault/S3/Nango/Jaeger reachable via `node scripts/remote-infra.mjs status`).
**Main:** `bb56fc4c` + integration fix `d0f910d1` (full verify green), migrations `0028`/`0029` applied to the dev DB
and scratch gate DB; `pnpm seed:admin-registry` re-seeded 10 panels (rev 4) and `pnpm seed:admin-language` updated
fr-CA. **Method:** DSH sidebar browser on `yogastore.localhost:5173` + same-origin API calls with the signed-in
session token + one direct DB read for fresh provisioning. Tokens/write-only secrets were not printed.

## Observed

| Finding | Live check | Result |
|---|---|---|
| **D-043** | admin, `POST /api/integrations/yogastore/llm/providers/1af5370f-…/models:preview` with `{apiKey:"sk-invalid-walk"}` | **400** `{"code":"LLM_CREDENTIAL_REJECTED","details":{"status":401}}` — no 200/490-model false success. Stored Walk OpenRouter credential `POST …/test` → **200**, `credentialVerified:true`, `verificationMethod:"authenticated-endpoint"`, 460+ models. |
| **D-044** | admin, `POST …/credentials/a4d47b23-…/models:refresh` then `GET` same path | POST **202 in 475 ms**, `status:"queued"`; GET **200** `status:"succeeded"`, `fetched:461`, `markedUnavailable:0` within ~0.7 s — no edge 503. Worker route exercised through the real BullMQ worker; the client polling/reconcile is covered by component/action tests and the async contract is live. |
| **D-045** | admin `/admin/settings/agents/policy`, click **Stop runs** then **Clear stop** | Tenant switch card rendered **`Stopped · ZITADEL Admin · 12/26/2026, 5:49:58 AM`** (actor now present); cleared with the success notice. `admin_agents_policy` re-seeded to rev 4 with the "Updated" header migration; no agent-switch row existed for a live header-column screenshot. |
| **D-046** | marketing login, `/admin/layout/home`, then `/?edit=true` | Admin layout: **"Your role can keep this folder but cannot browse the folder list."**, no "Folders could not be loaded." Storefront editor: **"Audience previews need tenant administration; … off"** and **"Changesets and review links need content publish permission; … off"**, no "DocHandle is not ready"; Save still works. |
| **D-047** | marketing `/admin/layout/home` | Header **`Status: published`**, button **"Save changes"**; after save the notice read **"Layout saved."** and the header stayed **published** (no local "draft"). |
| **D-022** | admin `PUT /api/auth/yogastore/scope/document/4e2481c4-…/editors/404314804304478244`, then `GET …/team/users/…/access?limit=50`, then Access → People → marketing drawer | API returned `team:marketing-team`, `collection:marketing`, and **`document:home`**; drawer showed **Teams / Folders / Documents (home)** and the truthful `Teams, folders & documents` hint. Grant removed afterwards; access summary back to team+collection only. |
| **D-034** | public `POST /api/signup` for `walk-d034-2472911@example.test` (slug `walk-d034-2472911`), verification link from API log, `POST /api/signup/verify`; DB read of `tenant_provisioning` + `documents` | Signup **202 → ready** (org `405650501485461639`); provisioning steps include `notification_templates` **done** with `{contentType:"created",welcome:"created"}`, a `notification_email` type row, and one **published/live** row with `template_key:"welcome"`. |
| **D-021** | admin `POST /api/auth/yogastore/users/404314800965812260/unlock` (active editor) | **409** `{"code":"CONFLICT","details":{"userId":"…"}}` — the unlock route is mounted and its state guard refuses non-LOCKED. LOCKED/unlock success, audit-retry, lock-pool and MFA tri-state paths are covered by real-DB integration + scoped tests (and the CI `verify:db` job). |
| **D-004 / D-005** | code + scoped tests/reviews; no browser cross-origin token replay | Not live-token-replayed: browser fetch to the second tenant host is blocked by origin/CORS and the scratch signup tenant has no owner password set. The org-keyed claim filtering, assertion v2, public-lane exemption and origin service-grant resolver are proven by parent-red tests and two review rounds; the agent-token check below was the only live auth block encountered. |
| **D-019** | admin registers agent `walk-d019-…` and `POST /api/agents/registry/:id/token {permissions:["workflows:draft"]}` | Registration **201**; mint returned **401 `Agent token exchange rejected` / ZITADEL `invalid_client`** — an environment/identity setup failure, not the draft capability decision. Registered agent deleted; `/api/agents/registry` confirms absent. D-019 is covered by the 103-file scoped tests + security review; recorded as **D-048** for the agent-client setup. |
| **D-018 / D-010 / D-014 / D-020** | previous 2026-12-25 pass (verified code/tests) | Unchanged by this run; live evidence is the 2026-12-25 walk/pass and the green gates. |

## Cleanup

- Tenant switch cleared (clear-stop notice seen); direct document grant removed (API DELETE 200 + summary rechecked);
  temporary agent deleted; no walk workflow created.
- **Left intentionally as evidence:** the fresh signup tenant `walk-d034-2472911` (org `405650501485461639`) with its
  published `welcome` template. Owner can delete it after review.
- Layout save ran with no spec change (marketing could edit); layout remains published.

## Not proved live

- D-004 tenant service-account propagation through the edge schema (asserted service path) — tests + review only.
- D-005 cross-tenant token replay on a second host — browser origin isolation; tests + review only.
- D-019 agent-authored draft/publish denial through a real agent token — blocked by D-048 (`invalid_client`).
- D-021 actual LOCKED unlock + retry/reconcile audit path — real-DB integration + tests; live only the ACTIVE guard.
- D-034 the welcome *mail delivery* for a Team invite on the new tenant — template row + real-DB integration prove
  provisioning; no invitation password/code was issued for the fresh tenant owner.
- D-045 agent-switch row header text — no agent switch fixture was created; the seed migration and component tests
  cover the header, and the tenant card actor was observed.
- D-043/D-044 other hosted providers (OpenAI/Anthropic/public-catalogue `none` mode) — fake-provider tests; OpenRouter
  was the live provider.
