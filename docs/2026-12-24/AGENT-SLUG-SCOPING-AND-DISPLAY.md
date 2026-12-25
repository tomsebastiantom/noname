# Agent slug scoping and display

**Date:** 2026-12-24
**Status:** implemented

## Problem

The admin agent registry exposed the full internal authorization id as a user-facing name:
`404294781938761764:live-site-builder` (org `yogastore`). The adjacent registration form used placeholder
`copy-assistant` and posted that **bare** value, which the server rejected with 400 because
`orgScopedAgentSlug` required the caller to supply `<orgId>:<name>`.

## Root cause

1. **The write boundary put an internal identity invariant on the caller.** The `Agent` Keto namespace is global, so
   its object id must be organization-scoped (`ORG_SCOPED_NAMESPACES` includes `Agent`). The server already knows
   the authoritative organization from the authenticated request, but the register contract made every client
   construct the prefix itself. The admin client cannot see that org id (the session DTO does not carry it), and a
   person should not have to type a ZITADEL org id.
2. **The read/display boundary rendered the authorization key as the name.** Components rendered `agent.slug`
   directly, including the org prefix. There was no shared distinction between the canonical object id and the
   tenant-local name; when a registration omitted its label, the server also defaulted the label to the full scoped
   slug.

## Options

| Option | Cost / blast radius | Verdict |
|---|---|---|
| Add `orgId` to the session DTO and let each client build `<orgId>:<name>` | Contract change; every current and future client repeats an authorization invariant; a rename or second org source can drift | Rejected — puts the invariant on the wrong side of the boundary |
| Return a second `localSlug` field on every registry row | More wire surface, fixtures and callers to keep in sync, but the canonical id already has a documented shape | Rejected — the format is parsed once in `@noname/contracts` instead |
| Accept a tenant-local name on register and let the server derive the object id | One normalization point in the aggregate; keeps the existing same-org scoped input for API/script callers; transparent to the UI | **Chosen** |

Precedent: GitHub's UI names a repository by its local name while the API identity is `owner/repo`; Kubernetes
object references are `namespace/name` while in-context views show the name. The prefix is for cross-tenant
identity, not for the person already inside the tenant.

## Decision

- `orgScopedAgentSlug(orgId, raw)` now accepts a tenant-local name and prefixes the authenticated org. It still
  accepts an already same-org scoped value so existing API clients and scripts keep working, but refuses another
  org's prefix, empty names, and extra colons. The check remains before `storage.create` (DEF-WE-1).
- The default agent label is the tenant-local name, not the canonical slug.
- `@noname/contracts` owns the display derivation (`agentLocalSlug`, `agentDisplayName`, `agentOptionLabel`):
  the registry table shows the label and local slug, pickers/authority lines show `Label (local-slug)`, and the
  delete prompt uses the human label. No tenant UI shows the org prefix.

## Evidence

Commands and results are in `docs/progress/agent-slug-display.md` and the commit message. The parent fails the
covered behaviours: the server refuses a bare `probe`, and the registry table/launcher/composer render
`404294781938761764:live-site-builder` / `org-1:site-builder` instead of the local name.

Scoped tests are green. A full-suite run hit two unrelated 15 s load timeouts in untouched suites; both files
pass alone (6/6), and the changed areas were rerun after the final edit.

**Live verification (2026-12-25):** registered `live-verify-agent` from the admin agents card with a bare slug,
observed the table/picker show `live-verify-agent` / `Live Verify Agent` with no org prefix while the API stored
`404294781938761764:live-verify-agent`, then deleted it and saw the human-label confirm prompt. Transcript:
`docs/2026-12-25/evidence/agent-slug-live-walk.txt`.
