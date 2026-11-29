# Auth — ZITADEL OIDC + Edge Worker Passthrough + HMAC

> **Historical record (2026-09-14):** This document is a historical record, not current status. See [`AUTHORITATIVE-ROADMAP-CURRENT.md`](../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md).
> Auth migrated to ZITADEL on 2026-07-13 with HMAC hardening on 2026-07-18.
> **Canonical reference:** [`docs/2026-07-13/AUTH.md`](../2026-07-13/AUTH.md)  
> **Identity decision (2026-07-25):** [`docs/2026-07-25/AUTH-IDENTITY.md`](../2026-07-25/AUTH-IDENTITY.md)

## Summary

Auth runs at the Cloudflare edge, not in the API server:

1. Browser authenticates with **ZITADEL** (authorization code + PKCE) → access token
2. Edge worker validates JWT via `@cfworker/jwt` (signature, issuer, expiry, JWKS)
3. Worker extracts `sub` → userId, org claim → tenantId, `role` → role
4. Worker signs headers with **HMAC-SHA256** (`WORKER_SERVER_SECRET`)
5. Server middleware verifies HMAC and sets tenant/user/role on context

In local dev without the edge worker, the client rspack proxy talks directly to the
API server. Missing HMAC logs a warning; requests are not blocked.

## Quick reference

| Resource | URL / detail |
|----------|--------------|
| ZITADEL Console | `http://localhost:8080/ui/console` |
| Admin login | `admin` / `<redacted 2026-11-29 — rotate this credential>` (dev only) |
| OIDC Discovery | `http://localhost:8080/.well-known/openid-configuration` |
| Worker issuer var | `ZITADEL_ISSUER=http://localhost:8080` (`wrangler.toml`) |
| Shared secret | `WORKER_SERVER_SECRET` — must match worker `.dev.vars` and server `.env` |

## What remains

| Item | Status |
|------|--------|
| JWT signature verification | ✅ `@cfworker/jwt` + JWKS |
| HMAC worker→server | ✅ Implemented |
| ZITADEL Docker auto-setup | ✅ `docker-compose.yml` |
| OIDC client app (browser) | ✅ `pnpm init:zitadel` |
| DB identity (`tenant_id` = org id) | ⚠️ Migration pending — see AUTH-IDENTITY.md |
| SPA login / token refresh | ⚠️ Not wired in client yet |
| Production hardening | ⚠️ Rotate secrets, enable TLS |

See [`docs/2026-07-13/AUTH.md`](../2026-07-13/AUTH.md) for full architecture, flow diagrams, and configuration.
