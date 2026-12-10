# RFC — avatar storage and delivery (L60)

**Status:** proposed; accepted for implementation as a separate lane after L59.
**Date:** 2026-12-09 · **Run:** `2026-12-09-admin-access` · **Depends on:** L57 (session identity), L59 (account UI)
**Out of scope:** public storefront avatars, image moderation service, hard user deletion, Gravatar.

## 1. Context

L59 ships the account page with an **initials** avatar and no upload. The next step is a real profile picture.
The repository already has an R2 asset pipeline, but it belongs to the documents domain:
`POST /api/documents/assets/upload` requires `content:draft_write`, creates a **document row of type
`"asset"`**, and inherits draft/publish semantics. Reusing it for avatars would couple profile images to
content permissions, show them in Content assets, and make “public” a side effect of publishing.

This RFC defines a dedicated avatar path that reuses the **storage primitive** (R2) but none of the
document-asset policy.

## 2. Goals

- A staff member can upload, replace and remove their own avatar.
- Avatars are **private by default**: readable only by authenticated members of the same store.
- The avatar URL is **stable** (does not expire), and is not a signed capability.
- Replacing or deleting a user removes the old bytes deterministically.
- No new identity model, no migration, no new broad permission.
- One resolver so the account page, nav and team list cannot disagree.

## 3. Non-goals

- Public CDN avatars (a separate future decision; would use a separate public bucket/prefix).
- Gravatar or any third-party avatar lookup.
- Admin editing another user’s avatar in v1 (the route shape allows it later with `auth:manage`).
- Content moderation, face detection, or image recognition.
- Hard delete of the ZITADEL account (C2, deferred).

## 4. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **Private R2 bucket**, prefix `avatars/v1/<orgId>/<userId>/<version>` | Same proven storage, no public exposure; per-user versioning makes deletion deterministic (unlike content-addressed document keys) |
| D2 | **`AvatarStorage` port** in the auth domain; R2 adapter in composition | Auth must not import the documents domain; the port keeps the boundary and is testable |
| D3 | **Self-only upload** `POST /api/auth/:orgId/me/avatar` | Target derives from the verified session; no IDOR. Staff-only check; admin path is a later addition |
| D4 | **Stable authenticated read** `GET /api/auth/:orgId/users/:userId/avatar?v=<version>` | The URL never expires; the route checks session + tenant and then streams or 302s to a short-lived presigned URL |
| D5 | **Pointer in ZITADEL metadata**: `avatarKey`, `avatarVersion` | Identity stays in ZITADEL; metadata is not a secret store, so never store a signed URL |
| D6 | **`/session` returns `avatarUrl`** (the stable route with `?v=`) and `avatarVersion` | One resolver; clients never build storage URLs |
| D7 | **Replace = new version + delete old**; delete/deactivate = delete all versions | Bounded orphans; GDPR-reasonable |
| D8 | **Re-encode and validate** on upload: JPEG/PNG/WebP, ≤5 MB, ≤4096 px, no SVG/GIF, strip EXIF | Untrusted input; avoids decompression bombs, polyglots and metadata leaks |
| D9 | **Initials fallback**; optional OIDC `picture` **off by default**; no Gravatar | Works without upload; no third-party request by default |
| D10 | **Private cache**: `Cache-Control: private, max-age=300`, `ETag`/`Last-Modified` | Caching without making the image public |

## 5. Architecture

```
POST /api/auth/:org/me/avatar
  → require authenticated staff session
  → validate + re-encode (sharp)
  → AvatarStorage.put(org, userId, bytes) → { key, version }
  → ZITADEL metadata: avatarKey=key, avatarVersion=version
  → return { avatarUrl: "/api/auth/:org/users/:id/avatar?v=version", version }

GET /api/auth/:org/users/:id/avatar?v=version
  → require authenticated session in :org
  → target user must belong to :org
  → read avatarKey from ZITADEL metadata
  → 302 to short-lived presigned URL (or stream bytes)
  → Cache-Control: private, max-age=300; ETag = version
```

`AvatarStorage` (auth port):

```
put(orgId, userId, bytes, contentType) -> { key, version }
delete(key) -> void
signedUrl(key, ttlSeconds) -> string
```

The R2 adapter uses the **private** bucket only. It does not call `promote()`. It does not create a document row.

## 6. API contract

| Method | Path | Behaviour |
|---|---|---|
| `POST` | `/api/auth/:org/me/avatar` | multipart `file`; 200/201 `{ avatarUrl, version }`; 400/413/415/429 |
| `DELETE` | `/api/auth/:org/me/avatar` | 204; clears metadata; deletes all versions |
| `GET` | `/api/auth/:org/users/:userId/avatar?v=` | 200 image or 302; 401/403/404; private cache |
| `GET` | `/api/auth/:org/session` | adds `avatarUrl`, `avatarVersion`; no signed URL |

Errors use the existing envelope. A missing avatar is 404, not a generated placeholder; the client renders
initials when `avatarUrl` is null.

## 7. Security and privacy controls

| Risk | Control |
|---|---|
| IDOR / self-only bypass | Target from session; ignore body userId; admin path (future) needs `auth:manage` |
| Cross-tenant read | `:org` and target user’s org must match; storage key includes org; 404 on mismatch |
| Public exposure | Private bucket; no `promote`; no public CDN; stable route is authenticated |
| Signed-URL leakage | Never put a signed URL in `/session`, metadata or logs; mint per read, short TTL |
| Malicious image | Allowlist; size/pixel caps; re-encode; reject SVG/GIF; `nosniff`; rate limit |
| EXIF / PII | Strip metadata during re-encode; serve processed bytes |
| Enumeration | Random `version`; auth check; consistent 404 |
| CSRF | SameSite session + CSRF token/custom header on the upload route |
| Abuse / storage DoS | Per-user rate limit + quota; staff-only |
| Orphans | Per-user versioned key; delete old on replace; delete all on user delete/deactivate |
| Audit | Record actor, target, key/version, result |

## 8. Alternatives considered

| Option | Why rejected |
|---|---|
| Reuse `POST /api/documents/assets/upload` | Requires `content:draft_write`; creates document rows; appears in Content assets; draft/publish semantics; auth→documents coupling |
| Public bucket + CDN | Puts staff photos on a public, immutable cache; deletion is not immediate; wrong default for a private admin |
| New `user_profiles` table | Duplicates identity; needs migration and sync; ZITADEL metadata is sufficient for a pointer |
| Initials only | Ships now as the fallback, but does not satisfy “profile picture” |
| Gravatar / OIDC-only | Third-party request / no control; keep OIDC optional and off by default |

## 9. OSS precedent

- **Mattermost** — profile image endpoint requires a logged-in session; supports cache-busting on change.
- **Matrix/Synapse** — authenticated media (MSC3916): URL obscurity is explicitly insufficient; random
  `media_id`; deletion/GDPR are motivations.
- **Zulip / Discourse** — avatars are public by design and live in a **separate** avatar bucket/class; this is
  the alternative model, not the one chosen here.
- **GitLab** — Gravatar by default but explicitly disable-able for privacy; supports an opt-out rather than
  implicit third-party calls.

## 10. Rollout

1. L59 merges with initials only.
2. L60: `AvatarStorage` port + R2 adapter + upload/read/delete routes + `/session` field + account UI upload
   control + tests.
3. Optional tenant flag `avatarsEnabled` (default on for staff; off hides upload and returns initials).
4. Live walk: upload → replace → delete; another org cannot read; logged-out request is 401; old version 404.

## 11. Acceptance

- [ ] A staff user uploads a JPEG/PNG/WebP; the account page shows it after reload.
- [ ] The image URL is authenticated; an anonymous request and a different org get 401/404.
- [ ] Replacing the avatar deletes the previous object; delete removes all versions.
- [ ] Oversized, wrong-type and SVG uploads are refused with a typed error.
- [ ] Initials render when no avatar exists; no Gravatar request is made.
- [ ] `pnpm verify`, `pnpm -r build`, `verify-ui` 6/6 and the L60 walk pass.

## 12. Open questions

- Staff-only upload, or any authenticated customer? (Recommendation: staff-only for v1.)
- Should an admin be able to set another user’s avatar? (Recommendation: later, `auth:manage`.)
- CDN purge mechanism if we ever add public storefront avatars? (Out of scope.)
- ZITADEL metadata value limit for the key/version pair — verify before storing (the spike stored a short
  string; a key is also short, so this is expected to pass).
