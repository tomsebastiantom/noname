# WALK — cleanup baseline + AR-AA-NOTIFY (email + in-app reviewer notifications)

**Date:** 2026-12-22 (stack started from merged main `71dca580`; API `:3300`, edge `:8787`, client `:5173`)
**Code:** L81 merged `47343e03` (tag `l81-merged`); L82 merged `0e599459` (tag `l82-merged`), post-merge fix `71dca580`; docs `71dca580` head at walk time.

## L81 cleanup — verified

- `pnpm verify` on merged main after the post-merge bootstrap/test-cleanup fixes: **0** —
  check:contracts 0 wire-named interfaces (baseline 18); biome 0 errors / 7 pre-existing warnings;
  typecheck 0; check:deploy + test:deploy 0; **1036 files passed | 28 skipped; 7137 tests passed |
  127 skipped** (log `.dsh/scratch/cleanup-notify-verify2.log`). This was the final full gate for
  the combined L81+L82 tree.
- The pre-existing failures fixed: 259 biome errors (format/import drift + real hook/key/a11y fixes)
  and the wire-interface ratchet 50 → 0 (3 HTTP DTOs moved to `@noname/contracts` as zod schemas;
  47 internal interfaces renamed to non-wire vocabulary). `scripts/check-contracts.mts` baseline
  was not raised.
- Legacy `agent_approvals` table + `agent_approval_decision` enum dropped by migration **0021**
  after 0020 copied the rows. Embedded Postgres 17: fresh `0000→0021` and upgraded
  `0019→0020→0021` **10/10**; coordinator applied `pnpm --filter @noname/server db:migrate` to
  the shared DB (exit 0; `to_regclass('public.agent_approvals') = null`; 8 migrated items kept).
- Remaining residuals: wire guard counts `interface` only (43 wire-named `type` aliases remain);
  replay/flag contract schemas are not enforced at their runtime boundaries (pre-existing
  behavior); the L81 lint commit's admin UI hook behavior was not separately browser-walked; see
  the L81 ledger for the full list.

## L82 AR-AA-NOTIFY — live walk

**Seeding:** `pnpm seed:demo --force` (exit 0) published the `notification_email` template
`agent-review-requested` (category **operational**, `channels.in_app` title/body/deepLink
`/admin/settings/agents/review`, DB rows verified: status `published`, kind `notification_email`,
`has_channels=true`). `pnpm seed:admin-registry` does not seed templates. The existing
`admin_account` panel was republished through the platform-admin service (revision 4, published 4)
so its new “Notification preferences” card/labels appear.

**Per-user preference UI:**

- Admin `/account/communication-preferences`: **Agent review notifications** toggle present,
  default **on**; labels/helper state "Email and in-app messages when someone asks you to review an
  agent's drafts."; saving `false` produced
  `GET /api/notifications/preferences → triggers: {"agent-review-requested":{"enabled":false}}`
  and preserved `timezone: "America/New_York"`.
- Admin `/admin/settings/account`: the **Notification preferences** card link opens
  `/account/communication-preferences` (observed as both editor and admin).
- No admin per-user override UI or endpoint was added; prefs are edited only by the signed-in user.

**Request-review delivery (two staff accounts, org `404294781938761764`):**

1. Editor-owned `site_builder` run `712d6307-2bcb-401a-b9a2-3506535a299c` requested review
   (`dac664b5-c8aa-4704-9966-b7c285bc4527`, note "Live notification walk…"). Eligible recipients were
   the two active agent admins; the requester (editor) received **no** item.
   - `comms_inbox_items`: 2 rows, trigger `agent-review-requested`, title **Drafts ready for
     review**, body naming Demo Editor / the run / layout / note, metadata deepLink
     `/admin/settings/agents/review` (admin `404321864576401444` and second admin
     `404294781939417124`).
   - `comms_deliveries`: 2 email rows, channel `email`, status `queued` at request time
     (destinations `admin@zitadel.localhost` and `admin@zitadel.192.168.2.16`).
   - Admin inbox `/account/notifications` showed the unread row under Trigger
     `agent-review-requested`.
2. Admin `404321864576401444` turned **Agent review notifications** off (trigger persisted false).
   Editor started run `6a21a0ea-8e2b-4cbc-b276-166f66108e0f` and requested review
   (`c5a72eab-9130-4d61-b80e-dd9cdd9e77c4`). After the request: admin1 still had **1** inbox item
   (no new one); the second admin (still enabled) had **2**. Per-user disable works; no notification
   to the requester.
3. Re-request on the same open run (`POST /request-review` again, note updated) returned 200 with
   the same request id and draft ids; inbox counts stayed **1/2** and delivery count stayed **3**
   — no second notification (the route calls the hook only when no open request existed).
4. Admin1 toggled the trigger back **on** via the preferences API; prefs returned
   `{"agent-review-requested":{"enabled":true}}`.

**Email channel environment limit:** the email rows were created and queued for both channels, but
the dev deployment has no Resend credentials: the worker recorded
`No comms credentials configured for org (resend)` and status `failed`. The email path is exercised
by the notification/service tests; live delivery beyond the queue is environment-blocked, not a code
failure. In-app delivery is live-verified. The hook calls both channels; `email` is skipped for a
reviewer with no address, `in_app` still goes to the userId.

**Verdict:** AR-AA-NOTIFY is built and live-verified for selection, per-user preference, in-app
notification, requester exclusion, second-admin delivery, re-request dedupe and admin-account link.
Email destination creation is verified live; actual email transport needs Resend/Mailgun credentials
in the deployment (owner/environment action). Remaining product follow-ups: in-app storage-level
idempotency (the route now guards sequential re-requests; a concurrent first-open race can still
duplicate in-app), source of email-less roster users (ZITADEL listing currently requires an address
so the in-app-only branch is not reachable from the production roster), and RFC copy “Review
requested” vs the seeded “Drafts ready for review”.
