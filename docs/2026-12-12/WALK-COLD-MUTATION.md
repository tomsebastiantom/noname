# Walk — cold admin mutation after L62 (BUG-ADMIN-1)

Merged tree with L62 (`warmManagementToken` + `reconcileRosterMutation`). Stack restarted from `main`; the API
process exposed the new metric `noname_zitadel_management_token_warm_seconds`, proving the new code ran.

## Fix 1 — the exchange moved to boot

Before any request in this process, the boot warm had already completed:

```
noname_zitadel_management_token_warm_seconds_sum{outcome="ok"} 0.622
noname_zitadel_management_token_warm_seconds_count{outcome="ok"} 1
```

So the RFC 7523 exchange cost **622 ms at boot** — previously it happened *inside* the first admin mutation, on top
of the ZITADEL call, against the edge's 10 s budget.

## The first mutation of the process

```
target: trace@zitadel.localhost USER_STATE_ACTIVE
deactivate  http=200 737ms {"data":{"ok":true}}
reactivate  http=200 545ms {"data":{"ok":true}}
```

Both complete in well under the budget, and duplicate-safety is unchanged (warm re-runs measured 395–623 ms earlier).

## Fix 2 — honest outcome (unit-proven, parent-red)

`reconcileRosterMutation` re-reads the roster whatever the outcome for all eight roster mutations: 4xx keeps the
server message verbatim, 5xx/408/network throws `UnconfirmedTeamMutationError` → **"Couldn't confirm — list
refreshed."** or **"Couldn't confirm — reload the page."** when the re-read also fails. Parent-red: `team.test.ts`
**11/12 red** on the parent (no re-read), drawer **3/22 red** on the missing copy; success and the 409-verbatim case
stayed green.

## Verdict

**BUG-ADMIN-1 fixed** for its root cause: the cold exchange is off the request path (measured at boot), and any
future timeout on a mutation is reported as an unknown outcome with a reconciled roster instead of a false failure.
