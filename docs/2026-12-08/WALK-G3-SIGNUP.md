# Walk — G3 self-serve signup (merged `main`, 2026-12-09)

Stack: API `:3100` (merged main, `SIGNUP_VERIFICATION_LINK_LOG=1`), edge `:8787` (restarted so the new signup policies
load), client `:5173`, Postgres (57 migrations applied), org `398655937176469540`, platform host `platform.localhost`.

## Result

| # | Step | Result |
|---|---|---|
| 1 | `POST /api/signup` (edge, platform host) with a fresh email + slug | **202** `{status:"pending_email"}` — constant body |
| 2 | verification link (log channel) | logged: `http://platform.localhost:5173/signup?token=…`; mail transport reported `delivered: true` |
| 3 | `POST /api/signup/verify` with the token | **200** `{status:"provisioning", slug, statusToken, loginUrl}` |
| 4 | `GET /api/signup/status?token=…` | first poll **`ready`** |
| 5 | durable rows | `tenant_directory(org 403140514091630782, provisioning_state=ready)`; `tenant_provisioning.state=ready`; `steps.layouts.detail.created=["home"]` |
| 6 | steps | `directory`, `identity`, `eval_account`, `layouts` = done — **`invite` missing** (see defect) |

So the public entry point, single-use token, provisioning pipeline, tenant directory row and layout materialisation all
work end to end on merged main. The walk found one defect:

## Defect found (fixed in L35)

`provisioning.invite` merges its step key (`store.mergeStep`), but the provisioning **run** still writes the whole
`steps` map from a snapshot taken before that merge (`markSteps → store.update({steps})`, terminal
`steps: {...record.steps, directory}`), so the run's terminal write **erases `invite`**. The walk's step 6 therefore
reads `invite: pending/absent` on a tenant whose owner-invite call actually succeeded.

L35 makes every run-side step write a per-key merge and adds a DB test (stale snapshot + interleaved invite → both keys
survive). The walk is repeated after that merge; `invite: done` is the acceptance line.

## Not exercised (owner/ops or out of scope)

- First login as the invited owner (needs the invite/set-password mail; the `/login` → Forgot-password path is the
  documented interim).
- The negative rate-limit matrix (covered by the suite: per-address, shared bucket, status per token).
- Custom domains, CAPTCHA — declared deferrals in the RFC.

## Re-walk after L35 (merge `c87ec5af`, 2026-12-09)

Fresh signup (`walk2-1796788088`) through the edge: **202** constant → verification link logged, mail delivered →
verify **200** → status first poll **ready**, and the step list is now complete:

```
directory done · identity done · eval_account done · layouts done · invite done
data: {"status":"ready","slug":"walk2-1796788088","failure":null}
```

That is the acceptance line the defect blocked: the provisioning run's per-key merge (L35) no longer erases the invite
that `provisioning.invite` records inside the run's window.
