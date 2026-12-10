# W-ADMIN-ACCOUNT — live walk (2026-12-10)

**Head:** `b26bc59f` · **Stack:** as W-ADMIN-NAV.

## Admin

`/admin/settings/account` renders:

- initials `ZA`, **ZITADEL Admin**, `admin@zitadel.localhost`
- store `yogastore`, role `admin`, MFA `Off`
- “What you can open”: Overview, Pages, Content, Forms, Workflows, Layouts, Orders, Auth settings, Site domain,
  Integrations, Team members, Content access, Login appearance, Agents, Audiences, Analytics, Feature flags,
  Session replay, Traces, My account, Account security.
- self display-name input + **Save name**, Account-security link, **Send password reset**, **Sign out**.

**PASS** — name/email/role/abilities/MFA/initials all come from the session DTO; no client-stored identity.

## Access manager

`/admin/settings/account` renders initials `CA`, **Carol Access**, `access@zitadel.localhost`, role
`access_manager`, MFA `Off`, and only Overview, Team members, Content access, My account, Account security under
“What you can open”.

**PASS** — the abilities list is the shared route table filtered by the session permissions, not a copied list.

## Not proved here

- A live **display-name save** (the demo identity was not mutated). The save/retry/initial refresh path is covered
  by the L59 component tests; the route is covered by `team-self-profile.test.ts`.
- A live **customer** session (`teamRole: null`). The server normalisation and contract are covered by
  `session-authority.test.ts` + `contracts/team.test.ts`.
- MFA state for an enrolled user; the demo accounts have MFA off.

**Evidence:** browser text above, same tab, 2026-12-10.
