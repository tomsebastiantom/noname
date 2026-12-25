L87 page-flow walk findings D-027–D-030 + F5 — fix evidence (2026-12-24)

Fix commits:
- `bf25d6e0` fix(l87): close page-flow walk findings D-027-D-030
- `e0a0794c` fix(l87): refuse unregistered content types and stop priming a missing page type
(L89 merge `3fb04b39` sits between them; the fix commits are on main and pushed.)

Files here:
- `browser-walk.txt` — live re-walk after the owner's stack restart: fresh-demo run without page type,
  tenant-registered `page` run, apply/publish timing, page-card Live copy after panel re-seed, live storefront,
  cleanup. Covers D-028 in the browser, D-030 live, D-029 content path and cleanup.
- `no-page-fallback-run.txt` — direct-API run on the final prompt with no `page` content type: agent proposes
  layout only, never targets an unrelated type, and says why (D-029 fresh-demo side).
- `api-direct-page-type-run.txt` — direct-API run d1b842e5 with a tenant-registered `page` type + gpt-4.1-mini:
  both drafts, apply 1067 ms, publish 728 ms, `contentRef:"page:…"`, `contentPublished:true`, content entry
  published (server-side truth for D-029 content + publish; prompt at that moment still mentioned `page` as an
  example — the final prompt was verified in the browser run).
- `api-direct-content-publish-run.txt` — earlier direct-API run e81bfe69: layout+content apply and publish with
  a page contentRef (same path, before the no-priming prompt tweak).
- `gates.txt` — static gates + focused/broad tests + typecheck recorded on the fix commits.
- `cleanup.txt` — artifacts removed and final tenant state; retained `admin_agents_run` revision 4 and walk
  setup/history.
- `../LIVE-WALK-PAGE-FLOW.md` §"Fix and re-verification" — narrative and F1–F5 closure table.

Reading notes:
- The fresh demo intentionally has no built-in `page` content type (`a8df0f02` removed it; `content-type-drift.test.ts`
  guards against re-seeding). The content half of the page flow is exercised with a **tenant-registered** `page`
  content type (walk setup, removed again); on a fresh demo the agent now proposes layout-only with a reason.
- `seed:admin-registry` must re-run on existing tenants after this change so the published `admin_agents_run` panel
  gains `pageLiveDescription`; before the re-seed the Live card rendered with no description (the private sentence
  was already hidden).
- Server-side apply/publish in the browser run: apply audits all within ~1 s of the click; publish audit ~6 s after
  the click. The original first-walk ~10 s server gap was not reproduced; the fix removes the response-loss at the
  edge (30 s budget for these two writes) and reconciles ambiguous failures on the client. Root cause of the
  original spike remains un-isolated (recorded in LIVE-WALK-PAGE-FLOW.md).
- gpt-4o-mini sometimes emits invalid layout props (`StackBase`/`Stack`) causing `generateLayoutDraft` retries to
  fail with no drafts; that is a pre-existing model-output flake unrelated to D-027–D-030 (seen once during the
  re-walk and recorded in browser-walk.txt).
- D-027 is covered by unit tests (non-UUID media/reference rejected before storage lookup); the live re-walks used
  the simple `page` type whose fields are flat strings, so no media/reference value was generated to exercise it
  end-to-end in a model run.
