> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# ANALYSIS — dev-only shortcuts that are wrong in production

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). F1 and F2 are closed; F3–F12 are deliberately open for
> a dev-only deployment.

**Date:** 2026-11-27 **Scope:** whole repo — 1,924 tracked files scanned (`git ls-files`, so no `node_modules`)
**Status:** analysis only. Nothing changed. Every row below was read, not inferred from a grep hit.

---

## 1. Verdict

Two different things are mixed together in this codebase, and they need opposite treatment:

| | What it is | Verdict |
|---|---|---|
| **A** | Dev-only code that **will run in production** | 12 findings, 3 P0 — fix |
| **B** | Deliberate dev tooling (seeding, `scripts/init`, `cli`, `eval`, compose) | correct — do not touch (§5) |

**The root cause is one thing: production mode is never on.**

The only deploy path in the repo (`deploy/base` + `overlays/local`) declares itself dev-grade:

- `deploy/app/server.Containerfile:12` — `ENV NODE_ENV=development`, and its own header says *"a dev-grade image on purpose… runs the TypeScript entrypoints through tsx… avoids pretending a production build pipeline exists"*
- `deploy/base/app/api.yaml:67,124`, `deploy/base/jobs/identity.yaml:96`, `deploy/base/jobs/seed.yaml:38` — `NODE_ENV: development`
- images are `localhost/noname-api:dev` with `imagePullPolicy: IfNotPresent`; the API pod carries a `socat` **localhost** proxy because the issuer is `http://localhost:8080`

Consequence: **every `NODE_ENV === "production"` guard in the code silently takes the dev branch**, so the code's own safety rails never fire. §2 lists what that switches off. This is the finding to fix first, because it converts "misconfigured" into "looks healthy".

Corollary, worth stating plainly: there is **no production overlay, no `dist` build, no pruned prod dependency set** for the API. The edge worker is the only component with a real `[env.production]`.

---

## 2. What `NODE_ENV=development` in deploy switches off

| Rail (fires only in production) | File | Dev branch taken instead | Consequence once deployed |
|---|---|---|---|
| Unsubscribe HMAC secret must be configured | `notifications/unsubscribe-token.ts:22-31` | falls back to `WORKER_SERVER_SECRET`, then the literal `"dev-comms-unsubscribe-secret"` | forgeable unsubscribe links *if* the shared secret is ever unset |
| Preview cookie must be `__Host-` + `Secure` | `preview/token.ts:30-49` | plain `nn_preview`, no `Secure` | cookie sendable over HTTP, no browser-enforced domain isolation |
| Report exports must have R2 | `reports/storage.ts:111-123` | filesystem `.reports` | exports silently lost when the pod restarts |
| Publishable keys are `live` | `documents/services/tenant-settings.service.ts:10-13` | `pk_test_*` | every tenant key mislabelled |
| Role fallback is disabled | `auth/jwt/roles.ts:37-47` | fallback allowed if the env var says so | cross-project role bleed if the flag is ever set |
| `VAULT_AUTH_MODE=token` must be refused | `eval/src/vault-auth.ts:65-80` | allowed | eval can boot with a dev vault token |
| Analytics / extensions / LLM dev branches | `analytics/adapters/clickhouse.ts:45`, `integrations/extension-dispatcher.ts:36`, `ai-generation/llm-env.ts:24` | dev paths | silent misconfiguration instead of boot failure |

The `reports/storage.ts:107-110` comment states the intent exactly — *"Production without R2 is a boot failure, not a filesystem fallback"* — and the deployment defeats it.

---

## 3. Findings, by severity

### P0 — security or data loss

> **Status 2026-11-27: F1 is fixed under B0** — production guard in `preview/token.ts`, a boot-time assertion for the
> signing secrets (fails before any DB work), and the missing keys in `.env.example`. F2 was already guarded in code
> (`unsubscribe-token.ts` throws when no secret is configured in production). The finding rows below stay as the
> record of what was wrong; dev/test behaviour (the literal) is unchanged by design.

| # | Where | What is dev-only | Prod expectation | Why it matters now |
|---|---|---|---|---|
| **F1** | `server/src/domains/preview/token.ts:51-57` | `secret()` falls back to the literal `"dev-preview-session-secret-do-not-use-in-production"` — **no `NODE_ENV` guard, no throw** | must fail to boot without `PREVIEW_SESSION_SECRET`/`AUTH_SECRET` | neither var exists in `.env`, `.env.cluster` or `.env.example`; a repo-known key signs the preview cookie → **any org's unpublished content is readable by forging the cookie** |
| **F2** | `server/src/domains/notifications/unsubscribe-token.ts:22-31` | dev literal secret (after the shared-secret fallback) | required secret in prod | masked today by `WORKER_SERVER_SECRET`; one unset var away from forgeable unsubscribe |
| **F3** | `deploy/*` + `reports/storage.ts` | `NODE_ENV=development` | `production` | report exports land on ephemeral container disk (§2) |
| **F4** | `client/src/auth/session.ts:6-14` | `Domain=.localhost` cookie, `biome-ignore`d as *"in dev"* | cookie scoped to the real origin, `Secure`, ideally HttpOnly | on a real host the browser **silently drops it** → cross-subdomain auth and the preview flow break; where it does work the JWT is JS-readable |

### P1 — features that are broken or dead in production

| # | Where | What | Effect in prod |
|---|---|---|---|
| **F5** | `client/src/auth/oauth.ts:55-57` | `oauthRedirectUri()` returns `${protocol}//localhost:5173/auth/callback`, no host check, used at `idp-login.ts:30,73` | every OAuth/IdP login sends a `redirect_uri` the IdP will reject → **social login cannot work** |
| **F6** | `server/.../notifications/marketing-compliance.ts:10-16` | `STORE_PUBLIC_ORIGIN` missing → `http://${slug}.localhost:5173`, slug defaults to `"yogastore"` | marketing emails carry localhost "Manage preferences" + `List-Unsubscribe` URLs → CAN-SPAM/RFC 8058 non-compliance |
| **F7** | `server/.../auth/adapters/zitadel/users.ts:49-54` | `STORE_PUBLIC_BASE_URL` missing → localhost reset link; uses a *different* var than F6 | password-reset emails link to localhost |
| **F8** | `client/src/platform/browser-observability.ts:22-26,107` | `replay: { sampleRate: isLocalDevHost() ? 1 : 0 }` | **session replay is 0% on every non-localhost host** — the feature is dead in prod by construction |
| **F9** | `packages/workers/wrangler.toml` | `[env.production]` overrides only `API_ORIGIN`, `ZITADEL_ISSUER`, KV, R2 — `ZITADEL_CLIENT_ID`, `ZITADEL_PROJECT_ID`, `ZITADEL_PLATFORM_PROJECT_ID` are inherited from the dev `[vars]` (local ZITADEL ids) | a production edge deploy validates against the **local dev project** unless those are set out-of-band |
| **F10** | `server/.../documents/services/tenant-settings.service.ts:11` | `pk_test_*` | tenant keys mislabelled live (see §2) |

### P2 — dev instructions and localhost links shown to real users

| # | Where | Text shown |
|---|---|---|
| F11 | `client/src/lib/api.ts:8-9,29,43,46` | *"Please sign in to edit this page (admin@zitadel.localhost on yogastore.localhost:5173)"* — also the **auth sentinel** for `isAuthError`, and *"Run `pnpm dev`…"* / *"restart `pnpm dev`"* |
| F12 | `client/src/platform/use-app-page-loader.ts:147` | *"Use {slug}.localhost:5173 — e.g. yogastore.localhost:5173 (run pnpm seed:demo)"* |
| — | `catalog/src/login-form-labels.ts:139` | `invalidHost: "Use {slug}.localhost:5173/login …"` |
| — | `layout-defaults/src/labels.ts:496` | *"No layout templates yet. Seed with pnpm seed:demo."* |
| — | `client/src/auth/org.ts:9,36` | *"Missing store subdomain — use {slug}.localhost:5173"* |
| — | `workers/src/routes/storefront.ts:92-98` | *"Use {slug}.localhost — e.g. yogastore.localhost (deploy client bundle to R2)"* (404 page) |
| — | `TracesAdmin.tsx:46`, `editor/agent/agent-task-diagnostics.ts:27-29` | hardcoded `http://localhost:16686/trace` links |
| — | `client/src/auth/config.ts:15-21` | platform-console detection is `host === "platform.localhost" \|\| host.startsWith("platform.")` |

F11 deserves special note: the dev credential string is not just copy — `isAuthError()` matches on it (`api.ts:27-35`), so **editing the message silently disables the editor's auth redirect** (class C3 in the earlier client analysis).

---

## 4. The missing production environment contract

These variables are read by shipped code and appear in **no** env file in the repo (`.env`, `.env.cluster`, `.env.example`), so their localhost fallbacks are live:

| Variable | Read at | Fallback | Fix |
|---|---|---|---|
| `STORE_PUBLIC_ORIGIN` | `marketing-compliance.ts:11` | `http://<slug>.localhost:5173` | required in prod (F6) |
| `STORE_PUBLIC_BASE_URL` | `zitadel/users.ts:51` | same | required in prod (F7) — **and unify with the var above** |
| `CLIENT_DEV_PORT` | both | `5173` | should not exist in prod at all |
| `PREVIEW_SESSION_SECRET` / `AUTH_SECRET` | `preview/token.ts:53-54` | literal | required (F1) |
| `COMMS_UNSUBSCRIBE_SECRET` | `unsubscribe-token.ts:24` | `WORKER_SERVER_SECRET` → literal | required (F2) |

`.env.cluster` is also dev-shaped: `POSTGRES_PASSWORD=noname_dev`, `KETO_GRPC_INSECURE=true`, `AGENT_TOKEN_SECRET=dev-agent-secret`, `VAULT_TOKEN=dev-root-token`, `COMMERCE_BACKEND_URL=http://localhost:3101/hook` (*"dev stub; production uses deployed URLs"*), `ZITADEL_ISSUER=http://localhost:8080`. `MASTRA_ORCHESTRATE_MOCK=false` is correctly off.

---

## 5. Deliberately dev-only — do not "fix" these

`packages/seeding/*`, `scripts/init/*` (Zitadel/Nango provisioning, `pnpm init:*`), `packages/cli/*`, `packages/eval/*` browser checks, `docker-compose.yml`, `deploy/overlays/local/*`, `wrangler.toml [dev]` + top-level `[vars]`, `packages/fixtures/*`, and every `*.test.ts`. These are tools whose job is to run on a developer machine; their localhost defaults are the point.

The honest reading: the repo's **dev tooling is in good shape**. What is missing is a *production* profile — one env contract, one boot-time assertion pass, one manifest overlay.

---

## 6. Fix order

| Step | Change | Unblocks |
|---|---|---|
| 1 | Add the 5 vars of §4 to the deploy env (`.env.example` + a real prod env file) and make each one **throw at boot** when `NODE_ENV=production` instead of falling back (F1, F2, F6, F7) | the whole security class |
| 2 | Flip deploy to `NODE_ENV=production` and fix the four things it exposes: reports storage (F3), preview cookie name/`Secure` (F1/§2), `pk_live_` keys (F10), role fallback (§2) | "dev mode in prod" root cause |
| 3 | Make the OAuth redirect derive from `window.location` (F5) | social login |
| 4 | Scope the token cookie to the real host; keep `Secure`; stop using `document.cookie` for a JWT (F4) | auth + preview |
| 5 | Give session replay a configured sample rate (F8); add the production edge vars to `wrangler.toml` (F9) | analytics + edge |
| 6 | Replace the P2 strings with host-neutral copy, and replace the `isAuthError` string match with the existing `ApiAuthError` type | hygiene, and removes a silent-failure trap |

One fix covers the whole class, and is worth doing regardless of the above: **no fallback may be used when `NODE_ENV=production`.** A single `assertProductionEnv()` run at boot, listing the 5 vars of §4 plus `ZITADEL_ISSUER`/`STORE_PUBLIC_*`, turns every "silently wrong" case into a crash on deploy — the same rail `reports/storage.ts` already tries to be.

## 7. Re-run the evidence

```powershell
# 1. prod-mode declarations
git grep -n 'NODE_ENV' -- deploy .env.cluster
# 2. localhost fallbacks in shipped code (should fall to 0 after step 6)
git grep -n 'localhost:\|127\.0\.0\.1:' -- 'packages/*/src/**' ':!*.test.ts'
# 3. dev instructions in user-facing strings
git grep -n 'pnpm dev\|pnpm seed:demo\|pnpm init:' -- 'packages/*/src/**'
# 4. secret fallbacks that lack a NODE_ENV guard
git grep -n 'dev-.*secret\|dev_secret' -- 'packages/*/src/**'
```

| Metric | Today | Target |
|---|---|---|
| deploy manifests declaring `NODE_ENV=production` | 0 | 1 (API) + edge `[env.production]` |
| dev copy in non-tooling packages (`client`, `catalog`, `server`, `layout-defaults`) | 13 | 0 |
| hardcoded origins in shipped behaviour (OAuth redirect, cookie domain, replay gate, trace links) | 6 | 0 |
| secret fallbacks without a prod guard | 2 (F1, F2) | 0 |
| features silently disabled off-localhost | 2 (replay, OAuth) | 0 |

(The other 13 dev-copy hits are in `seeding` and `cli` — tooling, listed in §5.)
