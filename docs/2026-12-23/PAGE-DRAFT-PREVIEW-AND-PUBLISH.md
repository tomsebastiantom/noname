# Page draft preview and one-action publish

**Date:** 2026-12-23 · **Status:** L87 and its P2 follow-up are merged into main at `ce84af17` on top of
the L85 merge (`54f2d98f`). The focused integration gates and typechecks are green; full `pnpm test` is
intentionally skipped at the owner's request; the combined live walk was **executed 2026-12-24** (results,
findings F1-F5 and unverified items in `docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md`; evidence in
`docs/2026-12-23/walk-evidence-l87/`). **Findings D-027–D-030 and F5 were fixed afterwards** in `bf25d6e0` +
`e0a0794c` and re-verified live/unit (above doc's "Fix and re-verification" section; evidence in
`docs/2026-12-23/walk-evidence-l87-fixes/`). D-029 keeps the built-in Page content type removed (`a8df0f02`):
`site_builder` now proposes layout-only with a reason when no registered type fits, and uses a tenant-registered
`page` type when one exists; `generateContentDraft` refuses unregistered types before generating. D-030's
`pageLiveDescription` needs `pnpm seed:admin-registry` on existing tenants to republish the `admin_agents_run`
panel (verified: revision 4).
**Lane:** L87 · **Branch:** merged into `main` (`lane/L87`, `lane/L87-p2`)

## Context

A `site_builder` run proposed a layout draft and a content draft. Applying those drafts wrote draft
documents; publishing them and creating a route were three separate human actions in three different
places. The route form only accepted already-published layouts, so the flow could not be completed from
the run and a user could see drafts but not a page.

The target flow is page-centric: ask for the page address once, keep the page invisible until publish,
let the creator preview it, then publish the whole page with one action.

Review round 2 added the missing authority boundaries: the address is now canonicalized and preflighted
at run creation as well as at publish, publication is create-only, the content draft locale must match the
planned address, and preview mints are authorized against the run (starter or reviewer) with the server
resolving the applied refs.

## Decisions

1. **The deterministic address is chosen at creation.** The create composer owns a `Page address` field
   for `site_builder`; it is pre-filled by a tested pure helper from the prompt or subject
   (`page-address-suggestion.ts`), editable, normalized on blur, and checked for live conflicts through
   the existing route resolver. The tenant default locale is shown; no locale or content-type question is
   asked. The confirmed `{ path, locale }` is stored on the run input as `pageAddress`. No schema
   migration: the run's applied layout/content drafts plus that input are the page draft.
   - Server authority: task creation passes a supplied `pageAddress` through the page publisher's
     address preflight before storing it. It canonicalizes the path/locale, rejects platform-reserved
     paths (`/admin`, `/api` and layout-catalogue paths such as `/login` or `/account/security`), rejects
     a disabled locale, and refuses an exact-locale live-route conflict. A new-page `site_builder` run
     must carry `pageAddress` at creation; targeted editor/update runs remain address-free and cannot use
     the page publish flow. The canonical locale is also stored as `targetLocale` for the agent prompt.
   - Options: AI-generated slug; deterministic extraction; user types only. Chosen: deterministic
     extraction + manual accept/edit. OSS precedent: WordPress/Payload put the slug beside the page and
     leave it editable; URL identity stays deterministic.
   - Rollback: remove the composer field/action parameter; the run input key is ignored.

2. **The page draft is a run-resolved signed preview context, not a public route.**
   A preview session mint with `pageDraft` requires `content:draft_write` and `layout:draft_write` and is
   authorized by the agent domain: the caller must be the run's starter or a reviewer, and the page
   publisher resolves the planned path/locale and applied `layoutRef`/`contentRef` from the run itself.
   The client's page-draft refs are never signed. The signed cookie carries
   `{ runId, path, locale, layoutRef, contentRef }`; the edge applies it only when the request path **and
   locale** match, resolving the applied layout row from the live environment and reading content with
   `source: "draft"` only when that page draft supplied the content reference. If the layout has its own
   published content, a layout-only page preview keeps that content live. Public requests without the
   cookie resolve only a published route. The editor toolbar preserves the page draft (including its
   runId) across axis changes, and the mint re-authorizes the run each time.
   - Options: a draft route row; snapshot/preview-environment rows; public query parameters; a new
     admin-only renderer. Chosen: signed cookie context. It reuses the repo's preview-cookie primitive
     (Sanity Presentation / Payload draft-preview precedent) and needs no new route table or public
     resolution rule.
   - Security: the pageDraft is signed, never read from a public request query; the mint rechecks the run
     relationship, draft permission and applied refs; the edge matches path + locale; the public route
     does not exist until publish.
   - Rollback: ignore/remove `pageDraft` from the session; normal preview axes still work.

3. **Publish is one human-gated page action that creates the route last.**
   `POST /api/agents/runs/:runId/publish-page` requires the review gate, `page:draft_write`,
   `layout:publish` and, when a content draft is present, `content:publish`. It reads the run's applied
   layout/content **create** drafts (update drafts are refused), canonicalizes the planned address,
   verifies the locale is enabled, the content draft's locale matches the planned page locale, and no live
   route owns the address at that exact locale (preflight before any write). It publishes the layout,
   publishes the content locale, then creates the route. The returned DTO names the route and the two
   published artifacts. The route is the only public visibility switch; a failure after layout/content
   publish leaves the public address unrouted.
   - Options: independent publish buttons; a draft-route row; agent auto-publish. Chosen: the human review
     route with one action. The agent remains propose-only and its catalogue has no publish tool.
   - Rollback: remove the route and the new action; layout/content publish endpoints remain usable
     individually. No stored schema change.

4. **The run surface projects its own readiness.** The grouped review DTO now carries `appliedRef` on
   each draft plus `canPreviewPage` and `canPublishPage`; the server computes both with the same draft
   selection/permission rules. The run workspace shows a Page card: address, language, what will go live,
   draft states, Preview, Publish page, and a View live page link when the public route already points at
   this layout. A successful publish refreshes the run and rechecks the route.

## Public shapes changed

- `agentRouteTable.publishPage` (`POST /api/agents/runs/:runId/publish-page`,
  `agentPagePublishResultSchema`), `agentPageAddressSchema`, `agentRunReviewDtoSchema` (`appliedRef`,
  `canPublishPage`, `canPreviewPage`), and `previewSessionInputSchema` / `previewSessionStateSchema`
  (`pageDraft`, now with `runId` and `locale`).
- `AgentRunWorkspace` and `AgentCreateComposer` catalogue props got their new flat labels; the existing
  platform-owned seed panels must be republished for the live deployment (seeding is non-destructive).

## Residuals / follow-ups

- The page flow publishes one newly created layout and at most one newly created content entry; replacing
  an existing route or editing an existing public layout through this flow is a separate update flow.
  Update drafts are refused by the publisher, preview authorizer and readiness projection.
- The publisher relies on the global publish permission plus the review gate; it does not call the
  document-level Keto publish guard that the human publish routes use.
- A failed publish after layout/content publication can leave those artifacts published without a route;
  retry is safe for the public address but may create another layout version. A transactional multi-document
  publish is a follow-up if the domain gains one.
- The preview cookie carries the run-scoped draft for its normal one-hour TTL; the cookie itself is not
  re-authorized on every page request. Axis changes re-mint and re-authorize through the run. No share
  link is offered for a draft page preview.
- The composer asks only for the address; the page's locale remains the tenant default, with no locale
  picker yet. The address locale is now projected to the agent as `targetLocale` and the locale is
  validated at creation and publish.
- The new-page address gate runs on the HTTP new-page path (including validating a targeted layout for
  the editor exemption); workflow-child `site_builder` creation is not yet address-invariant, though such
  a child still cannot preview or publish without an address.
- `runId` is carried in the otherwise generic preview session contract because a page-draft preview is a
  run-scoped proof; this is a deliberate contract choice.
- The two seeded admin panels were republished after the merge (revision 4 each); on the fresh reset + seed
  of the 2026-12-24 walk they were current at version 1 from `seed:admin-registry`. The browser live walk
  was executed 2026-12-24: composer, propose-only run, apply, private preview, one-action publish,
  duplicate/conflict and cleanup all behaved as designed; findings F1-F5 (D-027-D-030) are recorded in
  `docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md` and remain open (walk-only; not fixed).
