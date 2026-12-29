# Walk — Slice D trust and lifecycle (internal sidebar browser)

**Date:** 2026-12-29
**Browser:** DSH built-in sidebar (`internal_browser_*`)
**Stack:** generation 33 at `94449255`; later fix commits were loaded by the running watchers (bun --watch / rspack HMR). Final post-check recorded below.
**Fresh reset:** yes, `bun run env reset --yes` completed on generation 30; the walk ran on the reseeded demo tenant `yogastore`.

## Flag: `show_summer_sale` (`86727cf0-3216-4b15-af9a-4e0866ac04f1`)

URL: `http://yogastore.localhost:5173/admin/settings/flags`

- Opened Edit: detail shows **Edit history**, **Evaluate as a subject**, **Owner**, **Usage**, **Stale**.
- Initial history: Revision 1 `created` by `admin@zitadel.localhost` with key/type/description/defaultValue/targeting/status/owner fields.
- Saved description change: "Flag saved."; history refreshed in place to **Revision 3 `updated`**, only `description` diff. (Revision 2 was the pre-fix walk edit that still contains the old spurious `targeting` diff.)
- Filter `Action = updated`: showed Revision 3 and 2 only (created omitted).
- Filter `Changed field = targeting`: showed Revision 2 and 1; `status`: Revision 1 only. Clear filters restored all entries.
- Preview as subject `account / user-walk-1`: **Evaluated revision 3**, value **On**, matched rule **Rule 1**, reason **targeting_rule_0**, "This subject would be served this value." The strategies response count was **16 before and 16 after** the preview; no revision or evaluation row was added.
- Cleared owner: **No owner assigned**, **Stale / Owner missing**, **Revision 4 `owner_changed`** (owner → cleared).
- Assigned to me: owner `user: 404321864576401444`, **Not stale**, **Revision 5 `owner_changed`** (— → owner).
- Archive: confirmation dialog; after confirming, status **Archived**, archived notice, **Unarchive** shown.
- Unarchive: status **Inactive**, not serving; **Revision 6 `archived`**, **Revision 7 `unarchived`** (`status archived → inactive`).
- Activate: status **Active**; **Revision 8 `updated`** (`status inactive → active`).

## Content: `Blue Sneakers` (`851d3da5-d479-43c6-8731-b7ccffb44d51`)

URL: `http://yogastore.localhost:5173/admin/content?entry=product%3A851d3da5-d479-43c6-8731-b7ccffb44d51`

- First open: Edit history panel rendered but showed **HTTP 500** and no Owner. Root cause: `max(document_ops.created_at)` is text; `getDocumentLifecycle` called `.getTime()` on it. Fixed and covered by a real-Postgres integration test.
- After fix: **Owner: No owner assigned**, **Usage: 1 recorded uses in the last 90 days**, **Stale / Owner missing**; history shows `create` (Revision 1, fields currency/description/price/productId/title) and `publish` (source revision 1).
- Edited `title` to `Blue Sneakers (history walk)` → **Save draft**; "Entry saved as draft."; history refreshed with **Revision 2 `update`**, `title` diff only.
- The client's second scope PUT produced an empty **Revision 3 `update`** before the no-op fix; after the fix, a later title save produced exactly one new op **v7 / revision 5 `update`** with `title` only.
- **Assign to me**: owner set to `user: 404321864576401444`, **Not stale**, history refreshed with **Revision 4 `owner changed`**.
- **Publish** (en-US): op **v6 `publish` with `sourceRevision 4`**; history shows **Revision 4 `publish`** at the top; locale state is **Published** (no Draft changes).
- Content history now reads newest-first (`order=desc`); the replay endpoint remains ascending by default. Cursor pagination for history is separate from replay cursors.
- Owner transfer refreshes the entry revision, so a following publish uses the current revision and does not conflict.

## Issues found on the live walk and fixed

| Commit | Fix |
|---|---|
| `0c8b40e8` | History refresh after a flag save (unchanged filters had been a no-op setter); order-insensitive jsonb diff so targeting key order is not a false change |
| `94449255` | Changed-field filter added to the shared history panel and both readers |
| `c623aadb` | Explicit Activate action after unarchive-to-inactive |
| `2104b33e` | Normalised the SQL publish timestamp in the document lifecycle read (removed the HTTP 500) |
| `bd27448c` | Content publish rows show the source draft revision; history refreshes after content owner transfer |
| `fa9048ef` | Data-identical content saves do not append an empty revision |
| `05a64041` | Document history is newest-first with a separate cursor; content editor refreshes entry revision after owner transfer |

## Not verified / remaining gaps

- **LayoutEntryAdmin** is not wired to the shared history/lifecycle panel, and layout history/unarchive UI was not live-walked.
- **Content archive** has no HTTP route or UI control; only unarchive-to-draft exists and could not be exercised on a live archived content row without an archive path.
- Content publish history shows the source revision but not the locale/shared scope in the panel (the API payload carries `locales`/`sharedPublished`).
- Screenshot capture failed because the DSH window was covered; evidence is the rendered page text via `internal_browser_text` / `internal_browser_eval` and the URLs above.
- Actor labels show the raw user id (`404321864576401444`) for live edits versus a seeded email on creation; functional, but not a friendly display name.

## Final gates (2026-12-29)

- Application `bun run verify` on `00ee7b5b`: **9,446 pass / 160 skip / 0 fail** across 1,273 files; contracts, lint (3,144 files), format (3,214 files) and all typechecks green. Log `.dsh/scratch/2026-12-29-slice-d/verify-final2.log`.
- `bun run build` on working tree `4717a68c`: all packages exit 0. Log `.dsh/scratch/2026-12-29-slice-d/build-final.log`.
- Host/infra CLI tests are intentionally outside the application verify gate (`bun run test:scripts`); the earlier `scripts/dev-cli.test.mjs` lease timeout was a parallel-load harness issue and passes alone.
- Stack was restarted cleanly at generation 35 on `c86d5e62` after the walk. API/edge/client and `/api/tenants/resolve/yogastore` were 200, but reopening the built-in Browser tab then returned "no page appeared within 10 s"; the post-restart smoke was therefore not completed and is not claimed.
