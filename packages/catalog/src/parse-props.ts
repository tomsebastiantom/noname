/**
 * Parse a block's props through the catalogue schema (CAT-06).
 *
 * Only one component parsed its props at render, so a stored block that omitted a defaulted prop rendered `undefined` — the schema said `default: "CAD"`, the block
 * said nothing, and the component read nothing. The catalogue already owns the schemas; this is the one function a renderer and a write gate both call, so "what the
 * schema promised" and "what a component receives" cannot diverge.
 *
 * Defaults matter here, not just validation: `.parse` applies them, which is why this returns the parsed value rather than a boolean.
 */
import type { z } from "zod";
import { catalogComponentSchemas } from "./catalog-schemas";

const schemas = catalogComponentSchemas as Record<string, { props: z.ZodTypeAny } | undefined>;

export type ParsedProps =
  | { ok: true; props: Record<string, unknown> }
  | { ok: false; reason: "unknown-type" | "invalid"; issues?: { path: string; message: string }[] };

/**
 * The block's props with schema defaults applied.
 *
 * An unknown component type is reported rather than thrown: a renderer must not crash on a block it does not know, and the caller decides what to render instead.
 */
export function parseComponentProps(type: string, props: unknown): ParsedProps {
  const definition = schemas[type];
  if (!definition) return { ok: false, reason: "unknown-type" };

  const result = definition.props.safeParse(props ?? {});
  if (!result.success) {
    return {
      ok: false,
      reason: "invalid",
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join(".") || "(root)",
        message: issue.message,
      })),
    };
  }
  return { ok: true, props: result.data as Record<string, unknown> };
}
