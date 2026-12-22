# Unified live walk — all merged lanes (2026-12-22)

Owner brought the Debian k3s host back after a reboot and asked for one live walk covering every
lane merged on main, including the notifications/idempotency work associated with
session `9b5f7413-af35-4f36-8f33-65c2b6969dad` (no session reference exists in this workspace; the
walk therefore covers all current main lanes below).

## Infrastructure recovery

- Host `192.168.2.16` was reachable but the local kubeconfig was missing; restored
  `C:\Users\TomSebastian\.kube\noname-infra.yaml` from `/etc/rancher/k3s/k3s.yaml` with the server
  rewritten to `https://192.168.2.16:6443`.
- The host had rebooted ~10 minutes earlier. k3s node Ready; Postgres/Redis/ClickHouse/S3/Vault/
  Keto/Jaeger/Nango recovered; **Zitadel was CrashLoopBackOff** because its pod raced CNI after the
  reboot (`dial tcp 10.43.141.65:5432: network is unreachable` while the Postgres Service/endpoint
  were healthy). Deleting the Zitadel pod recreated it cleanly; all pods Ready.
- `pnpm infra status`: all 12 service probes reachable, k3s Ready, all noname pods Ready.
- Applied migration **0022** (`releases.contract_release`) and **0023**
  (`comms_inbox_items.idempotency_key` + concurrent unique index
  `comms_inbox_org_idempotency_idx`); migrations journal now at id 24. Verified
  `agent_approvals` is gone (`to_regclass = null`), `contract_release` and `idempotency_key` exist.
- `pnpm dev:stack` started from merged main (`API :3300`, edge `:8787`, client `:5173`).

## Browser / API live checks

- **AR-AA / L79–L80:** `/admin` shows the **Create with AI** launcher above Needs attention with
  authority line (`can read + propose drafts · can apply Layout, Content · cannot publish`), Live
  Site Builder, Build a landing page, Open the composer, and Drafts to review.
  `/admin/settings/agents/review` shows the grouped reviewer queue with two open requests
  (`6a21a0ea…` content+layout, `712d6307…` layout), permission-aware `Approve all & apply`,
  `Approve & apply`, `Approve only`, `Reject`, and edit-note fields.
- **L82 notifications:** `/account/notifications` lists the in-app `agent-review-requested` item
  (“Drafts ready for review”, unread). `/account/communication-preferences` renders the channel,
  time-zone and **Agent notifications → Agent review notifications** controls. The dashboard shows
  the delivery-failure link from the earlier email-env-blocked walk.
- **L83 API validation:** live through the running edge:
  - `POST /api/flags/evaluate` malformed `flagKeys` → **400**, valid → **200**, legacy
    `contextHash` → **400**;
  - `POST /api/analytics/replay` malformed `events` → **400**, valid body → **201**.
- **L84 inbox idempotency:** re-requested review for run `712d6307…` via
  `POST /api/agents/runs/:id/request-review` (200, same open request id); admin inbox count stayed
  **1 → 1** (no duplicate in-app item). The unique `(org_id, idempotency_key)` index is present;
  the pre-L84 inbox row has `idempotency_key = null` as expected. The new-notification key path is
  covered by the L84 unit/integration tests and the schema check.
- **L81 cleanup:** the legacy `agent_approvals` table is absent; new approval items remain
  (`agent_approval_items`). Migrations 0022/0023 applied cleanly; 0021/0022/0023 history intact.
- **AR-AA effect/draft review:** previous W-AA evidence remains valid (site_builder run with no
  proposal approval stops; layout draft reviewed and applied with `Approve all & apply`; untyped
  live-write task parked, two approvals, one resume, `patchLayoutDraft` executed). No new code in
  these lanes changed since that walk.
- **CI:** GitHub Actions run `51136859989` on `e4555fe4` is **success** — verify (biome,
  typecheck, full tests), Hono runtime boundary, auth-http privacy, client cycles and doubled-slash
  hygiene all pass.

## Not live / boundaries

- No email delivery: the demo has no Resend credentials; the notification row is in-app and the
  earlier email rows failed at the worker with `No comms credentials configured for org (resend)`.
- The L84 duplicate-insert path is proven by its integration tests and the live unique index; this
  walk did not trigger a brand-new keyed notification, only the existing open-request path.
- `contractRelease` is a release promotion gate (additive 0022); no new release was created in this
  walk. A marked release with destructive 0021 is covered by tests; D16 records that it is a
  promotion-gate acknowledgement, not pre-DDL authorization.
- The named session `9b5f7413-af35-4f36-8f33-65c2b6969dad` was not found in repo/workspace state;
  all currently merged lanes (L79/L80 AR-AA, L81 cleanup, L82 notifications, L83 hardening/CI,
  L84 idempotency) are covered by this walk.
