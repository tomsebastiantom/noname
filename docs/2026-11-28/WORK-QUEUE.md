# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **178** |
| remaining rows | 12 |
| of those: work items | **12** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-004 · `SRV-EX-11`** — the five lockstep step lists and the property-keyed step shape — a discriminated-union rewrite of a 778-line contract used by seeds and tests, taken as its own issue.
- [ ] **W-005 · `SRV-ID-04`** — the secret still lives in the content data column, and `GET /document/:id/ops` returns historical op payloads that can contain it (decision section 17). **Decided 2026-12-01 (owner): move it to the secret store, one-shot.** Not phased — no dual-write and no read-flip: one migration that ends at the final shape is correct here (one demo tenant, no live users, every step idempotent and re-runnable), with a backup taken first and
- [ ] **W-006 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-007 · `CLI-01`** — item (1), `paths`/`nav` on `LayoutDefault` with `ROUTE_TABLE` derived — **and the row's "install-blocked (§36)" note is stale**: offline workspace installs now work (this session added `react-dom` to `@noname/extensions` and types to match, 0 bytes downloaded), so what remains is the derivation itself, not permission to take the dependency. Item (3) belongs to CLI-02. Gates: workspace typecheck 0, biome 0, contracts 0, full su
- [ ] **W-008 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-009 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-010 · `VER-08`** — **clause (2) is parked (§52)** — `commerce.orders.search` still filters on `contextDateField: "paidAt"` while the summary displays `paidAt ?? instance.createdAt`, so filter and shown date disagree when a provider sends no event time; that is the "order date" ambiguity the parked decision covers, and it is not re-decided here. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2734 passed / 13 skipped**, verticals
- [ ] **W-011 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.
- [ ] **W-012 · `WRK-01`** — SAFETY: Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14). **Status note 2026-12-02:** the remaining work is an **owner-side operational action** — rotate the live credentials, then rewrite the literals in the runtime files (docker-compose, con

## The same items grouped by area

### client shell (2)

- [ ] **W-007 · `CLI-01`** — item (1), `paths`/`nav` on `LayoutDefault` with `ROUTE_TABLE` derived — **and the row's "install-blocked (§36)" note is stale**: offline workspace installs now work (this session added `react-dom` to `@noname/extensions` and types to match, 0 bytes downloaded), so what remains is the derivation itself, not permission to take the dependency. Item (3) belongs to CLI-02. Gates: workspace typecheck 0, biome 0, contracts 0, full su
- [ ] **W-008 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.

### extensions (1)

- [ ] **W-011 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.

### server (6)

- [ ] **W-001 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-004 · `SRV-EX-11`** — the five lockstep step lists and the property-keyed step shape — a discriminated-union rewrite of a 778-line contract used by seeds and tests, taken as its own issue.
- [ ] **W-005 · `SRV-ID-04`** — the secret still lives in the content data column, and `GET /document/:id/ops` returns historical op payloads that can contain it (decision section 17). **Decided 2026-12-01 (owner): move it to the secret store, one-shot.** Not phased — no dual-write and no read-flip: one migration that ends at the final shape is correct here (one demo tenant, no live users, every step idempotent and re-runnable), with a backup taken first and
- [ ] **W-006 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.

### verticals (2)

- [ ] **W-009 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-010 · `VER-08`** — **clause (2) is parked (§52)** — `commerce.orders.search` still filters on `contextDateField: "paidAt"` while the summary displays `paidAt ?? instance.createdAt`, so filter and shown date disagree when a provider sends no event time; that is the "order date" ambiguity the parked decision covers, and it is not re-decided here. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2734 passed / 13 skipped**, verticals

### workers + edge (1)

- [ ] **W-012 · `WRK-01`** — SAFETY: Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14). **Status note 2026-12-02:** the remaining work is an **owner-side operational action** — rotate the live credentials, then rewrite the literals in the runtime files (docker-compose, con
