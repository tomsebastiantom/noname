# Combined live verification — agent actor identity fixes

**Date:** 2026-12-25
**Covers:** Create with AI authority line, reviewer queue, run workspace, run-history reviewer column,
kill-switch table, approval/draft/task audit payloads, review-request notification.
**Not covered:** task/run/draft/target ids (those are stable object ids, not actor display names).

## Preconditions

1. **Admin panels re-seeded with the new label prop.** Already run:
   `pnpm seed:admin-registry` → panels created 31 / published 31, routes created 42 / published 42.
   A fresh DB must run the same command before the walk. It talks to Postgres directly and does not
   start the dev stack.
2. **Stack owned by the owner:** start `pnpm dev:stack` (API `3300`, edge `8787`, client `5173`) and
   wait for `stack ready`. Do **not** run a second `dev:stack`.
3. Sign in as `admin@zitadel.localhost` for tenant `yogastore` at
   `http://yogastore.localhost:5173`, using the current main build (API/client restarted after the
   actor commits).
4. The test admin user is:
   - user id `404321864576401444`
   - display name `ZITADEL Admin`
   - email `admin@zitadel.localhost`
   - org id `404294781938761764` (the org id must never appear as an actor name either)

## Exact checks and expected results

### 1. Create with AI authority line

- URL: `http://yogastore.localhost:5173/admin`
- Expected card text:
  `Create with AI` … `Running as: ZITADEL Admin · can read + propose drafts · can apply Layout, Content · cannot publish`
- Must not contain `404321864576401444`, `404294781938761764`, or `Running as: Unknown user`
  (when identity resolves normally).
- API: `GET /api/agents/authority?agentType=site_builder`
- Expected `data.actor`:
  `{"userId":"404321864576401444","displayName":"ZITADEL Admin","email":"admin@zitadel.localhost"}`
- If the identity directory cannot resolve the actor, expected UI is
  `Running as: Unknown user` (neutral copy), never the raw id.

### 2. Run-history reviewer column

- URL: `http://yogastore.localhost:5173/admin/settings/agents`
- Need at least one task with `approvedBy` or `rejectedBy` set to the admin. If none exists, use a
  real approve/reject flow or a temporary fixture (delete it after the walk).
- Expected row under **Reviewed by**:
  `ZITADEL Admin · <local date/time>` — no `404321864576401444`.
- API: `GET /api/agents/tasks?limit=20`
- Expected for every non-null `createdBy` / `approvedBy` / `rejectedBy`:
  ```json
  {
    "actorType": "human",
    "actor": {
      "userId": "404321864576401444",
      "displayName": "ZITADEL Admin",
      "email": "admin@zitadel.localhost"
    },
    "at": "..."
  }
  ```
- Strict checks:
  - no `actorId` key;
  - no `onBehalfOf` key;
  - non-human actor (for example `actorType: "agent"`): `actor` is
    `{"userId":"<actor id>","displayName":null,"email":null}` — still no `actorId` field.
- Also check `GET /api/agents/tasks/:id` has the same audit shape.

### 3. Reviewer queue

- URL: `http://yogastore.localhost:5173/admin/settings/agents/review`
- Need an open review request the admin may review.
- Expected badge text: `Requested by ZITADEL Admin` — no raw id.
- API: `GET /api/agents/reviews`
- Expected `data.reviews[i].requestedBy`:
  `{"userId":"404321864576401444","displayName":"ZITADEL Admin","email":"admin@zitadel.localhost"}`
  (an object, never a string).

### 4. Run workspace review status

- URL: `http://yogastore.localhost:5173/admin/agents/runs/<runId>` for a run with an open review request.
- Expected text: `Review requested` and `Requested by ZITADEL Admin · <local date/time>` — no raw id.
- API: `GET /api/agents/runs/<runId>/review`
- Expected `data.review.requestedBy` is the actor object above (or `null` when no request is open).

### 5. Kill-switch table

- URL: `http://yogastore.localhost:5173/admin/settings/agents/policy`
- Action: if a switch row exists (or toggle the tenant switch and restore it afterwards), the
  **Updated** column should read `ZITADEL Admin <local date/time>` — no raw id.
- API: `GET /api/agents/kill-switches` → `data.items[i].updatedBy` is an actor object or `null`.
- API: `PUT /api/agents/kill-switches` response `data.updatedBy` is an actor object with the
  acting admin's display fields.
- Restore any switch you toggle to its previous state.

### 6. Approval `decidedBy` (API; currently not rendered in UI)

- Need a task with an approval request, and a decided item.
- API: `GET /api/agents/tasks/<taskId>/approval-requests`
  and the `POST /api/agents/tasks/<taskId>/approval-requests/<requestId>/decisions` response.
- Expected for a decided item:
  ```json
  "decidedBy": {
    "userId": "404321864576401444",
    "displayName": "ZITADEL Admin",
    "email": "admin@zitadel.localhost"
  }
  ```
  `decidedBy` is `null` for a pending item. No raw string id.

### 7. Draft audit fields (API; currently not rendered in UI)

- API: `GET /api/agents/drafts?limit=20` or `GET /api/agents/drafts/<draftId>`.
- For each non-null `createdBy` / `approvedBy` / `appliedBy` / `rejectedBy`, expected audit shape:
  `{"actorType": "human", "actor": {...}, "at": "..."}`.
- No `actorId` and no `onBehalfOf` keys in these audit objects.
- Human actors carry display fields; non-human actors carry
  `{"userId":"<actor id>","displayName":null,"email":null}`.
- Also check the batch apply response drafts (if exercised): same audit shape.

### 8. Review-request notification

- Trigger a review request as the admin.
- Expected `requester` variable / notification copy: `ZITADEL Admin requested a review ...`
  (or their email if no display name) — no raw user id.
- If the requester is absent from the team roster, expected copy is `A reviewer requested a review ...`
  (hard to trigger live; covered by the unit test for neutral copy). The raw `requestedBy` id must
  never appear.

### 9. Page/label sanity after seed

- Load the five agent surfaces after the seed: `/admin`, `/admin/settings/agents`,
  `/admin/settings/agents/review`, `/admin/agents/runs/<runId>`, `/admin/settings/agents/policy`.
- Expected: no missing-label errors/blank actor labels; neutral copy is `Unknown user` only when an
  actor genuinely has no resolved display name or visible email.
- If a page still shows the old raw id, the running API/client is stale or admin panels were not
  re-seeded — restart the owner's stack and re-run `pnpm seed:admin-registry`.

## Fixture note and cleanup

The dev stack has no active platform LLM credential, so new LLM-backed runs cannot be created for a
walk. Temporary DB fixtures are acceptable for run-history/review-queue/run-workspace checks:
insert `agent_tasks` rows with the admin as `created_actor_type='human'`, `created_actor_id=...`,
and `approved_actor_type='human'`, `approved_actor_id=...` (plus an
`agent_review_requests` row for the queue/run workspace). Delete those rows and the review request
after the walk; confirm `GET /api/agents/tasks?limit=5` and `GET /api/agents/reviews` are empty.

No temporary fixtures are left from the previous walk (verified empty after cleanup).

## Result — 2026-12-25

Run in the combined pass. Checks 1–4 and 6–9 **passed**: authority line/API, run-history reviewer
column, reviewer queue, run workspace, approval `decidedBy`, draft audits, notification copy and
page/label sanity all render actor objects or neutral copy and no raw user id. Check 5's API is
correct and an agent-switch row renders `ZITADEL Admin …` under the **Changed** column, but the
separate **tenant switch card does not display the actor** (P3 `D-045`, non-blocking); the checklist
text says "Updated" while the shipped column label is "Changed". All temporary fixtures were deleted;
`GET /api/agents/tasks?limit=5`, `/reviews`, `/drafts` and `/kill-switches` are empty afterwards.
Full result/evidence: [`WALK-COMBINED-AFTER-L95.md`](./WALK-COMBINED-AFTER-L95.md).
