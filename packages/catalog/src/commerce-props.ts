import type { z } from "zod";
import type { commerceComponentSchemas } from "./commerce";

/**
 * Inferred prop types for the commerce component family (CAT-02).
 *
 * The renderer's hand-written `HeroProps` used `ctaLabel` while the live schema uses `ctaText` — the schema is the
 * source of truth, so consumers derive from it instead of restating it.
 */
export type CommerceComponentProps<K extends keyof typeof commerceComponentSchemas> =
  (typeof commerceComponentSchemas)[K] extends { props: infer P }
    ? P extends z.ZodTypeAny
      ? z.infer<P>
      : never
    : never;

export type HeroProps = CommerceComponentProps<"Hero">;
