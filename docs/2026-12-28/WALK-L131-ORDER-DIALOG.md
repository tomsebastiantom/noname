# Walk — L131 order consequence dialog (UX-ORDER-01)

**Date:** 2026-12-28 (America/New_York).
**Merged code:** main `92385470` (L131 merge `9cf77d16`, tag `l131-merged`).
**Stack:** Bun dev stack on the merged head; default Node 26.15.1; remote infra healthy after a
temporary outage.
**Browser:** Playwright headless Chrome (1280×900, isolated context) — the shared DSH sidebar tab
was concurrently driven by another session.
**Data:** the fresh demo had no orders, so a single paid order was inserted directly into
`state_machine_instances` (`id 7b3f1e2a-5c4d-4b6a-9e8f-000000000401`, state `paid`, orderRef
`order:L132WALK-1`, USD 25.00, one Blue Sneakers line, paymentRef `pi_l132walk`, valid
checkoutSnapshot). The fixture is removed after the refund re-walk.

## Results

| Check | Result |
|---|---|
| Orders list/detail | **PASS** — `/admin/orders` lists `order:L132WALK-1` with `USD 25.00`, `Paid`, `Paid`; opening it shows the order ref, statuses, payment ref, amount USD 25.00 and the Blue Sneakers line item. |
| Cancel dialog | **PASS** — `Cancel order` opens a modal with title `Cancel this order?`, order reference, Amount USD 25.00, Currency USD, Resulting status `Cancelled`, the purchased item row, the finality/no-refund consequence sentence and the required `Reason for cancellation` field. Initial focus is on the safe `Close` button. `Escape` closes it and restores focus to the `Cancel order` trigger. Submitting with no reason shows `Enter a cancellation reason of at least 3 characters.` inside the dialog and makes no API call. |
| Fulfill dialog | **PASS** — `Mark fulfilled` opens a modal with the order ref/amount/currency/item, Resulting status `Fulfilled`, finality sentence, and fulfillment reference/carrier/tracking fields. |
| Refund dialog | **RESOLVED by L138** — at the time of this L131 walk no `Refund` button rendered for a real paid order: `canRefund` required `status === "paid" && fulfillmentStatus === "fulfilled"`, but the server sets fulfillmentStatus only from `status === "fulfilled"`; the API state machine allows `REFUND_ORDER` only from `paid`. L138 gates the action on `paid` and a live re-walk confirmed the dialog, amount/currency/item, outcome copy and zero-invalid guard; see [WALK-L138-REFUND.md](WALK-L138-REFUND.md). |
| Dialog accessible name | **PASS** — the `role="alertdialog"` uses `aria-labelledby` pointing at the title (the Playwright snapshot only printed `aria-label`, which is null by design); title text is the accessible name. |

## Evidence files

`docs/2026-12-28/walk-evidence/l131-order-detail.png`,
`l131-order-cancel-dialog.png`, `l131-order-fulfill-dialog.png`.

## Residuals

- Refund dialog was resolved by L138 and re-walked; see `WALK-L138-REFUND.md`. The refund amount
  zero/invalid guard, cross-order draft reset and modal focus/trap behaviors were both test-covered
  and live-exercised (zero guard).
- The temporary order fixture was removed and re-checked after the L138 refund walk (0 rows).
- Full `bun run verify` on L132-merged head had three 15 s scanner-test timeouts under load; the
  three files passed in isolation; clean full rerun is still owed on the final merged head.
