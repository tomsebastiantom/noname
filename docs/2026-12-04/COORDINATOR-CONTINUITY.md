# Coordinator continuity — one active coordinator, portable role, fenced handoff

**Status:** decided 2026-12-04. **Answers:** "separate coordinator agent or the lead?", and "how do we clean
context without losing the goal?" **Binds:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) ·
[AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md) · [LANE-PLAN](LANE-PLAN.md).

> **Live control updated 2026-12-28:** the active fences are the environment and integration leases in
> `.dsh/control/leases.json` (`bun run env lease ...`), not `.dsh/run-state.json`. Run-scoped state is evidence;
> a successor takes over by explicit lease release/acquire or a recorded `--force` handoff. See
> [COORDINATION-AND-ENVIRONMENT-CONTROL](../2026-12-28/COORDINATION-AND-ENVIRONMENT-CONTROL.md).

---

## 1. The question, split in two

1. **Who coordinates?** A dedicated "central agent", or the lead session that already owns `main`?
2. **How does the coordinator survive context exhaustion?** A long-running goal (10,000 rounds) will outlive one
   context, so the role must be transferable.

They are separate questions. The second one is the important one: if the role is portable, *who* fills it stops
mattering.

## 2. Decision

- **Lead-as-coordinator**, not a separate agent. One queue, one lock table, one authority.
- **The role is portable**, because it lives in files, not in the agent: `docs/progress/coordinator.md`, the
  environment/integration leases in `.dsh/control/leases.json` (owner + generation), the handoff, and the contract.
  Run-scoped `.dsh/runs/<run-id>/state.json` is evidence, not the live fence.
- **Workers are always fresh subagents** — one per lane, their own context, returning a handoff. That is where
  most context cleaning happens.
- **Coordinator rotation is a planned fork**, not an accident: every ~20 rounds or earlier on context pressure,
  with a fenced handoff (§6). Stop only once the successor is verified running.
- **Goal budget: 10,000 rounds.** The cap is a safety rail, not a target; a round still has to meet the
  definition of done.

## 3. Precedents — the pattern every mature system converges on

| System | What it does | What it teaches |
|---|---|---|
| **Raft / etcd** | one leader per term; a leader must hold a lease; a higher term fences a stale leader's writes | one active writer + a **fencing token** beats "be careful" |
| **Kubernetes leader election** | the active controller renews a lease; a standby takes over only after expiry | coordinator = lease holder, not a job title |
| **CI controllers** (Jenkins controller/agents, GitHub Actions concurrency groups, Buildkite) | a central scheduler owns shared resources; runners are ephemeral and disposable | coordinator persistent, lanes ephemeral |
| **Bazel / Gradle / Nx daemons** | one server per workspace owns the build lock and cache | the stack, the suite and the browser have one owner |
| **Git integrator / GitHub merge queue** | one merger, serialised, re-tested on the merged result | merges are sequential, never parallel |
| **Supervisor pattern** (Erlang/OTP, LangGraph supervisor, AutoGen manager, Anthropic orchestrator-worker) | a supervisor holds state and restarts stateless workers | workers get clean context every time; the supervisor is small |
| **Database primary + failover** | single writer; promotion only after the replica is verified; fencing stops the old primary | "stop the old one only after the new one is verified" |
| **Blue/green deployment** | the new instance serves and is verified before the old is drained | same rule for the coordinator |

The convergence is unambiguous: **one active coordinator, ephemeral workers, a lease with a generation that
fences stale writers, and promotion before demotion.** That is exactly the shape below.

## 4. Why not a separate coordinator agent *now*

| Cost | Detail |
|---|---|
| second source of truth | it needs its own queue/stack/merge state; two copies drift |
| a hop on every request | every gate/merge request becomes cross-agent RPC |
| idle | most of a lane's life is writing; the coordinator waits |
| two integrators | the goal system ties continuation to a session; a second session on `main` is the failure we already observed (another writer committed our docs inside its own commit) |
| goal mechanics | an active goal belongs to a session; a separate agent would need its own armed goal and its own budget |

**When a separate coordinator becomes the better shape** (the triggers, not now):

- two or more machines or teams share the repository and must coordinate;
- the coordinator must outlive worker sessions or serve several products;
- gate/merge volume exceeds what one agent can do while also integrating;
- the harness gains autonomous session fork + goal re-arm, making a supervised coordinator cheap.

The protocol is already portable, so this is a promotion, not a rewrite.

## 5. The context problem, stated honestly

- **Worker context** is cleaned for free: every lane is a fresh subagent, reads only its RFC and paths, writes
  `docs/progress/L<n>.md`, and returns a handoff. The coordinator reads the handoff, **never the transcript**.
- **Coordinator context** still grows: one line per merge, gate and decision, 18 lanes deep. After a few hundred
  rounds it degrades.
- **The clean reset is a session fork — and a fork disarms the goal** (harness rule). So coordinator rotation
  needs one human re-arm ("continue"). That is the single manual step in the whole design, and it is deliberate:
  the alternative is an unsupervised process able to re-arm itself indefinitely.
- Therefore the default is **worker rotation** (automatic, unlimited) and **coordinator rotation** (planned,
  fenced, one human re-arm). Never stop merely because context is low; hand off instead.

## 6. Handoff protocol (fenced, successor-verified)

The old coordinator stops only after every line below is true.

1. **Write the handoff** in `docs/progress/coordinator.md`: state, next three actions, current SHAs, held locks,
   stack generation, open decisions, and the literal resume command.
2. **Stop shared writes.** From this moment the old coordinator **writes no shared state** (it may still answer
   questions). It does not silently hand the lease to a placeholder; the successor's explicit takeover is the
   fence.
3. **Start the successor** (fork the session / new clean process). It reads the contract and the handoff, then:
   - `git status` + `git rev-parse HEAD` — record the base;
   - take both leases explicitly with its own owner/run:
     `bun run env lease acquire both --force --owner <successor> --run <run>`;
   - write its first entry in `docs/progress/coordinator.md`;
   - run at least one real command or gate (not a claim);
   - write `successor verified at <sha>` with a heartbeat timestamp.
4. **Demote the old one.** It sees the handoff/lease generation change and stops. A stale `expiresAt` alone is
   **not** permission to reclaim; only a recorded explicit `--force` handoff (generation increases) does that.
5. **Re-arm the goal.** A session fork disarms it; the handoff names the exact phrase for the human ("continue").
   The successor does not pretend the goal is armed until that happens.

## 7. Cadence

| Trigger | Action |
|---|---|
| every lane | fresh subagent; progress file; return handoff |
| every 20 coordinator rounds | check context pressure; if high, plan a fork |
| context compaction, repeated re-reads, or a lost decision | rotate immediately |
| successor verified | old stops; ledger records the generation |
| no successor | **keep working** — context pressure is not a stop condition |

## 8. What this changes in practice

- The goal's 10,000-round budget is usable because the heavy reading lives in workers.
- The coordinator's own writes stay small: progress, register, hot-file patches, merges.
- A fork is a controlled operation with a fencing token, not two agents racing on `main`.
- The one manual moment (re-arm after fork) is documented in the handoff, so it costs seconds.

## 9. Decision record

| Decision | Alternatives | Chosen | Why | Revisit trigger |
|---|---|---|---|---|
| Lead-as-coordinator | separate central agent; no coordinator | lead, portable role | one source of truth; no RPC; already owns `main` | multi-machine/team coordination, or gate volume > one agent |
| Workers are fresh subagents | persistent workers; shared worktree | fresh per lane | clean context; disjoint paths; no drift | if a lane needs long-lived interactive state |
| Fenced lease + generation | "be careful"; file lock only; no fencing | lease + generation in `.dsh/control/leases.json` | stale stack supervisor cannot keep serving after handoff (Raft/etcd precedent); CLI lock + generation store | if a real lock daemon is added |
| Coordinator fork needs a human re-arm | autonomous self-fork | manual re-arm | a fork disarms the goal; self-re-arming is unbounded | if the harness supports autonomous re-arm |
| 10,000-round budget | 200; unlimited | 10,000 | long enough for the backlog, bounded enough to notice a runaway | at 80% consumption, review |
