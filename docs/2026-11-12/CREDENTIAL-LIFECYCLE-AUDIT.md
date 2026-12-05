> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Credential lifecycle audit — phase B (step 3)

> **Status:** **implemented and verified 2026-11-12** · **Scope:** roadmap step 3 / audit phase B. Records how the
> platform's own actors came to hold authority, and reports drift between ZITADEL and our audit stream.
> **Related:** [`../2026-11-07/AUDIT-LOGGING-DESIGN.md`](../2026-11-07/AUDIT-LOGGING-DESIGN.md) ·
> [`PLATFORM-AUDIT.md`](./PLATFORM-AUDIT.md)

---

## 1. The gap, stated concretely

Every audit row we had answered *“an actor did something to a tenant”*. None answered *“how did that actor come to be
allowed to do it”*.

A wave is attributed to a service account. Before this block, nothing in our stream recorded that the account existed,
that `platform_operator` was granted to it, that a key was minted, or that it was later disabled. An incident
question — *“who could have moved 40 tenants last Tuesday?”* — could only be answered from ZITADEL's own audit log.

## 2. What was built

### Action family

```
platform.credential.created
platform.credential.granted
platform.credential.revoked
platform.credential.key_added
platform.credential.key_removed
platform.credential.deactivated
```

Subject type is always `platform.service_account`, so `subjectType=platform.service_account` selects the whole
lifecycle. `org_id` is `PLATFORM_ORG_ID`: a credential is platform-scoped, never a tenant's business.

### Two surfaces

| Route | Purpose |
|---|---|
| `POST /api/platform/credentials/events` | record one transition; actor is the **operator who made the change**, not the credential |
| `GET /api/platform/credentials/reconcile` | compare ZITADEL's live grants for the platform project with what the stream recorded |

### Reconciliation is the honest half

This is **not** a mirror of ZITADEL's event feed. It compares two sets — live grants from
`ListAuthorizations(platformOrg, platformProject)` versus `granted` rows not later `revoked` — and reports:

```
unrecorded  in the IdP, never recorded   → a console change, or provisioning that forgot to emit
stale       recorded, gone from the IdP   → a revocation nobody wrote down
clean       both directions agree
```

`clean` requires **both** lists empty. Drift is never assumed benign.

**Key material is never stored** — `keyId` only, and a test asserts the row cannot contain a private key.

## 3. Verification

Unit — `platform-credentials/service.test.ts` (7 tests): the row is platform-scoped with the operator as actor;
metadata carries `role`/`projectId`; no key material; fails closed without `PLATFORM_ORG_ID`; a later `revoked` removes
an earlier `granted`; reconcile is clean when the sets match; a console grant is `unrecorded`; a missing revocation is
`stale`.

Live, platform service-account token:

```
before  GET /credentials/reconcile
        live=2 recorded=0 clean=false
        unrecorded: [eval-runner → eval_operator, release-operator → platform_operator]

emit    POST /credentials/events  ×2   → 200, 200

after   GET /credentials/reconcile
        live=2 recorded=2 clean=true

audit   GET /platform/audit?action=platform.credential.granted → count=2
replay  POST /credentials/events (same account+role)          → 200, still 2 rows (idempotent)
```

The “before” result is the point: the two service accounts **did** hold platform-wide authority and our stream had
nothing on them. Reconciliation found it on the first run.

## 4. Provisioning now emits — with a separate identity

Best practice is that **the thing being created must not attest its own creation** (AWS records `CreateRole` against
the calling principal; Terraform records the CI identity). So provisioning got a third account:

| Account | Role | Why |
|---|---|---|
| `release-operator` | `platform_operator` | moves tenants |
| `eval-runner` | `eval_operator` | eval worker |
| **`provisioner`** | `platform_operator` | **only** attests provisioning changes |

`init:platform-accounts` now posts one `created` and one `granted` row per account after provisioning, with the edge
attestation headers the API requires (`x-org-id`, `x-user-id`, `x-role`, `x-auth-hmac`) plus the provisioner's bearer
token.

**Bootstrap attribution.** On the very first run the provisioner is created by that same run, so there is no prior
principal to name. Those rows are posted with `actorType: "system"` and `reason: "bootstrap"`; later runs are
attributed to `provisioner`. The route only accepts `system` from the body — a caller cannot claim `user` or
`service`, so a credential cannot impersonate an operator.

Emission is **best effort**: a failure logs a warning and does not fail provisioning, because the change already
happened. Reconciliation is the safety net, and it says `unrecorded` rather than staying silent.

### A guard this exposed

The API refuses any request that did not come through the edge worker (`401 Request must come through edge worker`).
The first version of the emitter sent only the bearer token and every call failed. The HMAC attestation is not
optional for out-of-band callers — including a provisioning script.

## 5. Limits — stated plainly

- **Tenant credentials come from the API only.** `init:tenant-eval` was deleted once the provisioning API
  (`POST /api/platform/tenants`) took over creating `eval-runner-<org>`; the API writes the tenant's audit rows in the
  same step, so there is no path left that creates a tenant credential without recording it.
- **Grants only.** The reconciler compares role grants. Account creation, key rotation and deactivation are recorded
  when emitted, but not yet reconciled against the IdP (that needs the machine-user and key lists).
- **No ZITADEL event feed.** A true mirror (B2) would ingest ZITADEL's audit events so console changes are recorded
  rather than merely detected. `POST /events` is the seam where that would land.
- **No backfill.** Rows exist from now on; earlier grants have no history.

## 6. Next

The natural follow-ups, in value order:

1. (done) tenant eval credentials come from the provisioning API only;
2. extend reconciliation to accounts and keys, not just grants;
3. replace reconciliation with ZITADEL event ingestion if console-level coverage becomes a requirement.
