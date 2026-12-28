# Walk — L138 refund reachability (UX-ORDER-01 follow-up)

**Date:** 2026-12-28 (America/New_York).
**Merged code:** L138 merge `b17289c1` (tag `l138-merged`; lane `037b39ad`, rebased onto main
`05d0efc0`).
**Stack:** Bun dev stack on the merged head; Playwright headless Chrome 1280×900, isolated context.
**Fixture:** the temporary paid order `state_machine_instances id
7b3f1e2a-5c4d-4b6a-9e8f-000000000401` (`order:L132WALK-1`, state paid, USD 25.00, one Blue
Sneakers line, `paymentRef pi_l132walk`) from the L131 walk.

## Result

| Check | Result |
|---|---|
| Refund action reachable | **PASS** — the paid order detail now shows `Request refund` alongside `Cancel order` and `Mark fulfilled`; the previous condition (`paid` + `fulfilled`) never matched real data. |
| Refund consequence dialog | **PASS** — the modal shows title `Request a refund for this order?`, order ref, `USD 25.00` amount, USD currency, resulting status `Refund pending`, the computed refund amount `USD 25.00` with `Full order amount (default)`, item row, the provider/outcome explanation (Refunded on success / Paid if declined; cannot be cancelled on this screen), optional refund reason and an explicit `Yes, request refund` confirm. |
| Amount validation | **PASS (live)** — entering `0` and confirming shows `Enter a positive whole number of minor units, or leave the amount blank to refund the full order amount.` in the dialog; no request is sent (no 4xx or unexpected responses observed). |
| Modal behavior | **PASS** — `role="alertdialog"` with labelled title; `Escape` dismisses; focus/keyboard trap/restore/inert and busy-Escape are covered by the lane tests. |
| Cleanup | **PASS** — the temporary order fixture was deleted after the walk; DB check: 0 rows for `order:L132WALK-1`. Form preview test also left `form_submissions` at 0. |

## Evidence

`docs/2026-12-28/walk-evidence/l138-order-refund-dialog.png`.

## Residuals

- A successful provider refund was not submitted; the fixture models a payment reference but not a
  live provider, so the provider-outcome path remains test/API-covered. The dialog's reachability,
  contents, finality/outcome copy and client validation were live-verified.
- L133/L135 are still in review/fix; clean full `bun run verify` on the final merged head remains
  owed (the last full run had three 15 s timeout failures under load; isolated rerun passed).
