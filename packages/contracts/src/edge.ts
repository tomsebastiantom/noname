import { z } from "zod";

/**
 * The edge schema response — the wire contract between `@noname/server` and `@noname/client`.
 *
 * **Why this package exists.** The client cannot import the server package (the dependency direction is
 * client → shared/documents/contracts, never → server), and `@noname/shared` deliberately excludes DTOs.
 * The response used to exist as two hand-written copies, one of which was applied with an unchecked
 * `as` cast in the client; adding a field on one side silently left the other stale. One zod source here,
 * a type inferred from it (`z.infer`), and both runtimes import the same thing.
 *
 * **Why zod and not codegen.** Both sides are TypeScript in one repo, and there is one client. `z.infer`
 * *is* the generation; an OpenAPI/codegen step would add a build artifact without buying type safety.
 * If the edge API ever grows a non-TypeScript consumer or becomes a public API, the same schema is what
 * `zod-to-openapi` would publish — codegen becomes an additive step, not a rewrite.
 *
 * **Why `layout`/`shell` are `unknown`.** They carry a json-render spec whose shape belongs to the
 * catalog, not to transport. Typing them here would duplicate the renderer's model in the transport
 * package; the top-level envelope is the contract, the payload is the domain's.
 */

export const layoutRenderAsSchema = z.enum(["standalone", "shell", "panel", "editor"]);

/** Which audience/binding produced this page (trusted server attribution; `null` for visitors). */
export const experienceAttributionSchema = z.object({
  audienceKey: z.string(),
  audienceDefinitionVersion: z.number(),
  bindingId: z.string(),
  bindingVersion: z.number(),
  decisionId: z.string(),
  pageKey: z.string(),
  locale: z.string().nullable(),
  schemaId: z.string(),
  variantId: z.string(),
});

/** Admin QA override (RFC-PREVIEW-001): the named audience that was previewed. */
export const experiencePreviewSchema = z.object({
  audienceKey: z.string(),
  /** The binding's variant, or null when the audience has no active binding for this page. */
  variantId: z.string().nullable(),
  pageKey: z.string(),
});

export const edgeDroppedSchema = z.object({
  component: z.string(),
  reason: z.literal("permission"),
});

export const edgeSchemaResponseSchema = z.object({
  siteId: z.string(),
  layout: z.record(z.string(), z.unknown()).nullable(),
  templateName: z.string(),
  renderAs: layoutRenderAsSchema,
  shell: z.record(z.string(), z.unknown()).nullable(),
  shellRef: z.string().nullable(),
  flags: z.record(z.string(), z.unknown()),
  requestContext: z.object({
    pageKey: z.string(),
    locale: z.string().nullable(),
  }),
  experience: experienceAttributionSchema.nullable(),
  preview: experiencePreviewSchema.nullable(),
  /** `"preview"` when a signed preview session resolved the page from the preview environment. */
  previewMode: z.literal("preview").nullable(),
  /** Content entry merged into the layout for this URL (e.g. `product:uuid`). */
  contentRef: z.string().nullable(),
  /** Blocks the permission projection withheld for this session (decision 18 telemetry). */
  /**
   * Initial renderer state for list-driven layouts (SRV-C-03). Present only when the layout repeats over a collection the edge can resolve — today `/products` — and always
   * **bounded**: the storefront's own limit, never a whole catalogue.
   */
  state: z.record(z.string(), z.unknown()).nullable().optional(),
  dropped: z.array(edgeDroppedSchema),
});
// Strict: an added server field must fail here, not be silently stripped. A zod object strips unknown keys
// by default, so "the server grew a field" was invisible to the drift test (CON-06).

export type LayoutRenderAs = z.infer<typeof layoutRenderAsSchema>;
export type ExperienceAttribution = z.infer<typeof experienceAttributionSchema>;
export type ExperiencePreview = z.infer<typeof experiencePreviewSchema>;
export type EdgeSchemaResponse = z.infer<typeof edgeSchemaResponseSchema>;

/**
 * The same envelope with unknown keys **rejected** (CON-06).
 *
 * Test-only on purpose: the finding's "do not" is explicit — a strict production schema parses real client responses, so
 * the next field the server adds would break a page. A test asserting the serialized producer output against this variant
 * gives the drift test its missing direction (producer → contract) without putting strictness in production.
 */
export const strictEdgeSchemaResponseSchema = edgeSchemaResponseSchema.strict();

/**
 * The shallow shape of a json-render layout spec, for the projection's output (CON-06).
 *
 * Deliberately shallow: `elements` stays `unknown` per element because the payload belongs to the catalogue (see the module
 * docblock). What this asserts is that a projected spec is still a spec — a string root and an element map — which is the
 * shape the client's renderer requires and which nothing validated before.
 */
export const layoutSpecSchema = z.object({
  root: z.string().min(1),
  elements: z.record(z.string(), z.unknown()),
});
