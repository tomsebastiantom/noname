> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# HANDOFF — continuing the 2026-11-26 audit pack

**Written 2026-12-04 at `8385a1e8`; superseded the same day when the pack closed. Do not work from this file.**

This exists because the working session gets compacted, and the durable state is the repository, not anyone's memory. Everything below was read from the tree at the commit above; if it disagrees with the tree, **the tree wins**.

---

## 1. State

| | count |
|---|---|
| FIXED | **187** |
| PARTIAL | **1** |
| SKIPPED | **2** |
| OPEN | **0** |

Register: `docs/2026-11-28/AUDIT-STATUS.json` (live). Frozen: `docs/2026-11-26/**` — never edit.
Queue: `docs/2026-11-28/WORK-QUEUE.md` (generated). Decisions: `docs/2026-11-28/OWNER-DECISIONS-TAKEN.json`.

### The 1 PARTIAL row — no code left in it

| row | remainder |
|---|---|
| `EXT-02` | **a production bucket policy.** The code half is done: packs are keys plus short-lived signed URLs, assets mint on read behind `AssetReadGrant`, drafts in admin rich text resolve through an authorised path, and `check:private-bucket` sends unsigned GETs and requires 403 for both a known and a missing key. What remains is setting the policy in production and running that command — the dev stack (s3rver) neither validates signatures nor enforces policy, so it cannot answer. |

### The 2 SKIPPED rows — reasons, not silences

| row | why |
|---|---|
| `SRV-ID-04` | every layer proven live against Vault; the last click needs a real external OAuth IdP. |
| `WRK-01` | the owner rotates the live credentials later; rewriting the runtime literals before rotation would leave the same secrets in history. |

## 2. The per-round protocol (do not improvise)

```
implement (scoped gates while working)
  → code-review BOTH axes on the diff      ← before verifying, so a finding cannot invalidate the gate run
  → fix findings at root cause
  → verify ONCE: pnpm -r typecheck && pnpm check && npx tsx scripts/check-contracts.mts && npx vitest run
  → update the register row (PARTIAL rows must end with a literal `Remaining:` token)
  → node scripts/build-closeout-sections.mjs && npx tsx scripts/build-work-queue.mts
  → conventional commit naming the row id → push main → verify HEAD == origin/main
```

Gates in full, from repo root:

```powershell
pnpm -r typecheck                 # MUST be the last command before a commit
pnpm check                        # biome
npx tsx scripts/check-contracts.mts
npx vitest run
```

**Lesson paid for twice:** `vitest` transpiles without typechecking. A rename looked verified because tests passed; only `pnpm -r typecheck` caught it. Similarly `scripts/` is **outside** `pnpm -r typecheck`, which hid 24 type errors and a broken import — when you touch a script, typecheck it standalone:

```powershell
node packages\server\node_modules\typescript\lib\tsc.js --ignoreConfig --noEmit --skipLibCheck `
  --module esnext --moduleResolution bundler --target es2022 --strict scripts\<file>.ts
```

**In-flight work is not a claim.** If another lane/agent is mid-edit, the tree is red for its files only; verify and commit only what is independently green, and say so.

---

## 3. Hard constraints that have bitten

- `packages/server/src/bootstrap.ts` — **hard ceiling 753 lines** (ratchet test). Pass one value rather than several fields; extract composition to `packages/server/src/composition/`.
- Register rows: a PARTIAL row's text must contain a literal `Remaining:` token or `packages/server/src/audit-register.test.ts` fails. When you rewrite a row, finish the prose with `**Remaining:** …`.
- Error taxonomy: no raw `throw new Error` in `packages/server/src` (ratchet counts them; 1 allowed). Use `ValidationError`/`NotFoundError`/`ServiceUnavailableError`/`ContractError`.
- Contract census (`scripts/check-contracts.mts`): wire-named interfaces (`*Request|*Response|*Payload`) outside contracts must stay **18**; client path literals **7**; cast sites **10**. Rename internal inputs so they are not wire-named (e.g. `DeliveryPlan`, not `DeliveryRequest`).
- Biome renames unused params (`_x`) and prunes imports — re-check after scripted edits.
- Windows/PowerShell: no `&&`, no heredocs. Write a `.mjs` to `$env:TEMP` and run `node` it, with `execSync` for git.

---

## 4. The two decisions still needed from the owner

Both were checked against `OWNER-DECISIONS.md`: **neither is recorded** (section "Open decisions (0)" covers earlier ones only).

**A. `VER-08` clause 2 — what is "the order date"?** The filter uses `contextDateField: "paidAt"`; the summary displays `paidAt ?? instance.createdAt`, so a provider that sends no event time makes filter and label disagree.
Recommendation **(a)**: filter on the same expression the summary shows. Shopify separates `processed_at` from `created_at` but *exposes both*; it never lets a filter and a label disagree. Cost: an order with no provider timestamp is searchable by our recording time — which is already what the UI shows.

**B. `SRV-CX-02` — split `DocumentStorage`?** One interface, 30 methods, 12 domains; most consumers use 3–5.
Recommendation **(a)**: split by aggregate, keep `DocumentStorage` as a composite so no call site changes at once, then shrink. Precedent: one repository per aggregate (Spring Data, Rails). Cost: multi-round mechanical refactor across ~54 files; every domain's test fake changes once. Benefit: a test can fake a 4-method port.

Under the standing authorisation the agent may take these and record them; the owner asked to be asked, so ask once and proceed if told "take your recommendations".

---

## 5. `SRV-ID-04` — the one remaining env-dependent item

Proven live against real Vault on 2026-12-04: provider created through the edge → document holds only `secretRef` → Vault holds the secret at `secret/data/noname/orgs/<org>/auth_provider/<key>` → publishing read it back from Vault and ZITADEL accepted it (`idpIds: custom:…`) → the login page rendered "Continue with Verif Roundtrip".

**What remains:** clicking that button. ZITADEL answered `{"code":5,"message":"Not Found"}` because the verification provider pointed at ZITADEL itself (nested IdP loop). Completing it needs a **real external OAuth IdP**. If doing this, also note: the demo org had **no login policy** — it was created (`POST /management/v1/policies/login` with `x-zitadel-orgid`) and **kept**, because its absence was a defect.

Proof script (safe, read-only): `npx tsx packages/server/scripts/prove-auth-provider-secrets.mts` → currently `3 passed, 2 skipped, 0 failed`. SKIPs are printed on purpose; exit code is 1 only on FAIL.

---

## 6. Environment (each fact cost time)

| thing | fact |
|---|---|
| API | `:3100`, start from `packages/server` with `$env:PORT="3100"; $env:RUN_WORKERS="true"; node ..\..\node_modules\tsx\dist\cli.mjs src\index.ts` (background job) |
| edge | `:8787`; login must go **through the edge** — the API answers `{"error":"Request must come through edge worker"}` |
| client | `:5173`, tenant host `yogastore.localhost` |
| ZITADEL | `:8080`; the port-forward **dies silently** → API login returns 500 with `ECONNREFUSED`. Restore: `kubectl -n noname port-forward svc/zitadel 8080:8080`. Issuer answers over `localhost:8080` — **`127.0.0.1` 404s because it routes by Host** |
| Vault | `http://127.0.0.1:30200`, token `dev-root-token`, mount `secret` — **it is running and writable**, contrary to earlier assumptions |
| demo login | `admin@zitadel.localhost` / `NonameAdmin1!`; token via `POST http://yogastore.localhost:8787/api/auth/yogastore/login` |
| browser | DSH sidebar tools only; **never open the DSH Plugins page**; one browser instance, so walks serialise |

**DB access:** `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "<sql>"`. `document_ops` columns are `operation`, `server_version`, `payload` (not `kind`/`op_type`).

**Data-work rules:** snapshot before destructive change, prefer additive, state the rollback in the same message. Every verification row created this session was deleted afterwards, plus its Vault secret and `idpIds` entry — do the same.

---

## 6c. The dev stack could not boot, and one default was wrong (2026-12-04)

Restarting from source to verify today's refactors found **two environment gaps and one real defect**:

1. `.env` had **no R2 config**, and `createAssetStorage` throws without it, so `pnpm --filter @noname/server dev`
   died before binding a port. Fixed additively in `.env` with the s3rver values (`R2_ENDPOINT=http://127.0.0.1:30900`,
   `R2_BUCKET=noname-assets`, `R2_ACCESS_KEY_ID/SECRET=S3RVER`, `R2_PUBLIC_BUCKET`, `ASSET_PUBLIC_BASE_URL`).
2. The **s3 port-forward was dead**. Restored with `kubectl -n noname port-forward svc/s3 30900:9000`; `http://127.0.0.1:30900/` → 200.
3. **`packages/server/src/index.ts` defaulted to port 3000**, which contradicts this repo's own rule that the API is
   **never** on 3000. A default that disagrees with the documented contract is how a server ends up somewhere nobody
   looks, and it did: the boot failed with `EACCES 0.0.0.0:3000` before I read the line. The default is now **3100**,
   and `.env` states `PORT=3100` explicitly.

After those three, the API boots from current source and `/health` answers 200 on :3100. The **live walk of the
refactors in §6b is still outstanding**: the storefront/edge/client still need to be running from current code
before the five checks mean anything.

## 6b. Live walk of the auth and storage splits — DONE 2026-12-04 17:4x

Stack rebuilt from current source: k8s port-forwards (postgres 5432, dragonfly 6379, s3 30900, zitadel 8080), then
`pnpm --filter @noname/server dev` (:3100), `@noname/workers dev` (:8787) and `@noname/client dev` (:5173).
`/health` → 200 and `/ready` → `{"ready":true,"checks":{"database":true,...}}`.

Walked with the DSH sidebar browser, on the **client dev origin** (`yogastore.localhost:5173`):

| # | check | result |
|---|---|---|
| 1 | storefront renders seeded content | **PASS** — "Welcome to Noname / Summer sale — 20% off yoga mats this week!" |
| 2 | admin login (`admin@zitadel.localhost`) | **PASS** — lands on `/` with Preferences / Security / Sign out |
| 3 | authorization projection (SRV-ID-05) | **PASS** — role-gated admin nav (Overview, Pages, Content, Forms, Layouts, Auth settings, Integrations, Team members, Content access, Login appearance, Agents, Audiences, Observability, Account security) and the draft-write "Edit page" affordance only for the signed-in admin |
| 4 | storage split read path (SRV-CX-02) | **PASS** — `/admin/content` lists content types (page 2 fields, editor_prefs 5, notification_email 4, auth_provider 10, product 6); `/admin/content/product` lists the entry **Blue Sneakers · published** |
| 5 | draft asset thumbnail (EXT-02) | **NOT COVERED** — no draft asset in rich text was exercised; still outstanding, and it is the only check without live evidence |

Public endpoints verified directly from the page on current code: `/api/tenants/resolve/yogastore`, `/api/tenants/yogastore/bootstrap`
and `/api/auth/yogastore/config` all 200 with correct payloads. **The paths are plural and site-scoped** — a singular
`/api/tenant/resolve/...` 401s because it matches no public route, which is what made a healthy edge look broken for a round.

Known non-defect: the **edge origin (:8787) serves a stale built client**, so its login shell renders empty. The client dev
origin works; the edge needs a client build before that origin is representative. Not a server regression.

## 6c. The dev stack could not boot, and one default was wrong (2026-12-04)

Restarting from source to verify today's refactors found **two environment gaps and one real defect**:

1. `.env` had **no R2 config**, and `createAssetStorage` throws without it, so `pnpm --filter @noname/server dev`
   died before binding a port. Fixed additively in `.env` with the s3rver values (`R2_ENDPOINT=http://127.0.0.1:30900`,
   `R2_BUCKET=noname-assets`, `R2_ACCESS_KEY_ID/SECRET=S3RVER`, `R2_PUBLIC_BUCKET`, `ASSET_PUBLIC_BASE_URL`).
2. The **s3 port-forward was dead**. Restored with `kubectl -n noname port-forward svc/s3 30900:9000`; `http://127.0.0.1:30900/` → 200.
3. **`packages/server/src/index.ts` defaulted to port 3000**, which contradicts this repo's own rule that the API is
   **never** on 3000. A default that disagrees with the documented contract is how a server ends up somewhere nobody
   looks, and it did: the boot failed with `EACCES 0.0.0.0:3000` before I read the line. The default is now **3100**,
   and `.env` states `PORT=3100` explicitly.

After those three, the API boots from current source and `/health` answers 200 on :3100. The **live walk of the
refactors in §6b is still outstanding**: the storefront/edge/client still need to be running from current code
before the five checks mean anything.

## 6b. Live verification is OUTSTANDING for today's refactors (2026-12-04)

The stack that is running right now was started at **09:53**, before the auth split (14:00) and the storage split (14:30–16:00), so
it cannot verify them. A browser walk of `http://yogastore.localhost:8787/` at 16:06 reached a login shell that renders **empty**
(`#root` present, no surface inside) — that is a state of the **stale instance**, not evidence about the refactors, and it must not be
recorded as either a pass or a regression.

**Do not claim a walk that did not happen.** The correct next step, in this order:

1. Restart API (:3100), edge (:8787) and client (:5173) from current source (`pnpm --filter @noname/server dev` etc., never port 3000).
2. Walk with the DSH sidebar browser: storefront renders products → login as `admin@zitadel.localhost` → `/api/auth/session` returns
   `roles`/`permissions`/`teamRole` (the projection moved in SRV-ID-05) → an admin documents list loads (the storage split) →
   a draft asset in rich text shows a thumbnail (EXT-02's authorised read path).
3. Record which of those five passed.

Port notes that cost time before: the ZITADEL port-forward dies silently (restore with `kubectl -n noname port-forward svc/zitadel 8080:8080`);
the issuer answers on `localhost:8080` but **404s on `127.0.0.1`** because it routes by Host; direct API calls 401 unless they come
through the edge, so probing with curl is not a valid check of a public route.

## 7. Parallel agents — what worked, what did not

- **Fresh subagent per lane, disjoint write scope** worked: `packages/contracts`, `packages/client`+`layout-defaults`, `domains/notifications`, `domains/workflows` in parallel, each with scoped gates only.
- **Reviewers paid for themselves twice**: they found a fail-open guard and a `TypeError`-in-the-sweep that no gate could see. Run them **before** verification.
- **Do not let lanes commit**: one integrator commits, or history interleaves half-migrations.
- **Serialise**: the register file, `bootstrap.ts`, the full gate run, `git`, and the browser.
- **Tell every lane**: its scope, its scope's *exclusions*, "never git write", "report, don't fix, what is outside your scope", and "state which gates you ran with exit codes".
- Give lanes the **known trap**: a lane reported green-in-scope while HEAD was red from the integrator's own half-finished rename — and that report was the most useful message of the batch.

---

## 7b. `scripts/` — wired tools vs dead scaffolding (measured 2026-12-04)

Not everything under `scripts/` is a temporary helper, and the distinction decides what must stay green:

- **Wired operational tools** — referenced from a `package.json` script or used as a gate: `dev.mjs`, `check-contracts.mts` (**one of the four gates**), `build-work-queue.mts`, `build-closeout-sections.mjs`, `check-import-surface.mjs`, `layouts.ts`, `comms-backfill.ts`, `k8s.mjs`, `seed-demo-evidence.mts`, and the migrations/proofs added for audit rows (`migrate-auth-provider-secrets.mts`, `scrub-auth-provider-secret-ops.mts`, `prove-auth-provider-secrets.mts`). A broken one of these is a broken gate or a broken operator tool, not a broken experiment.
- **Dead scaffolding** — never wired, superseded by the sanctioned browser path. **The six `scripts/walk-*.mjs` were deleted on 2026-12-04** because the owner instruction names them: *"No playwright, no `scripts/walk-*.mjs`, no browser automation in a Node script for live verification."* They were unwired, playwright-based, and a trap for the next agent.
- **Known rot, not yet fixed:** `scripts/workflow-smoke.ts` calls `service.startRun` with the pre-`SRV-DO-05` arity (needs a fourth `actorPermissions` argument, 4 call sites) and `scripts/comms-load.ts` builds a delivery row missing `idempotencyKey`/`bodyHtml`/`bodyText`, plus an implicit-`any` job parameter. Both are **unwired**, which is exactly why they rotted. Fixed in their own round — do not "typecheck all of scripts": the `drizzle-orm`/`bullmq` TS2307s in the root project are module-resolution noise, and burying two real drifts in fourteen fake ones is how the last two rounds of this got missed.
- Rule: **the wired ones must typecheck; the unwired ones are either fixed when touched or deleted.** `scripts/` is outside `pnpm -r typecheck`, so typecheck a script you touch with the standalone command in §2.

## 8. What to do next, in order

1. **`EXT-02`** — set the prod bucket policy that denies anonymous reads on the private bucket, then run `pnpm --filter @noname/server check:private-bucket` against that environment. Exit 0 closes the row. There is nothing to build.
2. **`SRV-ID-04`** — needs a real external OAuth IdP (Google/GitHub app credentials) to finish the click.
3. **`WRK-01`** — rotate the live credentials, then rewrite the runtime literals in one pass.
4. Nothing else in the pack is open. If a new audit pack arrives, start from the queue, not from memory.

## 9. How this session actually went — the short version

Eighteen rows closed in the last stretch, and **almost every one of them was caught or corrected by something other than the author**:

- **Reviews rejected three of my own "fixes"**: a README-level rename where the real defect was a persisted public URL; a "guard relaxed" that turned a fail-safe into a fail-open; and a frozen-test argument I had accepted for leaving transitions in the adapter. Two-axis review before verification is what caught them.
- **Lanes refused bad briefs**, correctly and three times: the workflow contract was not in the package I named; `DurableRun` was deliberately never built; option B could not compile without a type lie. A lane that executes a wrong brief produces a wrong commit.
- **Tests caught five silent no-op edits** — a patch whose anchor text had been reformatted by biome is a patch that never applied while looking applied. The rule that survived: if an edit matters, assert the outcome before believing the edit.
- **Ratchets caught what reading could not**: the route census noticed a second `ok()`; the publisher ratchet noticed a count drop; the import-graph test noticed a re-added edge.
- **Register truth mattered more than register size**: two rows were describing a *worse* state than the tree (`CLI-05`, `SRV-C-08`), which is the same defect class as one describing a better state — both send the next agent somewhere wrong.
