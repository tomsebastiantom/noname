> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Remaining work — my side — 2026-11-29

> **Historical - superseded 2026-12-04.** This was the open list at hand-off on 2026-11-29; the audit programme
> closed at 187 FIXED / 1 PARTIAL / 2 SKIPPED / 0 OPEN. Do not pick work from it. See `docs/AUDITS-CLOSED.md`.
> **Not here:** the other session's in-flight work (B3 boundary refactor, eval/secrets/ai-generation
> edits) and the `dev.mjs` supervision change, which was explicitly skipped.

---

## 1. Done and shipped (for reference)

| Area | State |
|---|---|
| `GET /api/tenants/:id/bootstrap` composed from settings + release pointer, `no-store`; `PUT /catalog` and the Redis manifest store deleted | shipped, live |
| `extensions` in tenant settings; marketplace dropped; seeds write settings; `:3100` | shipped |
| Publishable key: read from the boot document, no `sessionStorage`, one refetch + retry on 401, no login redirect; commerce cart follows `/bootstrap` | shipped |
| Release-pointer ownership: `release_org_id` + `previous_release_org_id`, expand/backfill (0030) and **contract (0031)**, single-query read, fail-closed | shipped, live |
| Postgres guard rails, `pg_stat_statements`, Dragonfly durability + cache/queue split (R2) | shipped, live |
| Host memory: `.wslconfig` caps the Rancher VM at 4 GB (was ~7.8 GB) | applied |

## 2. Open on my side

1. **`dev.mjs` supervision** — *skipped on instruction.* The defect remains: any child exit tears down the
   whole stack, and a killed parent leaves `workerd`/`rspack` holding the ports. If it is picked up:
   restart the exited child with bounded backoff, and wait for ports to be free on shutdown.
2. **Boot-call consolidation** — the client still makes three requests at boot (tenant resolve, bootstrap,
   edge schema). `bootstrap` is the natural place to absorb them; not started.
3. **`domains/tenant → domains/publishing` rename** — decided and gated in `CONTEXT.md`; best done with B3,
   which the other session is already driving.
4. **Marketplace** — removed from the response because nothing wrote it. If built: an install record in
   Postgres plus an artifact pin in a release `config` artifact; the ADR records the reasoning.
5. **Domain/site admin surface** — slug lives in `tenant_settings` with uniqueness checks, but there is no
   tenant admin page and no platform-admin override, and a change must purge the edge KV key
   (`slug:<old>`/`slug:<new>`, ~60 s TTL). Design recorded in `CONTEXT.md`; not implemented.
6. **Release-pointer contract follow-ups** — `previous_release_org_id` remains nullable by design (null when
   there is no previous release); no further migration needed. The classifier reports the contract
   statement as `unknown` (its taxonomy has no `SET NOT NULL` category); overall PROMOTABLE, 0 destructive.

## 3. Plan items still untouched (from the remediation plan)

- **B5 remainder:** collab protocol owned twice; `createServiceAccountToken` → `@noname/auth`.
- **B7:** CI gates (typecheck + tests + boundary rule + grep budgets) — depends on B3.
- **B4:** `ContentDocument` invariants, application layer per command, `ports.ts` split, `Money` — the
  largest bundle (12 findings).
- **B9** on its triggers (GIN at >10k documents, keyset pagination, `count(*)` totals, PgBouncer, FKs,
  uuidv7, Stream fan-out, partitioning at 100 GB).

## 4. Verification state at hand-off

- Scoped: release domain tests green (80 passed) after the contract change; typecheck 0.
- Last full-suite run before the contract: **311 files / 1,719 tests**, 13 integration skipped, exit 0.
- The full suite was **not** re-run after the contract migration (it only removes fallback branches; scoped
  tests cover the changed paths).
- Live stack at hand-off: API/edge/client listening, `/bootstrap` 200 with `no-store`; the stack is shared
  with the other session and is treated as read-only from here.
