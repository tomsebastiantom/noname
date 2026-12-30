# L167 — owner-run scenarios after merge (serving switch)

**Merged main SHA:** `bea271e9` (lane code `65ba2880`, all reviews CLEAN)
**Stack:** generation 56, SHA `bea271e9`, API/edge/client healthy after `bun run env reset --yes`
**DB:** reset + reseeded (schema migration `0038_short_molly_hayes.sql`, demo flag recreated)
**Owner instruction:** live browser walk skipped by the coordinator; the owner runs these scenarios after merge.

Route: `/admin/settings/flags` in the `yogastore` tenant as `admin@zitadel.localhost`.

## Scenarios

### 1. Simple flag row (show_summer_sale)
- Open Feature flags. The row shows type `Boolean` and value `On` (the flag's default is true) with a
  serving switch ON, plus `Edit`. There is no `Set default on/off` button and no quick-toggle hint.
- Expected: one switch on the row; the badge shows the value served while On, not a duplicate status word.

### 2. Turn Off the simple flag
- Click the row switch OFF. Expected: the row's value badge becomes `Off` and the switch becomes
  unchecked; the list still shows the flag (status `Off`, not archived). Open `Edit`: `Default value`
  is still On, targeting/scope unchanged, status badge `Off`, `Current value` is `Off`, buttons are
  `Turn on` and `Archive`.
- Preview the flag for any subject (e.g. global): evaluated value `Off`, reason `Flag is off` (raw
  `flag_off`), and the preview says it would serve. The storefront home banner driven by
  `show_summer_sale` disappears after the flag update reaches the browser (re-evaluate/refresh).
- Toggle the switch ON again: row returns to value `On`; storefront banner returns; `Edit` shows the
  original default/targeting unchanged.

### 3. Targeted flag still has the switch
- In `Edit` for `show_summer_sale`, add a targeting rule (e.g. audience `recent_buyer`, value `On`)
  and save. Expected: row still has the switch ON and shows `Targeted` instead of a single value.
- Switch it OFF: row shows `Off` (the off value) and switch unchecked; Preview as a `recent_buyer`
  subject returns value `Off`, reason `Flag is off` — targeting is ignored while Off. Preview with the
  switch ON again returns `On` for `recent_buyer` and the default for others.
- Optional: use `Always` rule with value `On`, then turn OFF; the stored rule is still visible in
  `Edit` after turning it back ON.

### 4. Off value by type
- Boolean/percentage: in `Edit`, the `Off value` select is disabled and shows `Off`; changing
  `Default value` does not change it; saving sends no offValue for these types.
- Optional API check (admin token): `PUT /api/flags/<id>` with `{ "offValue": true }` on a boolean
  flag returns 400 `VALIDATION_ERROR` ("Boolean and percentage flags must serve false when off").
- Multivariate: create a flag through the API (no create UI), e.g. body
  `{"key":"pricing_plan_demo","type":"multivariate","defaultValue":"pro","targeting":[]}`. Open it in
  `Edit`: `Default value` is `"pro"`, `Off value` is editable JSON and defaults to `"pro"`. Change
  `Off value` to `"none"`, save; turn the switch OFF. Preview/evaluate returns `"none"` with reason
  `flag_off`. Enter invalid JSON in `Off value` and Save: blocked with the invalid-JSON message.

### 5. Archive is the only retired state
- With a flag ON, `Edit` shows `Turn off` and no `Archive` button. (API `DELETE /api/flags/<id>` on an
  ON flag answers 409 `CONFLICT`, "Turn the flag off before archiving it".)
- `Turn off` the flag, then `Archive` appears; confirm the dialog. Row shows `Archived` + `Not
  serving` badges, no switch; evaluation returns no entry for the archived key (callers use code
  fallback); Preview reports it would not serve.
- `Unarchive` in `Edit` returns the flag to `Off` (switch unchecked), not `On`; `Turn on` is a separate
  click.

### 6. Status filters and copy
- Status filter options read `All`, `On`, `Off`, `Archived`. Choosing `Off` lists the inactive flag;
  choosing `On` lists active flags; `Archived` lists retired flags.
- Optional fr-CA: the panel shows `Activé` / `Désactivé` / `Archivé` and the switch is named
  `Servi: <key>` (screen-reader label includes the flag key).

### 7. Public metadata pagination (optional, API)
- With at least two serving flags, call `GET /api/flags/public?limit=1`, then the returned
  `nextCursor` with `GET /api/flags/public?limit=1&cursor=<nextCursor>`; both pages answer 200 and the
  second page continues after the first (no 400 `INVALID_CURSOR`). Off flags are included in the
  public metadata, archived flags are not.

## Evidence to send back
For each scenario: what was clicked, the row/preview text observed, and the network status/body for
any API check. If something fails, capture the URL, stack generation (`bun run env status --json`) and
whether the DB had been reset after `bea271e9`.
