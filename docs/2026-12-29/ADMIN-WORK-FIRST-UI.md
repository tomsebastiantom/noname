# Admin work-first UI — decision record

**Date:** 2026-12-29
**Owner decision:** approved the work-first first build, excluding a merged org-wide action-approvals inbox and website import.

## Problem

The Dashboard and Agents surfaces mix three different jobs: starting an AI run, administering a registered worker, and deciding a human approval. The same vocabulary made `Create with AI`, `Needs review` and `per-agent policy` read as agent lifecycle when they meant a run or draft queue. Policy also named a per-agent-type action ceiling. A review queue URL existed without a menu item, while the Agents landing carried redundant counts and an operationally different kill-switch table.

## Chosen shape

- **Dashboard:** a `Start` card with the one current job (`Build a landing page`) and a `Waiting on you` list. The Start card carries no agent identity or authority paragraph; the composer shows authority. Draft changes link to `Draft reviews`; runs waiting for approval link to the run-history filter.
- **Composer preset:** the hardcoded yoga-studio prompt shortcut is removed from the Start deep link and the composer; the person describes their own page. The composer still shows authority and the start controls.
- **AI navigation:** `Create`, `Draft reviews`, `Agents`, `AI & LLM`.
- **Agents tabs:** URL-backed `Agents | Run limits | Access | Run history`.
  - `Run limits` names the actual scope: one action ceiling per agent type, inherited from the shipped default unless overridden.
  - Stop controls move out of policy: tenant-wide `Stop all runs` in the Agents header and per-agent stop actions in the registry.
  - Access moves out of the registration card.
  - Run history moves out of the registration card and supports `?status=awaiting_approval` as a read-only finder.
- **Tab permission honesty:** Access requires content-draft access plus scope/auth management because folder listing needs that read; Run history requires content-draft access because the run read does. The wrapper stays structural and each tab keeps its own route rule.
- **No merged action-approvals inbox.** Action approvals remain inside the run, where the grouped calls, arguments and target are visible. The owner explicitly deferred a cross-run inbox.
- **No website import yet.** It is added only after content/structure import, ownership confirmation, connected source, comparison with the original, partial-import reporting and draft review work end to end.
- **No legacy type in new agents.** New registrations choose a real agent type. The untyped/legacy option is removed from the form and not offered by the server for new registrations.

## Alternatives

| Option | Why not |
|---|---|
| Repair labels only | Leaves the two work layers and duplicated routes/counts intact |
| Agent-fleet operations dashboard | Wrong audience for the current admin; preserves jargon and machinery-first order |
| Org-wide action approvals inbox in first build | Needs a new cross-run approval-request read, permission/grouping rules and count freshness; decisions still require the run. Deferred at owner request |
| Import a website now | Backend migration agent exists, but the connected source, ownership confirmation and real import fidelity are not shipped end to end |

## Precedent

The analysis round compared Microsoft Copilot Studio's Build/Preview/Evaluate/Monitor separation, OpenAI's separation of human review from guardrails, Gemini Enterprise's scoped suspension, LangSmith's separation of run history and evaluation, and Lovable/Replit's dedicated import-a-website starter. The relevant rule is one noun/control per job; the specific vendor layouts are not copied.
