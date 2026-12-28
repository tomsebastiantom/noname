# Walk — admin UX wave 2 (L133 feature flags, L135 trust)

**Date:** 2026-12-28 (America/New_York).
**Merged code:** L133 `8b7e59a5` (tag `l133-merged`), L135 `d32a041e` (tag `l135-merged`), plus the test-only
L143 `ab08b7c4`; walks ran on the fresh-reset stack at `d32a041e` (generation 2). Final no-grant access
check ran on the restarted stack at `8975e2af` (same seeded access data).
**Reset (owner request):** `bun run env reset --yes` at `d32a041e` — dropped `public`+`drizzle`, migrated,
reused platform accounts, seeded demo full, admin registry (31 panels / 42 routes), admin language (2 packs).
The first attempt failed to start the edge with Wrangler's AppData `EPERM`; the rerun with
`XDG_CONFIG_HOME` pointed at the run scratch succeeded. Logs:
`.dsh/scratch/2026-12-26-admin-ux-rollout/env-reset-2.log`.
**Gates on the merged head:** `bun run build` exit 0 (CLI, browser-sdk, server, client).
`bun run verify` evidence: after rebuilding the stale browser-sdk dist and installing missing
`@types/bun` in the clean gate worktree, tests **9,387 pass / 159 skip / 0 fail** (9,546 tests, 1,258 files)
and every typecheck package exited 0. The first verify attempt failed 22 tests because the reused gate
worktree had a stale `packages/browser-sdk/dist` (not a product failure); the second exposed one real gate
issue — the silent-catch ratchet did not recognise L135's `countSwallowed` metric helper — fixed by L143
(`ab08b7c4`, test-only). Logs: `.dsh/scratch/2026-12-26-admin-ux-rollout/verify-clean-head-5.log`,
`build-clean-head.log`.
**Browser:** Playwright headless Chrome in an isolated context. The shared DSH sidebar tab had been driven
concurrently by another session earlier in the run; the walk stayed out of that contention. Environment
lease was held by the coordinator for the stack/reset/gates.

## L133 — feature flags (UX-FLAG-01, UX-FLAG-03)

The seeded demo has one active boolean flag `show_summer_sale` (default true, one `always` rule). Three
temporary fixtures were created through `POST /api/flags` for the non-default cases and deleted after the
walk (`walk_simple_boolean` default-only boolean; `walk_multivariate` JSON values with an audience rule;
`walk_percentage` percentage rollout); `show_summer_sale` was returned to default true and its original
always-true targeting after the walk.

| Check | Result |
|---|---|
| List states | **PASS** — `show_summer_sale` and `walk_simple_boolean` (active boolean) show `Set default off/on`; `walk_multivariate`/`walk_percentage` show `Targeted` plus `No quick toggle — use Edit to change targeting, variants, or non-boolean values.`; no quick toggle on those rows. |
| Quick toggle preserves targeting | **PASS** — toggling `show_summer_sale` off wrote default false while the `always` rule stayed identical (value true); toggling back restored default true. |
| Default-only quick toggle | **PASS** — `walk_simple_boolean` (active boolean, `targeting: []`) toggled off with default false and `targeting` still `[]`; no synthesized `always` rule was added. |
| Detail editor | **PASS** — `Edit` renders the inline detail (type, status, current value, description, default value, targeting rules with `Rule 1` fieldset legend, condition types, priority, value, Add/Remove rule, Variants and rollout scope IDs, Save changes, Archive flag). |
| Non-boolean JSON save + full targeting | **PASS** — changed the multivariate flag's description and JSON default `"blue"` → `"teal"` through Save changes; detail showed `Flag saved.`, API returned 2xx, DB kept default `"teal"` and the original audience rule (`staff` → `"green"`). |
| Evaluate tester | **PASS** — `Evaluate` on `show_summer_sale` showed `On`, `Matched rule: Rule 1`, localized reason `Targeting rule 1`; on `walk_multivariate` it showed default `"teal"`, matched `None`, reason `Default value (no rule matched)`. The signed-in-account/evaluate-endpoint limitation is stated in the UI. New history rows appeared immediately with `Rule 1` / `None`. |
| History pager | **PASS** — history is newest-first, includes subject kinds (Account/Global), matched rule, reason, and Previous/Next controls; multiple rows were present. |
| Archive dialog | **PASS** — `Archive flag` opens an `alertdialog` (`Archive “walk_percentage”? It keeps its evaluation history and stops evaluating for everyone.`, `Cancel`, `Archive flag`); Escape closed it and returned focus to the trigger. Confirming archived the flag. |
| Archived read-only | **PASS** — archived detail showed `This flag is archived. It is read-only and no longer evaluates.`, one disabled fieldset, and no Save changes/Archive flag buttons. |
| fr-CA copy | **Not live-walked** — labels/schema/fr-CA parity and the flags language-pack test cover it. |
| Non-boolean/variant scope picker | **Not in this lane** — variant scope is UUID text, recorded as a named follow-up; percentage rules are handled in targeting. |

**Observed polish issue:** the localized reason and the raw audit code render adjacent with no separator
(`Reason: Targeting rule 1targeting_rule_0`, `Default value (no rule matched)default_value`). Not a
truthfulness failure (both pieces are visible), but a small display follow-up.

**Residuals:** archived `inactive` states are not reachable from this UI (archive only; lifecycle row
UX-FLAG-05 remains elsewhere); evaluation history filters are not exposed in the panel; legacy unsupported
rules are blocked client-side and covered by tests (no live fixture).

## L135 — trust (UX-REPLAY-02, UX-INT-03, UX-ACCESS-02 verify-only)

| Check | Result |
|---|---|
| Replay privacy card | **PASS (local-dev)** — `/admin/settings/replay` Sessions shows `Recording on · 100%…` on the local-dev host; exact masked input types (incl. hidden/file), unmasked/checkbox note, masking of text + `noname-mask`/`noname-block`, `noname-ignore` input-event-only truth, URL + query capture, DNT/GPC/bot exclusions, no per-tenant recording toggle, and `View retention policy` to the Retention tab. |
| Replay non-local host | **Not live-walked** — F8 remains: the SDK intentionally samples 1 on local dev hosts and 0 elsewhere; the resolver/card and tests cover the 0%/off branch. F8 itself is still a product bug, not fixed here. |
| Test email form | **PASS** — saved Resend with a dummy API key (`re_walk_invalid_key_123`), from `walk@example.test`; the provider label switched to `Org key stored in Vault`, test recipient accepted, `Send test email` ran. |
| Test email failure path | **PASS** — provider 401 returned `Test email failed: Resend send failed (401) …`; the dummy key was absent from the DOM and every recorded response body; `Not verified yet` remained after a reload; the delivery log stayed empty. |
| Test email success / verified state / stale-after-rotation / unconfirmed | **Not live-walked** — no real provider credentials are available in this environment. The successful-send, persisted `commsVerification`, fingerprint/stale display, unconfirmed/transport states and save/test mutual exclusion are covered by the lane tests. |
| Access summary — Teams | **PASS** — `publisher@zitadel.localhost` is a Marketing-team Publish member; the Manage drawer lists `Marketing team`. |
| Access summary — Folders | **PASS** — Marketing (team has Edit+Publish) is listed; a temporary `l135-edit-only-folder` bound to the same team with Edit only was **absent** for the publisher-only member. |
| Access summary — direct Documents | **PASS with documented key fallback** — a direct share on `Blue Sneakers` for the publisher appears under `Documents`. The label is the document's stable key (`16cf1d3d-…`), not `Blue Sneakers`, because the product's `title` is a localized map and the L101/L108 scope reader intentionally resolves only plain-string titles (never guesses a locale), falling back to the key. The title-resolution path for plain-string titles remains test-covered; seeded shareable types in this demo do not carry one. |
| Access summary — hint/empty | **PASS** — the section is `Teams, folders & documents`; the exact hint is `Teams are managed in Access → Teams, folder access in Access → Folder access, and direct document access on the document.`; a user with no grants (`analyst@zitadel.localhost`) shows `No team, folder or direct document grant.` (after the summary finished loading). The transient `Access summary unavailable.` seen on the first read recovered on reload; no 4xx was recorded. |
| Share panel | **PASS** — `Share` grants the direct access; after reload the entry lists `Demo Publisher (publisher@zitadel.localhost)` with `Remove`. The earlier screenshot's `Sharing…` was captured before the mutation settled. |
| Access no-overclaim second user/pagination | **Not fully walked** — direct-only user and multi-page union ordering remain test-covered; the primary team/folder/document path and the no-grant empty state were walked. |

**Walk setup left in the dev DB:** `l135-edit-only-folder` (edit-only for Marketing team), a dummy Resend
config with an invalid API key in Vault, and the Marketing team/membership. The Blue Sneakers direct share
was removed while attempting a plain-title test and was not re-added; its summary evidence screenshot was
captured while the grant existed. A future reset clears these fixtures. The window between reset and
verification also saw the infra transiently slow/restart the stack; no product failure was observed and the
walk completed once `/ready` returned.

## Evidence files (`docs/2026-12-28/walk-evidence/`)

L133: `l133-flags-list.png`, `l133-flags-quick-toggle.png`, `l133-flags-default-only-toggle.png`,
`l133-flag-detail.png`, `l133-flag-evaluate.png`, `l133-flag-multivariate-detail.png`,
`l133-flag-multivariate-saved.png`, `l133-flag-archive-dialog.png`, `l133-flag-archived-readonly.png`.

L135: `l135-replay-sessions.png`, `l135-integrations-email.png`, `l135-integrations-test-email.png`,
`l135-access-people.png`, `l135-access-teams.png`, `l135-access-edit-only-folder.png`,
`l135-access-edit-only-bound.png`, `l135-access-content-share-open.png`, `l135-access-direct-share.png`,
`l135-access-direct-share-after-reload.png`, `l135-access-publisher-summary.png`,
`l135-access-no-grant-summary.png`.

## Follow-ups / residuals

- Small L133 follow-up: separated localized reason label vs raw audit code.
- L135: real-provider success/unconfirmed verification remains an environment-owed live check; F8 remains
  unfixed; `queued` is unreachable on the current synchronous adapter.
- Access summary: document key fallback for localized titles is recorded as intended (L101/L108); if the
  product wants a human title for localized documents, that is a separate access-summary decision.
- These walks pre-date the new shared live-walk queue (`env walk`) introduced by `acffd14f`; future walks
  should use the queue/session evidence path.
