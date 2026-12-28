# Live walk queue and evidence

Generated from the host control state by `bun run env walk ...` on 2026-12-28; do not hand-edit the
table. The shared date is America/New_York. A walk is only **passed** when the environment lease holder ran it
from the merged `main` SHA with writers stopped and recorded the evidence. Fresh reset is explicit: request it
only when the claim needs it, and record whether it actually ran.

| ID | Date | Completed | Row | What the walk proves | Surface | Needs | Fresh reset | Status | Requested by | Performer / session | Stack SHA · gen | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| W-20261228-001 | 2026-12-28 | 2026-12-28 | RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT | Phase 1 cutover: platform-org admin.sidebar/admin.profile render from manifest.navigation; no Account group in sidebar, My account once in profile, both account URLs resolve, platform console omits tenant actions; commerce Orders link appears/disappears with extension+permission; admin label packs translate by node id and cannot resurrect pruned nodes; route manager has no nav fields; fresh reset+seed recreates navigation_menu; manifest fails closed on malformed trees. | admin navigation: shell, routes, seeding, label packs | fresh reset+seed; merged main; DSH sidebar browser | needed → actual | passed | lead/2026-12-26-admin-ux-rollout | lead/2026-12-26-admin-ux-rollout · WS-20261228-001 · tab DSH sidebar | d44dea80 · gen 7 | docs/2026-12-28/WALK-L142-NAVIGATION-RFC.md |
| W-20261228-002 | 2026-12-28 | — | UX-GEN-18,UX-AGENT-01,UX-AGENT-02 | Needs review entry in top bar and Agents landing (actionable count only, review route from manifest.routes, no sidebar/navigation node); two-pane queue with three sections, preview/diff/provenance, permission-gated Approve/Apply and review-gated Request changes; bell/personal inbox unchanged. | admin shell top bar / Agents landing / review queue | fresh reset+seed; review-request fixtures; merged main; DSH sidebar | needed → pending | requested | lead/2026-12-26-admin-ux-rollout | — | — | — |
