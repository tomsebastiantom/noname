import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-01`: `bootstrap.ts` is the god module — it owns every domain's wiring, which is why it grew to 1251 lines and 33 route mounts. The way out is a
 * shrinking ceiling rather than a rewrite: each extraction lowers both numbers, and neither may ever rise. The comment on each constant is the measurement it
 * came from, so a diff that changes one has to justify it.
 */
const BOOTSTRAP = path.resolve(__dirname, "bootstrap.ts");

/**
 * Measured 2026-12-02. Raised from 769 to 771 once, deliberately: SRV-C-04's tenant-slug source is a documents query that the directory store now takes as a
 * required parameter, and composition pays two lines for it even with the factory moved into `routes/tenant-directory.ts`. **It must come back to ≤769 in the
 * commit that removes the last `documents/schema` import (`scope/collections.ts`)** — a ratchet that only ever shrinks needs its exceptions stated where they
 * can be seen, or the number stops meaning anything.
 */
/** Raised 753 -> 765 on 2026-12-05: C1's three read ports + the §10 audit sink are real composition. The extraction owed is `composition/reports.ts`; that commit must return this to <=753. */
/**
 * Raised 765 -> 861 on 2026-12-05: B2's capture composition is real wiring (upload tickets + R2 storage, the integration checkout
 * port, the notifications contact port, the capture block and the settlement subscriber). The extraction owed is
 * `composition/forms.ts`; that commit must return this to <=765 (D-009).
 *
 * Raised 861 -> 886 on 2026-12-05: G1's site-domain composition (the late-bound siteDomain holder, the tenant-directory store,
 * the site-domain service and its four deps). The extraction owed is `composition/tenant.ts`; that commit must return this
 * to <=861 (D-012).
 *
 * Raised 886 -> 891 on 2026-12-05: F1's four apply dependencies (content, runtime, audiences, documentAccess) inside
 * createAgentDomain. Folded into the same composition-extraction debt (D-012); the target remains <=861.
 *
 * Raised 891 -> 948 on 2026-12-05: the L11 preview composition (comment store, trace, late-bound promote audit) and the
 * L12 MCP mount + shared capability audit. Both are real composition; the extraction owed stays D-012
 * (`composition/tenant.ts` plus the preview/MCP blocks), target <=861.
 * Measured 950 after the formatter; the same D-012 extraction returns it to <=861.
 *
 * Raised 950 -> 961 on 2026-12-05: B4's AI authoring mount plus its checkout-availability capability probe. Folded
 * into the same extraction debt (D-012); target remains <=861.
 * Raised 961 -> 965 on 2026-12-05: the bulk-submission audit sink (B3 residual). Same extraction debt.
 *
 * Raised 965 -> 980 on 2026-12-08: A3's scoped workflow token composition (the token service over the documents row
 * store, plus the evidence audit sink for mint/revoke). Real wiring, not a route: the token routes were 503 without it.
 * Raised 987 -> 1006 on 2026-12-08: A5b's shadow composition — the flag, its two store factories and the definition
 * reader have to be built before the workflows domain exists, so they cannot live in `src/runtime-estate.ts` alone.
 * Extraction owed: a `composition/runtime.ts` that returns shadow + aggregate deps; that commit returns this to <=987.
 * **Lowered 1006 -> 992 on 2026-12-08 (L31 round 2): the owed extraction landed** — `composition/runtime.ts` owns the
 * cutover's wiring (one workflow store, the pinned map that answers the transition and start pins, the document computer, the
 * retirement blast radius). Measured at 992 by `text.split("\n").length` on the commit that landed it.
 * **The 987 the A5b raise promised was missed by 5 lines**, stated rather than re-promised: the block that remains is the
 * composition call plus its data flow, and the reduce-workflows-domain extraction (987's owner) is still open — that commit
 * returns this to <=980.
 *
 * Round 3 re-measured after the review's fixes (the start pin and the blast radius left `bootstrap.ts` unchanged; they are in
 * `composition/runtime.ts` and passed in): still 992.
 *
 * **Lowered 992 -> 985 on 2026-12-12 (L62, BUG-ADMIN-1):** the boot cache warms moved to `composition/boot-warm.ts`
 * (edge JWKS + the ZITADEL management token, both fire-and-forget). The extraction is what made room for warming the
 * management token at boot without raising this ceiling — a boot step is composition, not a line in the root.
 * Measured with `text.split("\n").length` on the commit that landed it.
 */
const MAX_LINES = 985;

/**
 * Measured 2026-12-02. Raised from 752 to 753 once, deliberately: `SRV-C-08` stage 3 makes the composition root build the documents content-scope adapter
 * (`createAuthDomain` takes the port instead of constructing it), which costs exactly one line here and removes a domain→adapter dependency. **It must come back to
 * ≤752 in the commit that extracts the auth wiring into its own route module**, the same way the previous raise is tied to its removal commit.
 */

/**
 * Measured 2026-12-02: two mounts moved to `routes/platform-audit.ts` from 33.
 * Raised 13 → 14 on 2026-12-05, deliberately: the release control plane's HTTP surface (`/api/releases`) was **never
 * mounted**, so every route in `releaseRouteTable` — including the E1 gate decision — answered 404 (D-006). This is
 * a missing mount, not new surface; the handler set already existed and is platform-permission gated.
 * Raised 14 → 15 on 2026-12-05: the MCP endpoint (`/api/mcp`, F3) is a genuinely new transport over the existing
 * capability handlers — one mount, no second tool catalogue.
 * Raised 15 → 16 on 2026-12-05: the AI authoring surface (`/api/ai`, B4) — one mount over the pipeline.
 */
const MAX_ROUTE_MOUNTS = 16;

describe("bootstrap is shrinking, not growing", () => {
  const text = fs.readFileSync(BOOTSTRAP, "utf8");

  it("does not grow past its measured length", () => {
    expect(text.split("\n").length).toBeLessThanOrEqual(MAX_LINES);
  });

  it("does not grow past its measured route mounts", () => {
    const mounts = (text.match(/app\.route\(/g) ?? []).length;
    expect(mounts).toBeLessThanOrEqual(MAX_ROUTE_MOUNTS);
  });
});
