# Release pointers must record release ownership — 2026-11-28

> **Status:** implemented and verified 2026-11-28; contract migration applied 2026-11-29. Unit/integration
> tests, full suite, live projection and fail-closed behaviour are recorded in §9.
> **Found while:** verifying the bootstrap change ([BOOTSTRAP-AND-MANIFEST](BOOTSTRAP-AND-MANIFEST.md)).
> **Interim fix:** `6b2fbfc`. **This change:** the root-cause fix.

---

## 1. Symptom

`GET /api/tenants/:id/bootstrap` served a tenant with **no release projection** even though its
`tenant_release_pointers` row pointed at a `ready` release with a `client_bundle` artifact. The
response fell back to `platform: { "1", "init" }`, no `private`, **HTTP 200, no error, no log**.

Real data from the dev cluster:

```
tenant_release_pointers: org 398655937176469540 → release f879eae7-… ("verdict-test")
releases:                f879eae7-… owned by org 399364356581621826   ← the platform org
release_artifacts:       client_bundle → tenants/399364…/releases/verdict-test/remoteEntry.js
```

## 2. Why it is a bug, not a design choice

The release model has **two legitimate ownership shapes**:

1. a tenant builds and promotes its own release (owner == tenant), and
2. a **platform wave**: the platform builds one release and many tenants point at it
   (owner == platform org).

The write path knew both. `promote()` accepts `{ platformOrgId }`, uses `getAnyOrg`, and requires
`release.orgId === platformOrgId`. `ReleaseStore.findByIdAnyOrg` exists with the comment *"a release
may be owned by the platform org while a tenant points at it."*

The read path assumed shape 1 only:

```ts
// before
release = await releases.get(orgId, releaseId);  // org-scoped: WHERE org_id = $orgId
// NotFound for a platform-owned release → catch → return null → no `private`
```

So a valid pointer (the write path allowed it) produced no bundle, silently. The earlier regression
`docs/2026-11-12/WAVE-WRITE-PATH.md` fixed exactly this class on **promote**; the projection read was
never given the same treatment and had no test.

## 3. Interim fix (`6b2fbfc`) — correct, not root cause

```ts
try { release = await releases.get(orgId, releaseId); }
catch { try { release = await releases.getAnyOrg(releaseId); } catch { return null; } }
```

It stopped the bleeding and was verified live, but it leaves the ambiguity:

- every platform-owned pointer pays a query that is expected to fail;
- the reader still guesses ownership, and "not found" is indistinguishable from "not yours";
- the fallback is broader than the write authorization (any org's release, not just the tenant's or
  the platform's).

## 4. Root cause

> The pointer row identified a release by id but **not by owner**, so every reader had to re-derive
> ownership — and the one reader that mattered assumed the simpler case.

## 5. Root-cause fix

Store ownership with the reference, on the row that makes the reference.

**Schema** (`tenant_release_pointers`, D16): `release_org_id text` and `previous_release_org_id text`.
Expand + backfill in `0030`, then the contract `0031` sets `release_org_id NOT NULL` — the deployment has
a single writer and no rolling window, so the contract could follow once the backfilled count was zero
(§8). `previous_release_org_id` stays nullable by design: null means "no previous release".

**Contract** (`PointerStore.set`): one `PointerWrite` object — release id and owner, previous id and
owner, actor, channel — instead of five positional arguments, so a caller cannot write a pointer
whose owner disagrees with the release it references.

**Read** (`clientBundle`): for a pinned pointer, one query,
`releases.get(pointer.releaseOrgId, pointer.releaseId)` — no probe, no false "not found", no silent
fallback and, since the contract migration, no null case either.
Channel pointers resolve their release through the tenant: `channel-service.activate` is org-scoped
today, so a channel cannot reference a platform-owned release; if that changes, the channel gets the
same owner column and the branch collapses.

**Writes**: `promote()` stores `release.orgId` (already validated against `platformOrgId`);
`rollback()` swaps both ids and both owners; `assignChannel()` resolves and records the channel
release's owner; `clearChannel()` keeps it.

## 6. Why this is the right fix

1. **It removes the wrong assumption instead of compensating for it.** Readers no longer decide
   ownership; the row states it.
2. **Write and read agree.** `promote` already resolved the release's owner to validate
   `platformOrgId`; it now records the value it validated.
3. **One query on the hot read** — the null-owner fallback existed only for the expand window and is gone.
4. **The ambiguity cannot recur for pinned pointers**: there is no code path where a reader can pick
   the wrong org, because there is no pick. A wrong stored owner now fails closed instead of
   accidentally working (verified in §9).
5. **Testable at the seam**: the fake store asserts that `get(owner, id)` is called and
   `getAnyOrg` is not.

## 7. Alternatives rejected

| Alternative | Why not |
|---|---|
| Keep the try/fallback probe (`6b2fbfc`) | Works, but keeps the ambiguity and pays a failed query per platform-owned tenant; also accepts any org's release. |
| Join `releases` on every read | The FK carries no ownership; the read still needs a policy decision. Storing the owner is the same cost, explicit. |
| Add owner columns to `release_channels` too | **Speculative today**: `activate` is org-scoped, so a channel cannot reference a platform-owned release. Add it with the change that makes that possible. |
| `release_org_id NOT NULL` in the same migration | Violates D16 expand/contract: a server still on the previous release writes pointers without the column. The classifier flagged `SET NOT NULL` as unclassified for exactly this reason. |

## 8. Migration and deploy order

`0030_woozy_pete_wisdom.sql` is the **expand** step: add both columns nullable, backfill
`release_org_id` from `releases` and `previous_release_org_id` from the previous release. The
classifier reports `expand, backfill`.

`0031_windy_amphibian.sql` is the **contract**: `release_org_id SET NOT NULL`. It landed in the next
migration because this deployment has a single writer and no rolling window — the backfill left zero
null owners (`SELECT count(*) … WHERE release_org_id IS NULL` → 0) and the running API already writes
the column. On a multi-replica rollout the contract waits until step 2 is complete everywhere.

The classifier reports `SET NOT NULL` as `unknown` (its taxonomy has no category for it) but the set is
PROMOTABLE with **0 destructive** statements, and the only `getAnyOrg` read left is the channel path,
which is org-scoped by construction.

## 9. Verification

| Check | Result |
|---|---|
| Migration applied; every existing pointer has an owner | `SELECT count(*) … WHERE release_org_id IS NULL` → **0** |
| Contract migration (`0031`) | `release_org_id` → `is_nullable = NO`; the null-owner read/rollback/clearChannel branches were removed with it |
| Classifier | `0030` → `expand`, `backfill`; `0031` → `SET NOT NULL` reported as `unknown` (no category for it); overall **PROMOTABLE**, 0 destructive |
| Unit tests (release domain) | **80 passed** — promote stores owner, rollback swaps both owners, `clientBundle` reads with the stored owner and never calls `getAnyOrg`, assign/clear channel keep the owner |
| Scoped tests after the contract | **17 files / 110 tests passed** (release + tenant + client key/forms) |
| Wrong stored owner (live) | `/bootstrap` returns `1/init`, no `private`, HTTP 200 — **fails closed**, no cross-org fallback |
| Platform-owned pointer (live) | `/bootstrap` returns `platform.version=verdict-test`, the digest and the release URL |
| Server typecheck | **0 errors** |
| Full workspace typecheck + suite (before the contract) | **311 files / 1,717 tests passed**, 13 integration skipped, exit 0 |
| Formatting | `biome check` clean on the changed files |

## 10. Lesson

When a row references an entity that can be owned by more than one org, **store the owner with the
reference**. A reader that has to re-derive ownership will eventually guess wrong, and the failure
mode is silent — a missing field, not an error. Ship the ownership column as expand/backfill first;
tighten it to NOT NULL only once every writer sets it.
