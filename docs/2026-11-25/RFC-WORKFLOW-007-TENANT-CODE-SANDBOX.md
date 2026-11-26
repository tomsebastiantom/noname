?# RFC — WORKFLOW-007: tenant code, and the sandbox it would need

**Status:** **Proposed — decision recorded, implementation not scheduled** (trigger-gated, §12)
**Date:** 2026-11-25
**Epic:** [EPIC-WORKFLOW-ENGINE](EPIC-WORKFLOW-ENGINE.md) (row 007)
**Depends on:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) §11 (authoring split) ·
[RFC-WORKFLOW-002](RFC-WORKFLOW-002-RUNNER.md) (runner) ·
[RFC-WORKFLOW-003](RFC-WORKFLOW-003-LANDSCAPE.md) (feature set)

> **This RFC does not schedule tenant code.** [001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) §11 refused
> to host tenant code until a paying requirement appears, and that decision stands. What this RFC does
> is make the **sandbox** decision *before* the requirement arrives, so that it is not chosen in a
> hurry under a deadline — and so that "we could run their code" has a price, a boundary and a failure
> story instead of a shrug.
>
> Three primitives are compared — an **isolate**, a **hardened process** and a **microVM** — plus two
> rejected variants and the incumbent escape hatch. The recommendation is deliberately narrow: **one
> host, one unit in v1**, with compute named as the next unit so adopting it is an executor, not a
> migration.

---

## 1. Why this is a separate RFC

Three documents already touch this decision without making it:

| Where | What it says | What it leaves open |
|---|---|---|
| [001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) §11 | JSON is native; `call` to Nango or the tenant's endpoint is the escape hatch; hosting code is out of scope | *if* it is ever hosted, on what boundary |
| [003](RFC-WORKFLOW-003-LANDSCAPE.md) §5–6 | "Code step / inline scripts" is deliberately **not** table stakes; tenant code is "later" | same |
| [EPIC](EPIC-WORKFLOW-ENGINE.md) §4 | row 007: "only if a paying requirement appears — deliberately not written" | same |

That was defensible while the engine did not exist. It stops being defensible the moment someone
asks the question in a pricing call, because the answer shapes the product:

- a **JS** code step on an isolate is **~1 week** and runs the code tenants actually write;
- a **microVM** code step is a **platform team** (KVM fleet, guest kernels, snapshots, egress
  control, per-execution billing) that **breaks** the audit promise;
- a **process** code step is 2–3 weeks that *looks* isolated and is not, which is the worst of the
  outcomes because it is the one that ships by accident.

So the decision is recorded here, priced, and held behind an explicit trigger. The epic still says
"not scheduled"; this RFC says what happens if it is.

## 2. What "tenant code" would actually be here

Not a FaaS. The failure of every "we added a Code node" product is that the code node becomes the
default and the safe path rots ([001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) §14). What we would add is
narrower:

```
code step: (facts, input) -> facts patch
```

| Constraint | Value | Why |
|---|---|---|
| Shape | a **pure function** of `facts` + `input` | it must be replayable from the run record |
| I/O | **none** — no network, no filesystem, no database | reach is `call`/Nango's job (001 §11); ambient I/O is what makes an audit impossible |
| Clock / random | **not available**, or injected from the run row | a nondeterministic step cannot be replayed |
| Wall clock | 2 s soft, 5 s hard | a workflow step is a decision, not a job |
| Memory | 32 MB (64 MB ceiling) | one bad step must not take a worker |
| Artifact | content-hashed, runtime-version-pinned, immutable | "which code ran" is a fact, not a guess |
| Trust | **untrusted even when the tenant is a customer** | their developer is not trusted with our process |

The last row is the one people get wrong. The threat is not only a malicious tenant: it is a tenant's
*own* buggy or compromised code, an agent that wrote the step, and a supply chain in their build. The
boundary must hold against "our customer's code is wrong", not just "our customer is evil".

**The audit test.** 001 §8 promises a run can answer "which step, since which time, which facts, which
branch, why skipped" from the run record alone. A tenant-code sandbox either preserves that or
destroys it:

- **preserved** if the step's only effects are the injected surface we wrote, so inputs and output are
  recorded and a re-run is comparable;
- **destroyed** if the step can make syscalls, because then "what did it do" is answerable only by
  reading their code — the exact sentence 001 §11 refuses ("read their code").

That single test decides most of this RFC. Cost and latency decide the rest.

This is the contract we would *want*. §2.1 is the honest caveat about what tenants may actually bring.

### 2.1 The two kinds of "code" tenants bring — and what each needs from the surface

"Tenant code" is not one workload. The majority of what we are actually asked to run decides the
**surface** we must expose, not the runtime — the runtime is one (`js@1`, §8):

| | **Step-shaped** | **Program-shaped** |
|---|---|---|
| Example | "VIP if total > 100 and country = US" · "score this lead" · "map order lines to a forecast" | "parse this PDF" · "call the Stripe SDK" · "use lodash and a date library" · "run this Python snippet" |
| Needs | facts in, value out, **no I/O** | packages, Node/npm APIs, maybe network |
| Fits | JSONata → `transform` → **`js@1`** | **`js@1` with declared grants**, or the compute unit when it exists |
| Surface | `facts` + pure helpers | `facts` + grants (`fetch` via proxy, `ctx.call`) |
| Replay | recorded; clock locked | recorded; no replay claim |
| Audit | inputs + output recorded | inputs + output recorded |

The trap, stated plainly: **design for the first class and then discover the second is what tenants
meant.** A sandbox that cannot run what a tenant actually brings — a library, an SDK, a parser — is not
a safe feature; it is a wrong feature that fails at publish.

The tell-tale already exists in the engine: every "cannot express this" request is logged against
001 §14, and the answer is always one of four *composition* gaps (sub-workflow, loop, retry-catch,
transform) or **"we need a program"**. If programs dominate the log, the surface must include grants —
not a narrower runtime.

**So the rule that replaces a preference:** classify the first real cohort of requests (the first ~20
"we need code" asks) into step-shaped vs program-shaped. It no longer picks the host — there is one
(§8, D3) — and it no longer picks the unit either: both go to `js@1`. It decides **what the SDK must
expose** (reads only vs reads + grants) and **which claim we put in the docs** — "recorded, clock
locked". There is no byte-exact replay claim to make. This is the one decision that should not be made
from the armchair.

## 3. microVM (Firecracker, Kata, gVisor)

### 3.1 Three shapes, not one

The table in the prompt groups these; they are different machines and the ops burden differs by a lot:

| | Boundary | Boot | Compatibility | Ops |
|---|---|---|---|---|
| **Firecracker** | KVM guest kernel, 5 emulated devices, `jailer` | **< 125 ms**, < 5 MiB overhead, 150 VMs/s/host ([spec](https://firecracker-microvm.github.io/)) | any Linux guest | KVM hosts, guest kernels, snapshots, TAP/vsock, egress |
| **Kata Containers** | a real guest kernel per pod, OCI runtime | heavier than gVisor; "VM-class per-guest memory" ([comparison](https://www.pandastack.ai/blog/kata-vs-gvisor/)) | "if it runs on Linux, it runs here" | K8s RuntimeClass + shim + VMM + guest agent |
| **gVisor (runsc)** | **user-space kernel** intercepting syscalls, seccomp-narrowed host calls | near-container | long tail of unimplemented syscalls | lightest to run; no K8s needed |

gVisor is **not** a microVM — it is a Go kernel (the Sentry) between the workload and the host kernel,
and it becomes part of your trusted computing base. Grouping it with Firecracker hides the one thing
that matters: Firecracker's boundary is hardware; gVisor's is a Go program you now trust.

### 3.2 What it buys

The strongest boundary available on a shared host: a guest→host escape needs a VMM/KVM bug or a
hypervisor CVE, and that surface is small and heavily attacked (Firecracker backs Lambda's
15 trillion+ monthly invocations; E2B, Fly, Kata and Northflank build on it —
[Firecracker](https://firecracker-microvm.github.io/)). It runs *arbitrary* Linux programs with full
compatibility, which is exactly what an isolate cannot do.

### 3.3 What it costs

| | Reality |
|---|---|
| Cold start | **~100 ms–1 s** for a warm/snapshot pool (Firecracker spec boot < 125 ms; a vendor reports p50 ~179 ms per create, ~49 ms restore, ~3 s for the first cold template boot — [PandaStack](https://www.pandastack.ai/blog/kata-vs-gvisor/)) |
| Memory | 128 MB+ per VM; thousands per host at 5 MiB overhead, but the guest userspace is the cost |
| Ops | KVM fleet, kernel images, rootfs, snapshot pool, networking, egress allowlist, per-VM rate limits, and someone on call for a VMM |
| gVisor tax | 10–30 % slower on I/O-bound work ([Northflank](https://northflank.com/blog/kata-containers-vs-gvisor)) |
| Audit | **lost** — arbitrary syscalls, clock, network; "what did the step do" becomes a syscall trace, not a decision |
| Determinism | **lost** — which breaks replay and therefore 001 §8 |

### 3.4 Buy, do not build

Firecracker is ~50 k lines of Rust and a fleet; the sane v1 is a managed sandbox: **E2B**
($150/mo Pro + per-second usage, $2,000/mo Enterprise commit — [repo research, 2026-11-20](../2026-11-20/research/T6-governance-trust.md)),
**AWS Lambda MicroVMs** (managed Firecracker, state preserved up to 8 h,
[announcement](https://firecracker-microvm.github.io/)), or Pandastack/Fly. Buying is a **vendor
dependency with per-second billing and an egress path through someone else's network** — acceptable
for a compute product, absurd for a `send → wait → send` step.

**Verdict: the right boundary for arbitrary programs; the wrong shape for a workflow step.** It runs
*anything* Linux — which is exactly what an isolate cannot — and that is why it is the compute unit, not
the step executor.

## 4. A hardened process or container (the middle option)

This is the middle the prompt did not list, and the one a team reaches for first because the repo
already runs podman.

### 4.1 How it would work

A per-execution process or container: rootless podman, user namespaces, cgroups v2 for CPU/memory, a
seccomp-bpf allowlist, Landlock, a read-only rootfs, no network namespace (or egress via a proxy), and
a pre-warmed pool for latency. The JS variant is Node's own permission model
(`--permission`, **Stability 2** in current docs — [nodejs.org](https://nodejs.org/api/permissions.html))
inside a `worker_threads` worker, or a separate process like n8n's task runner.

### 4.2 Why it loses

1. **It shares the kernel.** That is precisely the boundary 001 §11 declines to stake a tenant's code
   on. A kernel CVE is an escape; a misconfigured mount is an escape; `--no-sandbox` is an escape.
2. **The cheap boundary is the one that keeps failing.** Node's own permission model shipped a
   filesystem-allowlist bypass in 2026 (CVE-2026-58043 —
   [HeroDevs](https://www.herodevs.com/blog-posts/cve-2026-58043-node-js-permission-model-filesystem-allowlist-bypass)),
   and n8n — which *does* run code nodes in a separate task runner — still shipped "code execution
   outside task runner isolation" in October 2026
   ([VulnCheck](https://www.vulncheck.com/advisories/n8n-before-2.42.6-2.43.3-and-3.0.1-code-execution-outside-task-runner-isolation-via-deprecated-function-nodes)),
   on top of two years of RCE advisories. A process boundary is an operational convenience; it is not
   a trust boundary against hostile code.
3. **It buys nothing an isolate does not.** Same latency class (10–50 ms warm process vs ~1 ms
   isolate), more memory (30–80 MB vs MBs), worse determinism (clock, fs, env are all reachable), and it
   needs the same publishing pipeline.
4. **It cannot be the boundary and the defence.** It *can* be the defence: the host should run confined
   inside a process/container with no network and a read-only rootfs. That is the only role it wins.

**Verdict: rejected as the tenant boundary; adopted as the wrapper around whichever runtime we pick.**

## 5. The isolate platform (Cloudflare Workers / Workers for Platforms; workerd, celld)

This option did not exist when the workflow engine was designed. The facts come first, because this is
easy to over-read.

### 5.1 What happened

**On 2026-10-09 Deno's entire team joined Cloudflare.**
[Deno's announcement](https://deno.com/blog/cloudflare) says, concretely:

- the **Deno runtime** gets **one more year** of monthly bug-fix/security releases, then development
  ends (the code stays open source);
- **Deno Deploy shuts down six months** after the announcement, with migration support to Workers;
- **JSR** continues; `rusty_v8` continues and is being integrated into **workerd**.

[Cloudflare's post](https://blog.cloudflare.com/deno-joins-cloudflare) explains the *purpose*, and it
is not "Deno as a service": Deno's **celld** — a Rust, single-binary, self-hostable implementation of
the Workers + Durable Objects programming model, released in August 2026 — is being merged into
**workerd**, the open-source runtime that *is* Cloudflare's production Workers runtime. celld is a
~58 MB static binary (or a container) that runs an existing Workers app — Workers, Durable Objects,
KV, Queues, D1, R2, Workflows, Cron — against a bucket you own; each Durable Object is a *cell*
(V8 + SQLite + Litestream-style replication) whose ownership is a compare-and-swap on that bucket, so
the fleet needs no consensus service (celld's own, vendor-reported numbers: ~94 k req/s per thread,
~0.5 MB RAM per cell). The goal is "radically simple self-hosting of Workers and Durable Objects".
Shopify's Oxygen already runs on Workers for Platforms, and the post names that as the precedent: the
runtime was open-sourced because platforms would not build on it otherwise.

### 5.2 Why it is relevant to *this* question

**Workers for Platforms is, in Cloudflare's own words, "a secure hosted sandbox" for "untrusted code
written by your customers, or by AI"** — one Worker per customer, unlimited applications, per-customer
CPU/subrequest limits, tags, and cross-tenant observability
([WfP docs](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/)). That
is the product we would be building a very small subset of, and the repo already deploys a Worker
(`packages/workers`, wrangler) and stores objects in R2.

So the honest question is not "which sandbox primitive" any more. It is: **do we run the isolate
ourselves, or hand it to a platform whose business is running other people's code?**

| | Self-hosted workerd | Cloudflare Worker / WfP |
|---|---|---|
| Boundary | V8 isolate in a confined worker | **V8 isolate**, platform-managed |
| Latency added | ~0 (same VPC) | one RTT to the edge (~20–100 ms) |
| Data | stays in our network | **tenant facts leave our VPC** — a new subprocessor and a data-flow to disclose |
| Limits | isolate CPU + heap, set by us | 128 MB **per isolate** (shared by concurrent requests), CPU 10 ms free / 30 s default / 5 min max paid ([limits](https://developers.cloudflare.com/workers/platform/limits/)), 64 MiB bundle, 1 s startup |
| Ops | one binary to deploy and patch; **weaker defence-in-depth than production Workers** (their docs say so) | none |
| Cost to ship | ~2–3 weeks | **~1 week** |
| Escape class | V8 bugs (and our own misconfiguration) | V8 isolate bugs (and the platform's scheduling) |
| Lock-in | none | workerd is OSS and celld is self-hostable — **but the merge is not finished** |

### 5.3 What it does not fix

1. **It is not a kernel boundary.** Workers are V8 isolates in a shared runtime; the platform assumes
   hostile tenants and mitigates accordingly, but the guarantee is the engine, not hardware. That is
   *fine as an outer layer* — it is not a reason to skip the injected-surface rules.
2. **The memory limit is per isolate, not per invocation.** A 128 MB budget shared by concurrent
   requests in the same isolate is a different animal from the per-step heap cap we set.
   For a workflow step it is plenty; for a long-running job it is not.
3. **The facts leave.** A workflow step's `facts` can include contact data and order history. Sending
   them to a third party for execution is a **privacy and procurement decision**, not a technical one
   — it needs the DPA, the subprocessor list and the tenant-facing answer before it needs a Worker.
4. **Deno is the wrong thing to adopt.** Deno the runtime has a 12-month clock and Deno Deploy has a
   6-month one; building on either today is building on a deprecation. What is worth watching is the
   **runtime they brought with them**: self-hostable workerd/celld is the thing that removes the
   lock-in objection to the isolate model.

**Verdict: the host — subject to the data answer.** workerd runs the unit (`js@1`) and is the only
runtime that can be self-hosted, so it is the v1 host; managed vs self-hosted is an egress/DPA decision,
not an architecture one (§8, D3). What it is **not** is the boundary itself — the injected surface, the
grants and the limits we enforce are. It is also the natural host for a separate agent/code-sandbox
product, and the hedge that stops "V8 isolate" from being a one-way door.

### 5.4 Can we leverage it? Yes — **workerd** as the envelope, never as the foundation

One distinction decides the answer: **the thing worth leveraging is workerd, not Deno.** workerd is
Cloudflare's open-source Workers runtime (the same code they run in production, V8 isolates, the
Workers API). Deno contributed two things — the team, and **celld**, the Rust self-hosting layer — and
its own runtime is the part being retired. So the option is "run workerd ourselves", in two maturities:

| Availability | What it is | Use it for |
|---|---|---|
| **Today** | **celld** — a ~58 MB static binary (or container), Workers/DO compatible, two months old, mid-merge into workerd | a spike, never a dependency |
| **When the merge lands** | **workerd + celld** — the production runtime with supported self-hosting, the acquisition's stated goal | the self-hosted envelope (D3) |

**Why the envelope framing holds.** D1 makes the unit a JS bundle; workerd's job is to be the isolate
around it. Swapping the envelope — managed Worker or self-hosted workerd — changes where it runs, not
what it is: same artifact from R2 by hash, same injected surface, same record.

**What leveraging it costs.** A fleet of workerd/celld instances, a bucket that supports **conditional
writes** (the cell lease is a compare-and-swap — R2 or MinIO, not the `s3rver` used in dev), a load
balancer, and one discipline: **inside a Worker there is no fuel and no `StoreLimits`**, so enforcement
is the Worker's CPU limit, the heap ceiling, and the caller's wall clock. The contract survives; the
levers change.

**Why not now.** It is two months old and being merged; its compatibility gaps are documented and
containers are experimental; it is a *stateful distributed platform* (cells, SQLite, leases, buckets)
being asked to run a *stateless two-second function* — the state layer is pure overhead for this unit;
and being an early adopter of a new multi-tenant runtime means being an early adopter of its escape
surface, with tenant PII inside.

**What it is genuinely good for, later.** "Isolates without data egress and without Cloudflare" — the
self-hosted version of D3. That is the 2027 answer, not the 2026 one.

**The cheap way to keep the option alive.** A 1–2 day spike: celld under podman, a bucket with
conditional writes, one dispatch Worker that fetches a bundle from R2 by hash and runs it, and the
acceptance tests from §11 run against it. If it passes, the envelope question stops being an
engineering question and becomes the data-class question in §13.3 — which is exactly where it belongs.

## 6. Considered and rejected outright

| Option | Why not |
|---|---|
| **Deno runtime** (`deno run`, `--allow-*`) | A real permission model in 2018, but the runtime is **winding down** (one year of fixes, then none) and Deploy shuts down in six months ([Deno](https://deno.com/blog/cloudflare)). Adopting it in 2026 is adopting a deprecation, and its permissions are process-wide, not per-tenant. |
| **V8 isolate in-process** (`isolated-vm`) | µs-fast and JS-native, but it is **in-process** — a V8 bug is a full compromise of the API server — and the project is in **maintenance mode**, needs a native build, and requires `--no-node-snapshot` on Node ≥ 20 ([README](https://github.com/laverdet/isolated-vm)). The *platform* version of this idea is the isolate host (§5.4), which is a different risk profile. |
| **`vm` / `new Function` / vm2** | Not a sandbox. vm2 has a continuing stream of critical escapes — CVE-2022-36067, CVE-2023-29017, and CVE-2026-22709 still landing in 2026 ([BleepingComputer](https://www.bleepingcomputer.com/news/security/critical-sandbox-escape-flaw-discovered-in-popular-vm2-nodejs-library/)). 001 §12 already refuses this class for expressions; it is worse for code. |
| **`call` to the tenant's endpoint / Nango action** | Not a sandbox — the **benchmark**. Zero new trust surface, zero ops, and it ships in v1. Every option above must beat "we send a signed request and read a typed response". Mostly, they do not. |

## 7. The comparison, corrected

| | **Hardened process** (§4) | **microVM** (Firecracker/Kata) | **gVisor** | **Isolate platform** (WfP/workerd) | **V8 isolate** (in-process) | **`call` out** (incumbent) |
|---|---|---|---|---|---|---|
| Boundary | namespaces/seccomp, **shared kernel** | hardware VM (KVM) | user-space kernel (Sentry) | **V8 isolate**, platform-managed | V8, **in our process** | none — HTTP |
| Startup | 10–50 ms warm / 100–300 ms container | **< 125 ms** boot, ~50 ms restore, ~180 ms p50 | near-container | ~0 warm / ms cold | µs | network RTT |
| Isolation strength | medium | **strongest** | strong | strong-ish (engine, not hardware) | weakest | n/a |
| Language reach | anything in the image | anything on Linux | mostly Linux | JS/TS | JS only | anything |
| Determinism (replay) | no (clock, fs, net) | no | no | **recorded; clock locked** | no | n/a (recorded response) |
| Audit ("what did it do") | partial (stdout + effects) | no (syscall trace) | no | **yes** — inputs + output recorded | yes-ish | request + response |
| Data leaves our VPC | no | no | no | **yes** | no | yes (to tenant) |
| Ops we would own | podman + images + egress | KVM fleet + kernels + snapshots + net | runsc + RuntimeClass | none | none | none (SSRF guards) |
| Escape history | kernel CVEs, bypasses | VMM/KVM CVEs (rare) | Sentry bugs (big TCB) | V8 isolate bugs | V8 bugs | SSRF |
| Cost to ship | 2–3 wk | **6–10 wk + infra**, or buy | medium (K8s) | **~1 wk** | ~1 wk | **0** |
| Verdict | wrapper only | **compute, bought** | fallback if compute is bought | **the host + `js@1`** | rejected | **v1 escape hatch** |

Three corrections to the prompt's table, all material:

1. **gVisor is not a microVM.** It is a user-space kernel; the boundary is software you trust, the
   ops burden is a runtime not a fleet, and the per-syscall tax is real on I/O-heavy work.
2. **"~100 ms–1 s" is a warm-pool number.** Cold, a microVM is seconds (image + boot); the number that
   matters for a step is the **snapshot-restore p50**, and it is only that good if you built the pool.
3. **The isolate is the cheap tier, not a compromise.** It is weaker than a VM and far cheaper than
   either — and the Deno deal just gave it a self-hosting story it did not have in September.

## 8. The decision

**D1 — One unit in v1: `js@1`.** Tenant code is JS/TS, bundled at publish and run in a workerd
isolate. It is the only unit that runs the code tenants actually bring — npm, libraries, the JS they
already write. The audit is **recorded, not replayed**: inputs and output live in the run record, the
clock and `Math.random` are locked, and a re-run is *likely* identical — but we do not claim byte-exact
replay.

| `unit` value | v1 | Runs | Guarantee |
|---|---|---|---|
| **`js@1`** | **implemented** | JS/TS bundle in an isolate | recorded; clock locked |

`unit` is an allowlist of what runs, nothing else. An unknown unit is a **schema error at publish**,
with a message naming the supported one (`js@1`) — there is no legal-but-rejected middle state, because
that is the "supported wall" epic §3 exists to prevent. Compute is planned, not a value today (§12
trigger 4); when it lands it is a new enum value + executor + manifest entry — backward-compatible, so
existing documents keep parsing.

**D2 — Why one unit.** A second unit is a second toolchain, a second limit model and a second thing to
patch, for a cohort of zero. `js@1` runs the code tenants bring — npm, libraries, the JS they already
write — and compute is the only other unit we can name a real job for. When it arrives it is one enum
value plus one executor; nothing about the documents changes.

**D3 — One host in v1: workerd.** It runs the unit, it is the only host that can be self-hosted, and
the repo already deploys a Worker. The one up-front question is the **data answer**, not the runtime:

| If… | Host |
|---|---|
| the tenant's `facts` may leave the VPC, and the tenant accepts the subprocessor | **Cloudflare Workers / Workers for Platforms** — ~1 week, no ops |
| the facts may not leave | **self-hosted workerd** (one instance; a celld fleet once the merge ships, §5.4) |

Same Worker, same artifact, same record — moving between those two rows is a deploy target, not a
migration. Two caveats are load-bearing: (a) Cloudflare's docs state that local `workerd` does **not**
include every defence-in-depth protection of production Workers, so self-hosting is the same code with
a weaker envelope — acceptable for step-shaped JS, not for hostile code with secrets; (b) the executor
registry is the extension point: a future unit is one file plus one manifest entry, not a second host.

**D4 — A microVM is bought, never built, and only for a different unit of work: "compute steps"** —
arbitrary packages, native dependencies, minutes of CPU, agent-generated scripts. Not the default, not
on the workflow runner's host, not in v1.

**D5 — A process/container is the wrapper, never the boundary.** The host (workerd) runs confined — no
network, read-only rootfs, cgroup caps — inside a process/container we control.

**D6 — `call` to the tenant's endpoint or a Nango action stays the recommended escape hatch** (001
§11 unchanged). Code is admitted only when a tenant *refuses* to host an endpoint **and** the logic fits
the `js@1` contract (§9) rather than the compute unit.

**D7 — We do not adopt Deno.** The runtime is in its final support year and Deploy shuts down in six
months; what we adopt from the acquisition is the *observation* that the Workers runtime is becoming
self-hostable, which is a 2027 hedge for D3, not a 2026 dependency.

**D8 — The admission rule, in one place:**

```
classify the step:
  pure computation over facts          ──► `js@1`  (SDK: reads + helpers only)
  needs packages / Node APIs / libs    ──► `js@1`  (SDK: + declared grants)
  it is an HTTP call                   ──► `call`  (001 §11, ships in v1)
  minutes of CPU / images / filesystem ──► compute, bought — not a unit yet (§12 trigger 4)

host for js@1 (one): workerd
  ‧ facts may leave the VPC ──► Cloudflare WfP        (~1 week, no ops)
  ‧ facts may not leave     ──► self-hosted workerd   (weaker envelope — D3)
```

**D9 — The swappability kit (§9.1) ships with the first host, not after it.** Six items, 3–4 days: a
host-neutral record, one portable artifact, one port, a host-parameterized conformance suite, a
shadow-replay gate, and a routing flag. A switch we cannot make without a project is not a plan, so if
the kit is refused, D1–D3 collapse into "the host is permanent" and the choice must be made on that
basis.

**Why the isolate is the centre, and not a VM:** the workflow engine's value is that a run can explain
itself from its own record. A microVM can run *anything*, which is exactly why it cannot tell you *why*
— its effects are syscalls and its inputs may include the clock. An isolate that was handed a narrow
surface (no ambient I/O, no clock, no secrets) *can* tell you: what it read, what it returned, and that
nothing else was reachable. That is the honest guarantee of `js@1` — recorded, not byte-replayable — and
it is enough for a step. The VM is right for the compute unit (whose job is a program, not a decision)
not a decision. And "recorded" is not a euphemism: it means the run shows its inputs and output forever,
and we say so instead of pretending a program is replayable.

## 9. What makes any of them safe — the contract, not the runtime

The runtime is the easy half. These are the rules a code step must satisfy whichever host runs it;
they are also most of the work.

| Rule | Detail |
|---|---|
| **Capability manifest** | the step declares `permissions: []`; the *host functions* enforce it, not the guest's good behaviour. A code step that asks for network is a `call`, not a code step. |
| **The SDK is the surface (§9.2)** | code sees only what the typed SDK exports — `facts`, `input`, pure helpers, `return`. No `send`, no `fetch`, no `db`. Undeclared capability = no global or binding = unreachable at run, rejected draft at publish. |
| **Publish = bundle** | validate the definition, bundle (esbuild), hash the artifact, pin the runtime version, store in R2. A malformed bundle is a rejected draft, never a runtime surprise (epic §3). |
| **Immutable artifact** | hash + runtime version in the run record; upgrading the runtime does not silently change what a past run executed. |
| **Limits** | 2 s soft / 5 s hard, 64 MB, 256 KB output, 1 MB input. Enforced by the isolate's CPU limit, a heap check and a size check — **not** `Promise.race`. |
| **Clock locked** | `Date`, `Math.random` and timers are locked or injected from the run row. Cloudflare does the same *for Spectre*; we do it so a re-run is comparable. |
| **Replay** | re-execute with the recorded inputs; a divergence marks the run `nondeterministic` (a bug in the step or the runtime, not a retry). The claim is *comparable*, not byte-exact. |
| **One pool, per-tenant caps** | a runaway step must not starve comms sends (002 §9.3) — separate concurrency from the `notify` path. |
| **No secrets in the sandbox** | the worker holds no tenant credentials; Nango remains the only credential store (001 §11). |
| **Egress** | none for `js@1` beyond an allowlisted proxy when a grant exists. The compute unit gets the proxy with the same private-IP/metadata blocking the `call` step needs (001 §11). |

```
publish:  document ──► validate ──► bundle ──► hash ──► R2 (immutable)
run:      runner ──► host (workerd: managed | self-hosted)
                        └─ unit: js@1 with declared grants · caps 5 s, no ambient I/O
                             └─ injected: facts · input · helpers · ctx.call  (the only authority)
```

### 9.1 What makes "switch later" real — the swappability kit

Swapping the host is a promise that costs **3–4 days now**. Without these six things it is a migration
project later; with them it is a config change. They are part of v1, not hardening.

| # | Build now | What breaks without it |
|---|---|---|
| 1 | **Host-neutral record** — `step_runs{ artifact_hash, runtime_id, runtime_version, inputs, output, duration_ms, outcome }`; no provider ids, no host-specific fields | you cannot replay or compare a run; migration means re-deriving history |
| 2 | **One portable artifact** — the bundled JS artifact by hash in R2, plus bundler + version; never a host-specific package | the next host cannot run the steps already published |
| 3 | **One port** — `execute(artifact, input, limits) → { output, error, metrics }`; the *document never names a host* | host details leak into the schema; every tenant document needs rewriting |
| 4 | **Conformance suite, host-parameterized** — §11 runs once per host, from one test file | each host gets ad-hoc tests; the second host is unverifiable, so nobody trusts it |
| 5 | **Shadow-replay gate** — replay N recorded runs on the new host, diff the outputs; any divergence blocks the switch | "seems fine" migrations and silent behaviour changes |
| 6 | **Routing flag** — per tenant, per step class, config not deploy | the switch needs a release, a rollback plan and a maintenance window — i.e. it does not happen |

**Anti-patterns refused now**, because each one is how this becomes a project:

- storing the host's response object instead of the output value;
- letting a document say `runtime: cloudflare` (or any host name) — the artifact is the address;
- importing a host SDK anywhere except the one adapter implementing the port;
- writing tests against a host's API instead of against the port;
- "we'll add the flag later" — the flag is what makes the *first* switch boring.

**Cost:** 3–4 days on a ~1-week feature. That is the entire difference between "switch later" being a
plan and being a wish. If we are not willing to spend the 3–4 days, the honest position is that the
host is permanent, and §7's comparison should be read as a one-way choice — say so, and pick
accordingly.

### 9.2 The SDK is the capability surface — reads, never writes

A platform SDK for tenant code is not a convenience wrapper; it **is** the authority model. The
sandbox says "you cannot reach the host"; the SDK says "this is what you may ask for". Two layers, and
both are required: an SDK without the sandbox is a library that `require` walks around, and a sandbox
without an SDK is an ABI only we can write against.

**The rule that keeps it small:**

| The SDK may expose | The SDK must never expose |
|---|---|
| `facts`, `input` (read-only, typed) | `send`, `fetch`, `db.query`, `audience.match` — anything with an effect |
| pure helpers (`money`, `dates`, `strings`, `json`) | credentials, tokens, tenant ids it was not granted |
| `return` — the facts patch | "call this step" — that is the document's job, not the code's |

Reads come from the SDK. **Writes are steps.** The moment code can send an email, the run has an
effect with no step, no comms gate, no suppression check and no timeline entry — which is precisely how
a workflow bypasses the policy layer (RFC-COMMS-001 §gate). A code step that wants a side effect must
return a fact and let the *next step* act on it.

**How it is enforced, twice:**

1. **At runtime:** the SDK's functions are injected globals; there is no ambient API for an undeclared
   capability to reach, so nothing needs to trust a promise.
2. **At publish:** the document declares `capabilities: []`, the bundle is scanned for imports and
   well-known globals, and a mismatch is a rejected draft (epic §3), not a runtime surprise. The scan
   is best-effort — **the runtime's absence is the guarantee**, which is why the host matters more than
   the linter.

**Why this is better than raw host functions:** it is typed and documented (an operator can read it), it
is versioned (the SDK version is part of the artifact and the run record, so a step written today runs
against the surface it was written for), it is revocable (drop a function and nothing new can use it),
and it is what an agent can generate against — a small typed surface is the difference between "the
model writes code that compiles" and "the model writes code that almost compiles".

**The trap, stated plainly:** "expose everything the platform can do" turns the sandbox into the
platform. Every API you put in the SDK becomes a compatibility promise inside tenant code, a new way to
touch data without a step, and a new reason the audit cannot answer "why". The SDK should be *smaller*
than the platform API, not equal to it — and the gap is filled by steps, which are recorded.

### 9.3 How a sandboxed function reaches another service — without a network

Every platform that runs tenant code has had to answer this. There are four answers, and they differ in
**where the authority lives**:

| Pattern | How it works | Who does it | Determinism |
|---|---|---|---|
| **No reach at all** | the function receives injected input and returns an *operation list*; the platform applies the effects | Shopify Functions (no network by design) | exact |
| **Injected bindings** | deploy-time config hands typed service objects (KV, R2, DB, queue, service stub) into the sandbox; there is no socket to the open internet | Cloudflare Workers | n/a (it is a server, not a step) |
| **Brokered egress** | the sandbox's only route is a proxy that enforces an allowlist and **injects the credential**; the code never holds a secret | containers/microVMs; Zapier/n8n connections | lost |
| **Recorded capability** | code asks the host for a *named, declared* resource; the host executes it, records request + response, and **replay serves the record** | Temporal activities; the pattern we want | **kept** |

The fourth is the only one that keeps a function replayable while giving it reach: the call becomes an
effect like any other, so it lands in the run record and is never re-issued. The other three either
remove reach (Shopify) or make the function nondeterministic (proxy).

**For us, per unit:**

- **Step-shaped — reach is not in the function.** A `resolve` or `call` step puts the value into `facts`
  *before* the code step; the code stays pure and replayable. This is the default and covers most cases.
- **When the computation genuinely interleaves** ("quote the price for each line"), the SDK exposes a
  **declared, memoized capability**: `ctx.call("pricing.quote", args)`. The name is in the step's
  manifest; the host executes it with the same SSRF guards as the `call` step (allowlist, private-IP
  blocking, size and timeout caps), records the request and response, and on replay returns the record
  instead of calling again.
- **Program-shaped — grants.** JS gets `fetch` only through an allowlisted egress path (an outbound
  Worker when managed, a proxy when self-hosted) with credentials injected server-side. There is no
  replay; the grant list is the audit.

**Two rules, both non-negotiable:**

1. A capability is **named in the manifest**, never a URL the code invents — otherwise the sandbox is a
   proxy for arbitrary egress and the SSRF guard is the only thing left.
2. Every capability call is **recorded**, and replay **never re-issues** it. A capability that cannot
   be recorded cannot be offered to a step.

### 9.4 The `task` step — one shape, `unit` decides the executor

The step is `task`; the unit is inside it. That is the whole extensibility mechanism (it is what Step
Functions gets from `Task.Resource` and Camunda from `taskDefinition.type`).

```json
{ "id": "tier", "task": {
    "unit": "js@1",
    "artifact": "sha256:…",
    "grants": [],
    "limits": { "cpuMs": 2000, "memMb": 64 },
    "result": { "assign": "facts.tier" }
}}
```

Six rules:

1. **`unit` is an allowlist of implemented, versioned values.** Today that is `js@1` and nothing else —
   an unknown unit is a schema error at publish, with a message naming the supported one (epic §3).
   There is no legal-but-rejected value, because that is the "supported wall" this epic exists to
   prevent. The value is versioned so a unit's behaviour can change without changing the documents that
   use it.
2. **The envelope is shared.** `limits`, `result`, `retry` and `catch` mean the same thing for every
   unit — that is what stops error handling and caps from varying by executor.
3. **`grants` names capabilities from the manifest** (§9.3), never a URL the code invents.
4. **The task is a normal step.** `result.assign` writes into `facts`, so the next step can `switch` on
   it; there is no sub-runtime and no second scheduler inside a task.
5. **The record identifies the unit:** `unit` + `artifact_hash` + `runtime_version` (§9.1) — which is
   what makes the host swap a config change.
6. **A new unit is one enum value + one executor + one manifest entry + the §11 tests.** Backward
   compatible: existing documents keep parsing, the runner does not change, and no document migration
   exists to plan.

Two things we deliberately do not copy: **ARNs** (Step Functions lets infrastructure leak into the
tenant's document) and **job-type polling** (Camunda needs external workers; we have a runner). The unit
is a logical name our registry owns.

## 10. What it would cost

| Path | Estimate | What dominates |
|---|---|---|
| **JS unit on workerd** (`js@1`, managed or self-hosted) | **~1 week** | dispatch Worker + R2 fetch + limits (3 d), tests (2 d), per-tenant limits (1–2 d) |
| **Typed SDK surface (§9.2)** | **2–3 days** | `packages/workflow-sdk`: `facts`, `input`, money/date/string helpers, `return` — the read-only surface, versioned, with the publish-time check |
| **Recorded capability, `ctx.call` (§9.3)** | **3–5 days** | host-side execution with the `call` step's guards, request/response in the run record, and the replay-serves-record path |
| **Swappability kit (D9)** | **3–4 days** | record shape, the port, host-parameterized tests, shadow replay, routing flag — paid **once**, not per host |
| compute unit (deferred) | 3–5 days + vendor | bought sandbox wiring (microsandbox/E2B), egress proxy, metering |
| Process/container step | 2–3 weeks | images, pool, egress proxy — and it is *rejected*; do not spend this |
| microVM platform we own | **6–10 weeks + infra** | KVM hosts, guest images, snapshots, networking, egress, metering, on-call — buy instead |
| **Ongoing, all paths** | **the real cost** | runtime CVE response, toolchain per language, and the support load of "why did my step fail" |

Files, if it is built:

```
packages/workflow-sdk/            # the tenant-facing surface (§9.2): typed reads + pure helpers
packages/workers/src/routes/workflow-code.ts   # the host: dispatch, R2 fetch, grants + limits
packages/workers/src/routes/workflow-code.test.ts
packages/server/src/domains/workflows/steps/task.ts   # the `task` step (calls the host)
packages/server/src/domains/workflows/document.ts     # + task schema, unit enum, manifest entry
```

The cost is **not** the reason to defer it; the reason is §12: there is no tenant asking yet, and a
feature nobody uses still has to be patched.

## 11. Acceptance (when it is built)

1. `while(true){}` → the isolate's CPU limit kills it inside 5 s; the run is `failed` with a typed error and the host stays healthy.
2. A 1 GB allocation → heap limit error, host memory flat.
3. **Escape attempts:** no `require`, no `process`, no `fs`, no `fetch` unless granted. `eval`/`Function`
   may exist inside V8 but can only reach the globals we injected — the test asserts that nothing
   outside the authority list (§9.2) is reachable, not that nothing exists.
4. Clock and random are locked (or injected from the run row); two runs over the same `facts` produce
   the same output.
5. Same inputs twice → identical output; a recorded run re-executes after a restart **without
   re-issuing any recorded capability**.
6. Cross-tenant: tenant A's bundle cannot read tenant B's facts (the injected surface is the only path,
   and it is scoped by `org_id` from the run, never from the step's input).
7. Publish: an invalid bundle is rejected with a message naming the closest supported shape — no
   runtime surprise (epic §3).
8. Timeout → the instance is discarded and the pool recycles; no poisoned worker.
9. The manifest stays honest: every unit in `/capabilities` has an executor, and every executor is in
   the manifest (epic §5, item 5).
10. **Every host:** the hash fetched from R2 is verified before execution; a CPU-limit breach surfaces
    as a `failed` step with the platform's error code, not a timeout; and switching host (managed ↔
    self-hosted) produces the same output for a recorded step.

## 12. Triggers to revisit

This RFC stays "priced, not scheduled" until one of these is true:

1. **Three tenant flows in a quarter** are logged against 001 §14 as "none of sub-workflow / loop /
   retry-catch / transform fits; we need code" — the signal the model itself is short, not the
   vocabulary.
2. **A paying tenant requires code and refuses to host an endpoint** — the contract-level trigger 001
   §11 named.
3. **Agents must author executable drafts.** If the next authoring surface is "the model writes the
   logic", JSON + JSONata stops being enough, and an agent-written step is the strongest argument for
   a sandbox that *contains* the model's mistakes.
4. **A compute requirement appears** (data analysis, image/PDF processing, minutes of CPU). That is
   compute, bought — and it does not trigger this RFC; it triggers a different product decision.
5. **workerd + celld ship a supported self-hosting story.** The merge landing is the signal, the §5.4
   spike is the gate: if it passes, self-hosted workerd replaces the managed Worker for tenants whose
   facts may not leave — a deploy target, not a code change. Watch, do not wait.

## 13. Open questions

1. **When does a second unit earn adoption?** Its trigger is a cohort that `js@1` cannot serve and the
   compute unit is the wrong shape for. Nothing is reserved in the meantime: the schema names only what
   runs, so there is nothing to keep in sync and nothing to remove later.
2. **Compile at publish or first run?** Publish keeps the step fast and the failure early, but makes
   publishing slower and adds a build service. Recommend publish, with a hard timeout.
3. **Managed Worker vs self-hosted workerd (D3's two rows).** The tie-breaker is the data class of
   `facts`, and it needs a written answer from whoever owns the privacy policy, not an engineering
   preference. Recommendation: managed first, self-hosted once the merge lands — the same code either
   way.
4. **Does a code step consume the same step budget?** Yes (002 §6, 20 per `advance`), or a loop of code
   steps evades the budget that protects the worker.
5. **Do tenants get the artifact bytes for download?** Transparency argues yes (hash + module); IP
   argues no. Recommend yes — it is the same artefact we executed, and it makes "what ran" checkable.
6. **Is a code step allowed on the inline driver?** Recommend no: inline runs are in the request path,
   and a compile-cache miss or a Worker RTT would blow the latency budget that 001 §6 protects.

---

## Appendix — sources

- An isolate's boundary and its limits: [Cloudflare Workers security model](https://developers.cloudflare.com/workers/reference/security-model/) (assumes attacker-controlled code, locks the clock, documents Spectre defences) and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (128 MB per isolate, CPU 10 ms free / 30 s default / 5 min max, 64 MiB bundle, 1 s startup)
- Firecracker: < 125 ms boot, < 5 MiB overhead, 150 VMs/s/host, 5 devices, jailer: [firecracker-microvm.github.io](https://firecracker-microvm.github.io/)
- Kata vs gVisor boundaries, compatibility, I/O tax, create/restore latencies: [PandaStack comparison](https://www.pandastack.ai/blog/kata-vs-gvisor/); gVisor 10–30 % I/O overhead: [Northflank](https://northflank.com/blog/kata-containers-vs-gvisor)
- Managed microVM pricing: [E2B](https://e2b.dev/pricing) via [repo research, 2026-11-20](../2026-11-20/research/T6-governance-trust.md); Lambda MicroVMs: [AWS](https://aws.amazon.com/lambda/lambda-microvms/); self-hosted OSS microVMs: [microsandbox](https://github.com/microsandbox/microsandbox) (Apache-2.0)
- **Cloudflare/Deno, 2026-10-09:** Deno runtime supported one more year then development ends, Deploy shuts down in six months, JSR continues, `rusty_v8` into workerd: [Deno blog](https://deno.com/blog/cloudflare). workerd + celld merge, self-hosting Workers/Durable Objects, workerd is the production runtime and open source, WfP precedent (Shopify): [Cloudflare blog](https://blog.cloudflare.com/deno-joins-cloudflare). celld, self-hostable Workers/DO implementation, August 2026: [celld.dev](https://celld.dev/). Coverage: [TechCrunch](https://techcrunch.com/2026/10/10/cloudflare-acquires-deno-to-improve-its-workers-programming-model/)
- Workers for Platforms ("a secure hosted sandbox" for customer/AI code, per-customer limits, unlimited Workers): [WfP docs](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/)
- Node permission model (Stability 2) and its 2026 allowlist bypass: [nodejs.org](https://nodejs.org/api/permissions.html), [CVE-2026-58043](https://www.herodevs.com/blog-posts/cve-2026-58043-node-js-permission-model-filesystem-allowlist-bypass)
- vm2 escapes: [CVE-2023-29017](https://www.tenable.com/cve/CVE-2023-29017), [CVE-2026-22709](https://www.bleepingcomputer.com/news/security/critical-sandbox-escape-flaw-discovered-in-popular-vm2-nodejs-library/); n8n code execution outside its task runner (Oct 2026): [VulnCheck](https://www.vulncheck.com/advisories/n8n-before-2.42.6-2.43.3-and-3.0.1-code-execution-outside-task-runner-isolation-via-deprecated-function-nodes)
- `isolated-vm`: maintenance mode, native build, `--no-node-snapshot`: [README](https://github.com/laverdet/isolated-vm)
- Prior art: Shopify Functions — no network by design: [repo note](../2026-09-07/VERTICAL-SERVER-EFFECTS.md)
