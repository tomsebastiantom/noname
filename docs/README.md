# Documentation

Design records, RFCs, audits and market notes, written once and kept as written.
This file is a router: each month's entries live in that month's index file, so this file
only changes when a month starts or the orientation below changes.

## Start here

> **Evidence index:** [RESEARCH-INDEX.md](RESEARCH-INDEX.md) — all 24 research tracks grouped by question (buyers, competitors, funding, platforms, synthesis), with the seven things that are still unverified.

- [WHAT-ARE-WE](2026-11-23/WHAT-ARE-WE.md) — what the product is, on one page, so it stops moving.
- [BUILD-STATUS](2026-11-26/BUILD-STATUS.md) — **what is built vs only written**, with a code anchor per RFC; the register to check before planning or building.
- [Repository audit](2026-11-26/code-audit/README.md) — **every package reviewed for architecture, code smells, DDD and scale** (190 findings → 12 root causes, 37 S1, no code changed); start with its [executive summary](2026-11-26/code-audit/00-EXECUTIVE-SUMMARY.md), then the [plan](2026-11-26/code-audit/06-REMEDIATION-PLAN.md).
- [DECISIONS-AND-SCOPE](2026-11-21/DECISIONS-AND-SCOPE.md) — the standing decisions and their triggers.
- [PLATFORM-PLAY](2026-11-21/PLATFORM-PLAY.md) — what we sell, to whom, at what price.
- [RFC-WORKFLOW-001](2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) — the execution model for long-running processes.
- [RFC-REPORTS-001](2026-11-25/RFC-REPORTS-001-EXPORTS-AND-LINKS.md) — exports, stored files and signed links.
- [RFC-COMMS-000](2026-11-23/RFC-COMMS-000-PROGRAM.md) and [RFC-FORM-000](2026-11-23/RFC-FORM-000-PROGRAM.md) — the two active program series.

## Index by month

| Month | Entries | Index |
|---|---|---|
| 2026-12 | 1 | [README-2026-12.md](README-2026-12.md) |
| 2026-11 | 80 | [README-2026-11.md](README-2026-11.md) |
| 2026-10 | 15 | [README-2026-10.md](README-2026-10.md) |
| 2026-09 | 8 | [README-2026-09.md](README-2026-09.md) |
| 2026-08 | 1 | [README-2026-08.md](README-2026-08.md) |

## Curated sets

Selections kept together because they read as a set. They are not duplicated in the month indexes.

### Incident & Fix Reports
- **[2026-08-23/EDGE-STOREFRONT-FIXES.md](2026-08-23/EDGE-STOREFRONT-FIXES.md)** — Why all anonymous storefront edge calls 400'd (unsigned internal HMAC call), the half-finished flags SSE ticket migration, and the new public `GET /api/flags/public` metadata endpoint (Flagsmith/Unleash pattern).
- **[2026-08-23/SHARED-SECRET-STRATEGY.md](2026-08-23/SHARED-SECRET-STRATEGY.md)** — Research + recommended approach for keeping `WORKER_SERVER_SECRET` in sync between edge and server (canonical shared env file + sync/check scripts; OSS comparison). Fix later.


### Commerce Build-Out (2026-08-22 Research Set)
- **[2026-08-22/COMMERCE_ENGINE_GAP_ANALYSIS.md](2026-08-22/COMMERCE_ENGINE_GAP_ANALYSIS.md)** — What's left to build: full feature matrix vs. Shopify/WooCommerce/commercetools/Medusa/Saleor/Vendure, server commerce domain spec, product/order schemas, priority order.
- **[2026-08-22/COMPONENT_CATALOG_REQUIREMENTS.md](2026-08-22/COMPONENT_CATALOG_REQUIREMENTS.md)** — Complete spec for all ~15 commerce components (props schemas, actions, edit metadata, AI prompt context).
- **[2026-08-22/CURRENT-UX-AUDIT.md](2026-08-22/CURRENT-UX-AUDIT.md)** — What a visitor actually sees on the live stack today (inspected via API): demo page only, commerce extension not yet enabled; post-build acceptance walk.
- **[2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md](2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md)** — Each differentiator as a concrete visitor scenario + competitor contrast + schema sketch, plus parity floor and proof checklist.
- **[2026-08-22/AI-AGENTIC-COMMERCE-FUTURE.md](2026-08-22/AI-AGENTIC-COMMERCE-FUTURE.md)** — Future plans: ACP/UCP/AP2 agentic commerce protocols, Shopify/Amazon/Google moves, agent-staff roadmap phases B–E, model strategy and cost discipline.


### Architecture & Technical
- **[2026-05-23/TECH.md](2026-05-23/TECH.md)** — Technical architecture (updated to reflect inline editor)
- **[2026-05-23/STACK.md](2026-05-23/STACK.md)** — Complete technology stack reference
- **[2026-07-04/ARCHITECTURE_DECISIONS.md](2026-07-04/ARCHITECTURE_DECISIONS.md)** — Key architecture decisions with rationale


### Product & Roadmap
- **[2026-05-23/OVERVIEW.md](2026-05-23/OVERVIEW.md)** — Platform overview and user journeys
- **[2026-05-23/PRODUCT.md](2026-05-23/PRODUCT.md)** — Product principles, positioning, feature set
- **[2026-05-23/ROADMAP.md](2026-05-23/ROADMAP.md)** — Development roadmap (updated with actual status)
- **[2026-07-11/VISUAL_EDITOR.md](2026-07-11/VISUAL_EDITOR.md)** — Inline visual editor design spec


### Other
- **[2026-05-23/DIFFERENTIATION.md](2026-05-23/DIFFERENTIATION.md)** — Competitive differentiation
- **[2026-05-23/FINDINGS.md](2026-05-23/FINDINGS.md)** — Research findings
- **[2026-05-23/POSITIONING.md](2026-05-23/POSITIONING.md)** — Market positioning
- **[2026-05-23/STRESS_TEST.md](2026-05-23/STRESS_TEST.md)** — Stress testing approach

## Related

- **[Noname documentation site](../apps/docs/)** — New Docusaurus + Diátaxis documentation app. Run `pnpm docs:dev` from the repository root.

## Archive

- **[archive/2026-05-23/](archive/2026-05-23/)** — Original 2026-05-23 docs (updated with inline editor corrections)
- **[product/](product/)** — Additional product docs

---

> **Important**: Older roadmap and status documents are historical. The 2026-09-14 code-audited roadmap is now authoritative for current implementation status and next work.
>
> Dated 2026-05 through 2026-08 design notes are historical snapshots, not active API contracts. For current audience, experience, flag, and analytics behavior, use the 2026-09-26 implementation plan and the current code.

## Convention

- **Before building from a document, read its status header — not its title.** A header is a claim; the register
  is the check. [`2026-11-26/BUILD-STATUS.md`](2026-11-26/BUILD-STATUS.md) says which RFCs are built, partial or
  spec-only, with a code anchor per row. If a document has no row there, verify its claims yourself and add one.
- A **superseded** document gets a two-line banner at its top naming the replacement, and stays in place. Example:
  [`2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md`](2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md), whose `segments`
  primitive no longer exists.
- When code ships, change the RFC's status header **and** its `BUILD-STATUS` row in the same commit.
- A new document gets **one bullet** in the current month's index, at the top.
- A new month starts a new README-YYYY-MM.md and one row in the table above.
- The root file changes only when a month starts or the orientation list changes.
- Entry text is the summary; never move or reword an existing entry while filing it.
