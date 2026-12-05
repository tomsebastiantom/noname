# 2026-11-28 — the audit register folder (CLOSED)

**Everything in this folder is historical.** The code-quality audit programme closed on 2026-12-04 at
**187 FIXED / 1 PARTIAL / 2 SKIPPED / 0 OPEN**. Do not pick work from the register, the queue or the handoffs.

- Why it closed, the three non-FIXED rows and the rules: **[docs/AUDITS-CLOSED.md](../AUDITS-CLOSED.md)**
- Current backlog: **[docs/2026-12-04/RFC-BACKLOG-VERIFIED.md](../2026-12-04/RFC-BACKLOG-VERIFIED.md)**
- Current sequencing: **[docs/2026-12-04/LANE-PLAN.md](../2026-12-04/LANE-PLAN.md)**

| File | What it is now |
|---|---|
| `AUDIT-STATUS.json` | the frozen 190-row register, kept for provenance (a test pins the row count) |
| `WORK-QUEUE.md` | generated from the register; **closed**, not a queue |
| `FINDINGS-STATUS.md` | the old status table; superseded by the closure counts |
| `HANDOFF.md` | the session handoff that told an agent to read the register first; superseded |
| `PROGRESS.md`, `SESSION-REPORT.md` | running records of the closed remediation |
| `PLAN-DECIDED-WORK.md` | the plan for the last audit decisions; the decisions landed |
| `OWNER-DECISIONS.md` | decisions stay binding where they are policy; the *work* is closed |

Design documents that happen to live here — `BOOTSTRAP-AND-MANIFEST.md`, `RELEASE-POINTER-OWNERSHIP.md`,
`OPS-TOOLING.md`, `OPS-EVIDENCE-IMMUTABILITY.md`, `RFC-EXTENSION-HOST.md`, `RFC-KERNEL-BOUNDARY.md`,
`RFC-VERTICAL-PERMISSIONS.md`, `ADR-EVAL-WORKLOAD-IDENTITY.md` — are **not** audit backlog. They describe
decisions or procedures that may still be current; check the tree before relying on one.
