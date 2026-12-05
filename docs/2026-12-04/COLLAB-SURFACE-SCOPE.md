# Collab is opt-in by surface (2026-12-04)

**Status:** decided and implemented. Supersedes the implicit rule in
[COLLAB-FEATURE-INVENTORY.md:137](../2026-08-06/COLLAB-FEATURE-INVENTORY.md), which recorded `contentDocumentId`
being passed "for collab room name" without saying which surfaces should do it.

## The rule

A rich-text field opens a collaboration room **only when the surface rendering it asks for one**:

```
shouldEnableCollab({ collab, contentDocumentId, fieldKey })
  = collab === true
    && contentDocumentId.trim() !== ""
    && fieldKey.trim() !== ""
```

`collab` is an explicit prop. The **visual editor** passes it (`editor/components/panel/PropsPanel.tsx`). The **admin
content forms** do not — they are single-editor surfaces, and they now render the solo editor with no ticket mint and no
WebSocket.

## Why

The previous gate was `Boolean(contentDocumentId && fieldKey)`: *"the field knows its address"*. That is a property of the
field, not an intention of the surface, so every place that rendered an editable rich-text field opened a room and minted
a ticket — including admin content entry forms where nobody collaborates.

Observed symptoms, in the order they were found:

1. **A storm of WebSocket upgrades in the edge log.** Dozens of `GET /api/collab/richtext/ws/… 101 Switching Protocols`
   within milliseconds, repeating while an admin page was open — one room per collab-enabled field, re-opened on every
   mount and every tab switch.
2. **Load on the edge that had nothing to do with collaboration.** Each of those was an upgrade the edge had to proxy to
   the API, plus a ticket mint per mount.
3. **The user-visible symptom:** in the admin panel, switching tabs appeared to "open" things — work happening that the
   surface never asked for.

## What this is not

It is **not** a claim that collab caused the `wrangler`/`workerd` crash seen on 2026-12-04 (`Exit status 1` after a
`workers-sdk` error banner, earlier in the same session a `kj::Exception … SQLITE_BUSY`). That class of failure is in
Miniflare's local Durable-Object SQLite state, and it is reproduced by two `wrangler dev` instances sharing
`.wrangler/state`. The scope defect above is **ours**; the crash is the tool's. Reducing connection churn is still the
right thing to do, but the crash's cause is not being relabelled as ours.

A first attempt at this fix added a guard that destroyed a provider created after effect cancellation. Review showed the
guard was **unreachable** — the only `await` in that effect is the ticket mint, and everything after it runs
synchronously, so `cancelled` cannot flip between the existing check and the provider's construction. It was deleted
rather than kept as defensive-looking dead code.

## How to keep it right

`should-enable-collab.test.ts` pins both directions: no `collab` means no room even for a fully addressable field, and a
blank `contentDocumentId`/`fieldKey` keeps it off. A new collaborative surface should pass `collab` deliberately; every
other surface gets the solo editor by default.
