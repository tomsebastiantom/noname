# agent-slug-display — agent slug scoping and tenant-local display

**Status:** committed, merged to `main` and pushed as `df3f43bd`; scoped gates green; **live verified 2026-12-25**.
**Owner:** lead · **Scope:** one change set in `packages/server`, `packages/contracts`, `packages/client`.

## What this lane did

- Server: `orgScopedAgentSlug` accepts a tenant-local agent name and prefixes the authenticated org; same-org
  pre-scoped values remain accepted, cross-org prefixes and malformed colons are refused before any write. Default
  label is the local name.
- Contracts: `agentLocalSlug`, `agentDisplayName`, `agentOptionLabel` own the display derivation.
- Client: registry table/picker, delete prompt, launcher, composer, policy rows and editor agent panel use the
  human label and local slug; no tenant UI shows the internal org prefix.
- Registration UI placeholder `copy-assistant` now matches what the server accepts; posting a bare slug returns
  201 and stores the org-scoped row.

## Root cause

The server had the authoritative org id but required callers to synthesize the Keto object id; the admin client
had no org id and should not own that invariant. Separately, components rendered `slug` (an authorization key) as
the display identity and the server defaulted labels to that full key.

## Decisions

1. **Server owns scoping; tenant-local name is the write input.** Alternatives: add `orgId` to session DTO and
   let clients build prefixes (spreads invariant, needs contract change), add `localSlug` to DTO (extra wire
   surface), or keep prefix required (leaves the UI gap). Chosen: accept local or same-org scoped, canonicalize in
   the aggregate. Precedent: GitHub `owner/repo` identity vs UI repo name; Kubernetes `namespace/name` refs.
2. **Display derivation lives in contracts, not each component.** Table shows label + local slug; pickers/authority
   lines show `Label (local-slug)`; delete prompt uses label. No org prefix in tenant UI.

## Tests added / changed

- `packages/server/src/domains/agent/agent-slug.test.ts` — bare name prefixes, same-org canonicalization,
  cross-org refusal, empty/extra-colon refusal. Bare-prefix failure fails on parent (parent throws).
- `packages/server/src/domains/agent/registry-service.test.ts` — bare `probe` is scoped before insert and becomes
  label `probe`. Fails on parent.
- `packages/contracts/src/agent.test.ts` — local slug / display name / option label derivation.
- `packages/client/src/admin/components/agents/registry-card.test.tsx` — table/picker hide the org prefix and
  delete confirmation names the label. Fails on parent.
- `packages/client/src/admin/components/agents/agent-surfaces.test.tsx` — launcher and composer display
  `Site builder (site-builder)` with a scoped fixture and never `org-1:site-builder`. Fails on parent.

## Gates run in worktree (base `c3aadf51`)

- focused tests (server agent + contracts + client agent): **29 passed**
- client registry/surface tests: **34 passed** after the test harness fix for `window.confirm`
- broader agent/contracts/client agent suite: **100 files passed, 5 skipped; 835 passed, 23 skipped; exit 0**
- `pnpm -r typecheck`: **exit 0**
- `pnpm check:contracts` + `pnpm check`: **exit 0** (2958 files checked, no fixes)
- full `pnpm test` (started before the final AgentPanel display cleanup): **1127 files passed, 31 skipped;
  8318 tests passed, 133 skipped; 2 failed** — both 15 s load timeouts in untouched suites
  (`notifications/contact-timezone.test.ts`, `agent/native/executor-loop-park.test.ts`). Reran both alone after
  the load: **2 files / 6 tests passed**.
- client agent/editor tests re-run after the final `AgentPanel` display edit: **13 files / 109 tests passed**
- `pnpm --filter @noname/client typecheck`: **exit 0** after the final edit; Biome on all 14 changed files: **clean**

## Resume

Nothing pending in this lane. The dev stack is running locally from `main`; details and evidence are in
`docs/2026-12-25/evidence/agent-slug-live-walk.txt`.

## Live verification — 2026-12-25

- **Infra:** `pnpm infra wait` was blocked by six old failed `s3-mirror` CronJob pods (`Error`, 35 h / 11 h); all
  12 service probes were reachable per `pnpm infra status`, so the local stack was started directly with
  `pnpm dev:stack` (took over an old pid, ready in 46.3 s). The failed backup pods were not deleted.
- **Surface:** signed in as `admin@zitadel.localhost` at
  `http://yogastore.localhost:5173/admin/settings/agents`. The registry started empty.
- **Registration from the card (bare slug):** filled `live-verify-agent`, label `Live Verify Agent`, type
  `site_builder`, clicked **Register agent** -> success banner **Agent registered.**
- **Table/picker:** row shows `Slug = live-verify-agent`, `Name = Live Verify Agent`, `Agent type = site_builder`,
  owner `ZITADEL Admin` (`admin@zitadel.localhost`); picker shows `Live Verify Agent (live-verify-agent)`. No
  `404294781938761764:` prefix is rendered.
- **Stored identity:** `GET /api/agents/registry` returned
  `{"slug":"404294781938761764:live-verify-agent","label":"Live Verify Agent","agentType":"site_builder"}` —
  the server canonicalized the bare UI input with the authenticated org.
- **Delete:** confirm text was `Delete agent Live Verify Agent? This revokes all folder access.`; after confirming,
  the row disappeared (`No agents yet...`) and the API list returned `[]`.
- **Evidence note:** a PNG capture was refused because the DSH window was covered ("does not paint"); the URL,
  snapshot text and API payload are recorded in `docs/2026-12-25/evidence/agent-slug-live-walk.txt`.
