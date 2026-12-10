# W-ADMIN-NAV — live walk (2026-12-10)

**Head:** `b26bc59f` (`l59-merged`) · **Stack:** API `:3100`, edge `:8787`, client `:5173`, Postgres via
`:30433` (alternate forward; the usual `:30432` relay was flaky), ZITADEL `:8080`.
**Preconditions:** `node scripts/verify-ui.mjs` → **6/6**, exit 0 (`ALL PASS`).

## Admin (`admin@zitadel.localhost`)

`/admin` sidebar: Overview, Pages, Content, Forms, Workflows, Layouts, Orders · Settings: Auth settings, Site
domain, Integrations, Team members, Content access, Login appearance, Agents, Audiences · Observability: Analytics,
Feature flags, Session replay, Traces · Account: **My account**, Account security. **PASS** — Content access and
Forms present; My account is a real nav entry.

## Editor (`editor@zitadel.localhost`)

`/admin` sidebar: Overview, Pages, Content, Forms, Layouts · Settings: Agents · Account: My account, Account
security. **PASS** — no Orders / Auth settings / Team members / Content access / Analytics / Flags / Replay /
Traces.

Deep link `GET /admin/settings/scope` as editor renders:

> You do not have access to this panel
> Your account is signed in, but it does not hold the permission this panel requires.
> Ask an administrator for access, or go back to your dashboard.

inside the admin shell. **PASS** — the honest NoAccessPanel, not a blank page and not a role message from a second
auth read.

## Access manager (`access@zitadel.localhost`)

`/admin` sidebar: Overview · Settings: Team members, Content access · Account: My account, Account security.
**PASS** — Content access present, Forms absent, no Orders/Auth/Integrations/Agents/Audiences/observability.

## Not proved here

- **Customer-only nav.** No seeded customer account; the customer case is covered by the derived nav tests, not a
  live login.
- **Soft-nav role change without reload.** The fingerprint/revalidation path has decision-layer tests only; the
  walk did not demote a live tab.
- **Read-filter disabling.** `AdminWriteScope` disables read filters when a session is unavailable/denied; accepted
  L58 P2, not exercised here.

**Evidence:** browser text above, same tab, 2026-12-10; `verify-ui` log
`.dsh/scratch/2026-12-09-admin-access/verify-ui-final.log`.
