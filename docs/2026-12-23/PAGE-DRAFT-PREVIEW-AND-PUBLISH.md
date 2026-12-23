# Page draft preview and one-action publish

**Date:** 2026-12-23 · **Status:** merged into main at `2ef50f5e`; review rounds clean (no P0/P1); focused
gates and workspace typecheck green; full `pnpm test` intentionally skipped at the owner's request; the
combined live walk is deferred and planned in `docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md`
**Lane:** L87 · **Branch:** `lane/L87` (rebased onto the merged layout-contract + route-preview work)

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
     paths (`/admin`, `/api`, `/account` and layout-catalogue paths such as `/login`), rejects a disabled
     locale, and refuses an exact-locale live-route conflict. A page run without an address still cannot
     publish; editor/update runs that do not start a page do not need one.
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
- A new-page `site_builder` run created through an API without a page address can still run and propose
  drafts, but it cannot use the page flow. Editor/update runs that target an existing layout are
  intentionally address-free; moving the address requirement into an earlier run gate (and a way to add
  it before apply) is follow-up work.
- Readiness cannot resolve a content draft that omits its locale to the tenant default, so a multi-locale
  run with a non-default page address can show both buttons enabled and then fail the publisher's locale
  check. The publisher remains safe and rejects before writes.
- The fixed page locale is not passed to the site-builder prompt; a prompt that explicitly asks for
  another language can produce a content draft whose locale the publisher then refuses. The composer
  records the tenant default and has no locale picker yet.
- Page previews minted with an additional preview-environment/snapshot axis can still hand that snapshot
  to the content merge; the run workspace mints live/null and the edge keeps the layout on its live row.
- Preview mint does not reconcile a separate session locale with the signed page draft locale; the edge
  requires an exact match, so an API caller that asks for another locale gets a non-draft result.
- The publisher relies on the global publish permission plus the review gate; it does not call the
  document-level Keto publish guard that the human publish routes use.
- The browser and the address preflight block platform-reserved paths for a page. The general route API
  still does not own a reserved-prefix rule; moving the rule into route creation would protect non-agent
  callers too.
- A failed publish after layout/content publication can leave those artifacts published without a route;
  retry is safe for the public address but may create another layout version. A transactional multi-document
  publish is a follow-up if the domain gains one.
- The draft listing used by review, preview and publish is the first 100 drafts of the run; a run with more
  than 100 drafts could hide an extra page draft from the selection guard.
- The preview cookie carries the run-scoped draft for its normal one-hour TTL; the cookie itself is not
  re-authorized on every page request. Axis changes re-mint and re-authorize through the run. No share
  link is offered for a draft page preview.
- The two seeded admin panels were republished after the merge (revision 4 each), but the browser live
  walk is deferred by the owner to the combined walk after L85/other routing work and a stack rebuild.
  The scenario plan and evidence checklist are in `docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md`.
