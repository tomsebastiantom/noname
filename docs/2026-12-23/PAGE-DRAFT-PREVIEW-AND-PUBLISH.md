# Page draft preview and one-action publish

**Date:** 2026-12-23 · **Status:** building (unit/integration gates green; live verification pending)
**Lane:** L87 · **Branch:** `lane/L87` @ `b28b0a26` (rebased on the merged layout-contract + route-preview work)

## Context

A `site_builder` run proposed a layout draft and a content draft. Applying those drafts wrote draft
documents; publishing them and creating a route were three separate human actions in three different
places. The route form only accepted already-published layouts, so the flow could not be completed from
the run and a user could see drafts but not a page.

The target flow is page-centric: ask for the page address once, keep the page invisible until publish,
let the creator preview it, then publish the whole page with one action.

## Decisions

1. **The deterministic address is chosen at creation.** The create composer owns a `Page address` field
   for `site_builder`; it is pre-filled by a tested pure helper from the prompt or subject
   (`page-address-suggestion.ts`), editable, normalized on blur, and checked for live conflicts through
   the existing route resolver. The tenant default locale is shown; no locale or content-type question
   is asked. The user's confirmed `{ path, locale }` is stored on the run input as `pageAddress`. No
   schema migration: the run's applied layout/content drafts plus that input are the page draft.
   - Options: AI-generated slug; deterministic extraction; user types only. Chosen: deterministic
     extraction + manual accept/edit. OSS precedent: WordPress/Payload put the slug beside the page and
     leave it editable; URL identity stays deterministic.
   - Rollback: remove the composer field/action parameter; the run input key is ignored.

2. **The page draft is a signed preview context, not a public route.** Preview mints the existing
   HttpOnly preview session with a new optional `pageDraft = { path, layoutRef, contentRef }`. It requires
   `content:draft_write` (existing mint permission) and `layout:draft_write`. The edge applies it only when
   the signed session's path matches the requested URL; it then resolves the applied layout row from the
   live environment and reads content with `source: "draft"` (including when the toolbar changes another
   preview axis). A public request without the cookie resolves only a published route. The creator's
   Preview button opens the intended path with `?edit=true` using the existing visual editor; the editor
   toolbar's Open preview also works read-only because the path match does not require edit mode.
   - Options: a draft route row; snapshot/preview-environment rows; public query parameters; a new
     admin-only renderer. Chosen: signed cookie context. It reuses the repo's preview-cookie primitive
     (Sanity Presentation / Payload draft-preview precedent) and needs no new route table or public
     resolution rule.
   - Security: the pageDraft is signed, never read from a query parameter; the mint rechecks the draft
     permission; the edge only matches the exact path; the public route does not exist until publish.
   - Rollback: ignore/remove `pageDraft` from the session; normal preview axes still work.

3. **Publish is one human-gated page action that creates the route last.**
   `POST /api/agents/runs/:runId/publish-page` requires the review gate, `page:draft_write`,
   `layout:publish` and, when a content draft is present, `content:publish`. It reads the run's applied
   layout/content drafts, canonicalizes the planned address, verifies the locale is enabled and no live
   route owns the address (preflight before any write), publishes the layout, publishes the content
   locale, then creates the route. The returned DTO names the route and the two published artifacts. The
   route is the only public visibility switch; a failure after layout/content publish leaves the public
   address unrouted.
   - Options: independent publish buttons; a draft-route row; agent auto-publish. Chosen: the human
     review route with one action. The agent remains propose-only and its catalogue has no publish tool.
   - Rollback: remove the route and the new action; layout/content publish endpoints remain usable
     individually. No stored schema change.

4. **The run surface projects its own readiness.** The grouped review DTO now carries `appliedRef` on
   each draft plus `canPreviewPage` and `canPublishPage`; the server computes both with the same draft
   selection and permission rules. The run workspace shows a Page card: address, language, what will go
   live, draft states, Preview, Publish page, and a View live page link when the public route already
   points at this layout. A successful publish refreshes the run and rechecks the route.

## Public shapes changed

- `agentRouteTable.publishPage` (`POST /api/agents/runs/:runId/publish-page`,
  `agentPagePublishResultSchema`), `agentPageAddressSchema`, `agentRunReviewDtoSchema` (`appliedRef`,
  `canPublishPage`, `canPreviewPage`), and `previewSessionInputSchema` / `previewSessionStateSchema`
  (`pageDraft`).
- `AgentRunWorkspace` and `AgentCreateComposer` catalogue props got their new flat labels; the existing
  platform-owned seed panels must be republished for the live deployment (seeding is non-destructive).

## Residuals / follow-ups

- The publisher handles a page run's applied layout (create) and one optional content draft; replacing an
  existing route and multi-locale page variants remain explicit follow-up work.
- The browser blocks platform-reserved addresses; the publisher canonicalizes and checks live conflicts
  at publish time, while platform-reserved-prefix refusal on the server remains a route-domain follow-up
  (shared with the existing route API).
- A failed publish after layout/content publication can leave those artifacts published without a route;
  retrying the page action is safe for the public address but may create another layout version. A
  transactional multi-document publish is a follow-up if the domain gains one.
- The preview cookie carries the draft context for its normal one-hour TTL; no share link is offered for
  a draft page preview.
