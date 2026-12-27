# Agent control plane — one coordinator owns the environment, gates and live proof

**Status:** decided 2026-12-04. **Scope:** how parallel Noname agents share one machine, one stack and one
browser. **Companions:** [LANE-PLAN](LANE-PLAN.md) · [rfc-lanes.json](rfc-lanes.json) · `.dsh/run-state.json` ·
[AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) · [progress ledger](../progress/README.md) ·
[COORDINATOR-CONTINUITY](COORDINATOR-CONTINUITY.md)
**Skill:** `noname-issue-loop` §3 (gate parallelism).

---

## 1. The gap this closes

The lane plan centralized **commits**: one integrator, hot-file handoffs, sequential merges. It did **not**
centralize **operation**. Without a named owner for the shared resources, three lanes each start their own API,
run the full suite and drive the single browser, and every one of these is a real failure this repo has already
paid for:

- **port fights and stale instances** — a second `wrangler dev` sharing `.wrangler/state` produces the
  `SQLITE_BUSY`/`Exit status 1` crash; an old API on `:3100` answers for a tree that no longer exists.
- **evidence from the wrong tree** — a suite/live run against a stack started before the merge "passes" for code
  nobody reviewed.
- **two live walks colliding** on the one DSH browser, each invalidating the other's screenshots.
- **duplicate full suites** — 84% of a run is module import; two concurrent runs cost 2× CPU for one answer.

The question was "do we need a central agent that runs the API, the tests and live verification and coordinates
the rest?" **Yes.** The mechanism was missing; this page is it.

---

## 2. The decision

**One coordinator. Two kinds of workers. No separate central agent.**

| Role | Who | May do | Must not do |
|---|---|---|---|
| **Coordinator** | the lead/integrator (the same agent that owns `main`) | own the stack, the full suite, the browser, the register, hot-file patches, merge order, state file | implement lane work while coordinating; review its own merge |
| **Lane** | one subagent per lane, isolated worktree | write its owned paths; run scoped typecheck/tests/lint; commit on `lane/<id>` | start a server, run the full suite, use the browser, run live verification, touch `main` |
| **Reviewer** | fresh subagent per axis | read `git show <sha>`; return findings | write anything; run the stack |

**Why the coordinator is the integrator and not a new agent.** A separate central agent would need its own copy
of the lane queue, the stack state and the merge order — a second source of truth, idle most of the day, and
another hop for every gate request. The integrator already owns the register, the hot files and the merge order;
adding environment ownership keeps one queue, one lock table and one authority.

**Why no "test agent" or "browser agent" either.** They would be handles to the same two resources and would
need the same locks; the coordinator can delegate *output volume* to a gate-runner subagent (the skill permits it)
while keeping the lock and the verdict.

---

## 3. Shared resources and their locks

One holder at a time. Locks are recorded in `.dsh/run-state.json` with `owner`, `since` and `reason`.

| Resource | Key | Default holder | Lane-safe alternative |
|---|---|---|---|
| API `:3100`, edge `:8787`, client `:5173`, ZITADEL `:8080`, infra port-forwards | `stack` | coordinator | fake the port in a test; never start a dev server |
| full suite `bun --no-env-file test` | `full-suite` | coordinator | the lane's own test files only |
| the one DSH browser | `browser` | coordinator | none — describe the walk, the coordinator performs it |
| contracts snapshot / `--write` gates | `contracts-writer` | the lane that owns the change, then coordinator | none |
| drizzle migrations | `migration` | the wave's migration lane | none; journal resolved by coordinator |
| `AUDIT-STATUS.json`, generated docs | `register` | coordinator | none |
| `git push main`, merge order | `main` | coordinator | none |
| `kubectl apply`, kustomize | `cluster` | coordinator | render locally (`kubectl kustomize`) without applying |

**Lease rule.** A lock is not indefinite: it records `since`. If its owner is inactive for more than 30 minutes,
the coordinator may break it, record `{broken: true, reason}` and tell the lane. No lock survives a coordinator
restart without being re-acquired.

**What a lane may still do in parallel.** Scoped `bun check --no-script` in its package, its own `bun --no-env-file test <path>`, `bun run lint` on its
files, `grep`/`read`. These are read-only, worktree-local and do not touch a port, the browser or the register.

---

## 4. Request protocol

A lane never performs a shared action; it asks. The brief includes the template.

**Request (lane → coordinator, one message):**

```
GATE REQUEST
lane: L1 / forms-logic
branch: lane/L1        sha: <sha>
wanted: scoped-tests | full-suite | live-6/6 | k8s-apply | merge
why: <one line>
already ran: <command -> exit code> ...
walk needed: <surface + what to look for, or "none for this lane">
```

**Result (coordinator → lane):**

```
GATE RESULT
request: <id>        sha: <sha>        stackGeneration: <n>
verdict: pass | fail | blocked | not-run
counts: <files/tests passed/skipped>            (full-suite)
failures: <verbatim test names + first line>    (never a summary)
evidence: <path or URL + what was seen>         (live)
```

**Queue order** is wave → merge order → FIFO. A `live-6/6` request for an unmerged branch is **refused**: live
proof is taken on `main` after the merge, because that is the only tree the stack serves. A `merge` request is
only accepted after both review verdicts are in and the lane's scoped gates are green.

**One request, one answer.** The coordinator does not run a second suite "to be sure"; a rerun needs a changed
SHA or a recorded environment fault.

---

## 5. Stack lifecycle

The stack is a coordinator-managed resource, started once per wave:

1. port-forwards (postgres `5432`, dragonfly `6379`, s3 `30900`, ZITADEL `8080`) → health.
2. API `:3100` (`PORT=3100`, never `3000`), then edge `:8787`, then client `:5173`.
3. `/health` 200 and `/ready` all true, then record
   `{generation, sha, startedAt, api, edge, client}` in `.dsh/run-state.json`.
4. **Invalidate** the generation after any merge that touches boot, composition, edge/worker or env. Restart
   before the live gate; a stale stack makes every check a lie.
5. Exactly **one** `wrangler dev`. Kill duplicates before starting; a `SQLITE_BUSY` crash is two instances, not
   a code defect.

A lane that needs a live endpoint for manual exploration is out of scope: it writes a test double, or it asks the
coordinator and waits for the lock.

---

## 6. Live verification is a coordinator act

**Every merge** gets two things, in this order, after the merge to `main`:

1. **Regression:** run the merged proof through the DSH sidebar on the merged SHA. The former
   `scripts/verify-ui.mjs` gate was removed on 2026-12-14, so do not cite 6/6. Restart the stack first when the
   merge touched boot, auth, storage, permissions, contracts or the edge; otherwise record the generation and
   run against the watching dev stack.
2. **Live walk:** the coordinator drives the **DSH sidebar browser** on the merged build and performs the RFC's
   acceptance for the surface just merged (open, sign in, act, observe), recording URL + action + what was seen +
   screenshot. This is the evidence of record for "what we built works as the RFC says".

**Every wave** gets the **matrix** ([LIVE-VERIFICATION-MATRIX](LIVE-VERIFICATION-MATRIX.md)): the core paths plus
every surface the wave touched and its neighbours, walked in the DSH browser.

3. Evidence recorded in `.dsh/run-state.json` and the lane handoff.

A lane may write the *expected* walk in its handoff. It may not perform it. "I verified it in the browser" from a
lane is treated as not run — the same rule the repo already applies to a skipped browser check.

---

## 7. State file

`.dsh/run-state.json` is the shared, coordinator-written view. It is **local working state** — the `.dsh/` tree is
gitignored, so it never appears in a commit; a lane in a separate worktree reads the main checkout's absolute path.

```json
{
  "updatedAt": "...", "base": "<sha>",
  "stack": { "generation": 0, "sha": null, "api": 3100, "edge": 8787, "client": 5173, "healthy": false },
  "locks": { "<resource>": { "owner": "coordinator", "since": "...", "reason": "..." } },
  "queue": [ { "id": 1, "lane": "L1", "wanted": "full-suite", "sha": "...", "state": "queued" } ],
  "lanes": {
    "L1": { "state": "planned", "branch": "lane/L1", "sha": null, "gates": {}, "evidence": [] }
  }
}
```

Rules: coordinator writes after every state change; a lane **reads** it before starting and never edits it; a
gate claim in a chat message that is not in this file does not exist.

---

## 8. What the coordinator does not do

- Does not implement lane work: while coordinating, its writes are limited to hot files, the register, docs and
  the state file.
- Does not review: both axes and `ddd-code-reviewer` are independent readers.
- Does not fix a failure it finds while verifying: the failure returns to the lane with verbatim output.
- Does not decide product scope or swap lane priorities: that is the owner's call.

---

## 9. Alternatives considered

| Option | Verdict |
|---|---|
| **Coordinator = integrator** (chosen) | one queue, one lock table, one authority; no sync hop. The role is portable — a fenced lease + handoff — so a clean successor can take over: [COORDINATOR-CONTINUITY](COORDINATOR-CONTINUITY.md) |
| Separate coordinator agent | deferred, not rejected: it needs its own queue/state copy and adds a hop. It becomes the better shape on a named trigger (multi-machine coordination, gate volume beyond one agent, or autonomous session re-arm); the lease/state protocol is already portable |
| No coordinator, rely on written rules | rejected: this is exactly the "everyone runs in parallel and does manual things" failure |
| Dedicated test agent + browser agent | deferred: useful only if gate volume blocks the coordinator; the gate-runner subagent pattern covers output volume without giving up the lock |
| A lock CLI/daemon | deferred: role separation + state file first. Tool it only after a real collision, and then as a coordinator-only command |

---

## 10. Enforcement in every lane brief

Add these two lines to every dispatch (they are in [LANE-PLAN](LANE-PLAN.md) §10):

> Never start a server, the edge, the client, the browser, the full suite or live verification. Return a
> `GATE REQUEST`; the coordinator runs it. A lane that starts a shared resource has voided its round.

The coordinator checks before each request: `.dsh/run-state.json` lock owner, stack generation versus the SHA being
verified, and whether a live walk already exists for that generation.
