# Owner live-walk checklist — Errors / observability L161

> Status: handoff checklist. The coordinator did **not** run this browser walk. Run it on the merged
> main revision after the stack is restarted and the admin registry/language packs are reseeded.

## Setup

1. Pull merged `main`, install if the lockfile changed, and restart the dev stack on that revision.
   Confirm API `:3300`, edge `:8787`, client `:5173` are healthy.
2. Publish the new admin panel/route/nav. Either run a fresh reset+seed, or:
   - `bun run seed:admin-registry`
   - `bun run seed:admin-language`
   (Existing browser error rows have no `issueFingerprint` and will not appear until new reports are
   ingested; this new field is stamped server-side and there is deliberately no backfill.)
3. Open `http://yogastore.localhost:5173`, sign in as `admin@zitadel.localhost` / `NonameAdmin1!`.

## Generate walk evidence

Open the storefront home in the same browser session. In DevTools Console run:

```js
setTimeout(() => { throw new Error("L161 walk cart failure"); }, 0);
setTimeout(() => { throw new Error("L161 walk cart failure 999"); }, 300);
setTimeout(() => { throw new Error("L161 walk payment failure"); }, 600);
```

Wait at least 5–10 seconds for the SDK batches and the analytics ingress queue to flush. These
produce two distinct issues: `L161 walk cart failure` (two reports; the numeric suffix is normalized)
and `L161 walk payment failure` (one report). Both should be `unhandled`, on the same route.

## Assertions

- [ ] **Nav/route:** Observability shows **Errors**, and `/admin/settings/errors` loads (not a blank
      shell). Title/description are English/fr-CA from the panel seed, not hardcoded.
- [ ] **Grouped list:** the two new error issues appear, with Reports / Sessions / First seen / Last
      seen; the cart issue has two reports, not two issues.
- [ ] **Filters in URL:** `?range=7d`, `?q=walk`, `?type=unhandled` reflect each filter; search
      matches message/route; Clear filters resets them. Reload and browser Back/Forward restores the
      same filter state.
- [ ] **Bounded pagination:** the list has Previous/Next controls and shows at most 25 issues per
      page. To exercise a second page, trigger >25 distinct issues in DevTools, e.g.:
      ```js
      for (let i = 0; i < 26; i++) {
        console.error(new Error("L161 page probe " + String.fromCharCode(65 + i)));
      }
      ```
      Next must load a disjoint second page; Previous must return to the first; Back/Forward keeps
      state. No endless scroll or silent 50-row truncation.
- [ ] **Issue detail:** clicking a row puts `?issue=<64-char fingerprint>` in the URL and shows the
      issue title, type/route, report count, and latest-report table (time, message with expandable
      stack, session, trace, browser). Back to errors restores the list.
- [ ] **Replay link:** `Open replay` links to `/admin/settings/replay?session=<id>` for a report with
      a session. If a recording exists, it plays; if not, Replay explains why. The link is hidden
      when the signed-in role lacks `session:replay`.
- [ ] **Trace link:** `Open trace` links to `/admin/settings/traces?traceId=<id>` for a report with a
      trace id. After the trace lane is merged, the server span for the same trace is visible; before
      that, the link is still present but trace detail may be unavailable. Hidden without
      `traces:view`.
- [ ] **Permission split:** sign in as `analyst@zitadel.localhost` / `NonameAnalyst1!`: Errors/Nav
      appear, but replay/trace links are absent. Sign in as `trace@zitadel.localhost` /
      `NonameTrace1!`: Errors/nav are not in the manifest (requires `analytics:view`).
      `editor@zitadel.localhost` also cannot read Errors.
- [ ] **Empty/filtered state:** search for `zzzz-no-such-error`; the no-matches state and Clear
      filters action appear; Clear filters returns the list.
- [ ] **Sanitized URL:** trigger an error while the storefront URL contains `?token=walk-secret`.
      Check the Errors network response: the occurrence `url` has no query string/fragment/userinfo;
      the stack/message are still shown. Also try a message containing `token=walk-secret` and an
      email address: the API and UI show `<redacted>` / `<email>`, never the secret value.
- [ ] **Refresh:** in the list, Refresh reloads from page 1 with a fresh upper time bound, so errors
      that arrived after opening the page appear; filters and issue state are retained. In an issue
      detail it reloads that issue with the fresh window.
- [ ] **Locale:** switch the admin display language to fr-CA; the Errors route/nav/panel labels render
      French (with fallback for anything not translated).

## Optional API/database proof

- `GET /api/analytics/errors?from=…&to=…` (admin bearer token, trusted org header) returns a cursor
  page; `limit=0` returns `INVALID_PAGE_LIMIT`; malformed `issue` detail id returns 400; an unknown
  fingerprint returns 404; no token returns 401; editor returns 403.
- ClickHouse `app.analytics_events` new `frontend.error` rows contain server-stamped
  `issueFingerprint` and `errorRoute`; the URL query is absent.
- Already covered by automated tests: fingerprint normalization, grouping SQL, cursor/page behavior,
  tenant auth, UI URL state/pager, registry/nav/language seeding.
