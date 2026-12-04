# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **177** |
| remaining rows | 13 |
| of those: work items | **13** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CM-12`** — define the canonical operation set, write the first provider bindings, implement `integrations.call`, delete `proxyProvider`, and test the five cases (unknown operation, no path override through params, bounded `limit`, one operation across two provider paths, missing connection). Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §J. A tenant-facing **provider enable/disable toggle** is queued separately as §K: the existing `Int
- [ ] **W-004 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-005 · `SRV-EX-11`** — the five lockstep step lists and the property-keyed step shape — a discriminated-union rewrite of a 778-line contract used by seeds and tests, taken as its own issue.
- [ ] **W-006 · `SRV-ID-04`** — ** step 6 (verify + login round-trip — this needs a **custom provider with a stored secret**, and the tenant has only the three **built-in** providers, which hold no credentials by design; it also needs a writable store, which requires Vault — neither exists in this environment, and the register says so rather than simulating it), step 7 (delete the inline fallback; safe for this tenant the moment its three rows are confirmed 
- [ ] **W-007 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-008 · `CLI-01`** — item (1), `paths`/`nav` on `LayoutDefault` with `ROUTE_TABLE` derived — **and the row's "install-blocked (§36)" note is stale**: offline workspace installs now work (this session added `react-dom` to `@noname/extensions` and types to match, 0 bytes downloaded), so what remains is the derivation itself, not permission to take the dependency. Item (3) belongs to CLI-02. Gates: workspace typecheck 0, biome 0, contracts 0, full su
- [ ] **W-009 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-010 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-011 · `VER-08`** — **clause (2) is parked (§52)** — `commerce.orders.search` still filters on `contextDateField: "paidAt"` while the summary displays `paidAt ?? instance.createdAt`, so filter and shown date disagree when a provider sends no event time; that is the "order date" ambiguity the parked decision covers, and it is not re-decided here. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2734 passed / 13 skipped**, verticals
- [ ] **W-012 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.
- [ ] **W-013 · `WRK-01`** — SAFETY: Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14). **Status note 2026-12-02:** the remaining work is an **owner-side operational action** — rotate the live credentials, then rewrite the literals in the runtime files (docker-compose, con

## The same items grouped by area

### client shell (2)

- [ ] **W-008 · `CLI-01`** — item (1), `paths`/`nav` on `LayoutDefault` with `ROUTE_TABLE` derived — **and the row's "install-blocked (§36)" note is stale**: offline workspace installs now work (this session added `react-dom` to `@noname/extensions` and types to match, 0 bytes downloaded), so what remains is the derivation itself, not permission to take the dependency. Item (3) belongs to CLI-02. Gates: workspace typecheck 0, biome 0, contracts 0, full su
- [ ] **W-009 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.

### extensions (1)

- [ ] **W-012 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.

### server (7)

- [ ] **W-001 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CM-12`** — define the canonical operation set, write the first provider bindings, implement `integrations.call`, delete `proxyProvider`, and test the five cases (unknown operation, no path override through params, bounded `limit`, one operation across two provider paths, missing connection). Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §J. A tenant-facing **provider enable/disable toggle** is queued separately as §K: the existing `Int
- [ ] **W-004 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-005 · `SRV-EX-11`** — the five lockstep step lists and the property-keyed step shape — a discriminated-union rewrite of a 778-line contract used by seeds and tests, taken as its own issue.
- [ ] **W-006 · `SRV-ID-04`** — ** step 6 (verify + login round-trip — this needs a **custom provider with a stored secret**, and the tenant has only the three **built-in** providers, which hold no credentials by design; it also needs a writable store, which requires Vault — neither exists in this environment, and the register says so rather than simulating it), step 7 (delete the inline fallback; safe for this tenant the moment its three rows are confirmed 
- [ ] **W-007 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.

### verticals (2)

- [ ] **W-010 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-011 · `VER-08`** — **clause (2) is parked (§52)** — `commerce.orders.search` still filters on `contextDateField: "paidAt"` while the summary displays `paidAt ?? instance.createdAt`, so filter and shown date disagree when a provider sends no event time; that is the "order date" ambiguity the parked decision covers, and it is not re-decided here. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2734 passed / 13 skipped**, verticals

### workers + edge (1)

- [ ] **W-013 · `WRK-01`** — SAFETY: Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14). **Status note 2026-12-02:** the remaining work is an **owner-side operational action** — rotate the live credentials, then rewrite the literals in the runtime files (docker-compose, con
