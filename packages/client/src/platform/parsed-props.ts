/**
 * The renderer seam for CAT-06: every component receives props parsed through its catalogue schema.
 *
 * Before this, one component in sixty-three parsed its props, so a stored block that omitted a defaulted prop rendered `undefined` while the schema said otherwise. The
 * fix is not sixty-three edits: it is one wrapper applied where the registry is composed, so a component cannot be registered without going through the parser.
 *
 * Invalid props still render — with the raw values — and are reported: a half-filled block is a content defect to fix, not a reason to blank the page a visitor is on.
 * That is a deliberate choice, and it is reported so the defect is visible rather than silent.
 *
 * The signature is transparent (`Map` in, `Map` out) because the registry's component map is a union of many concrete component signatures; the wrapper only replaces
 * `props`, which every one of them accepts.
 */
import { type ParsedProps, parseComponentProps } from "@noname/catalog";

export interface ParseReport {
  type: string;
  parsed: ParsedProps;
}

type AnyComponent = (context: never) => unknown;

/**
 * Wrap a registry's component map so each entry parses its own props. The type name is the map key, which is also what the catalogue keys on.
 */
export function withParsedProps<Map extends Record<string, AnyComponent>>(
  components: Map,
  report: (entry: ParseReport) => void = () => {},
): Map {
  const wrapped: Record<string, AnyComponent> = {};

  for (const [type, component] of Object.entries(components)) {
    wrapped[type] = ((context: { props?: unknown }) => {
      const parsed = parseComponentProps(type, context.props);
      report({ type, parsed });
      if (!parsed.ok) return (component as (ctx: unknown) => unknown)(context);
      return (component as (ctx: unknown) => unknown)({ ...context, props: parsed.props });
    }) as AnyComponent;
  }

  return wrapped as Map;
}

/**
 * A reporter that logs once per (type, reason): a page can hold many instances of one bad block, and the interesting fact is the defect, not its count.
 */
export function dedupedParseReporter(): (entry: ParseReport) => void {
  const reported = new Set<string>();
  return ({ type, parsed }) => {
    if (parsed.ok) return;
    const key = `${type}:${parsed.reason}`;
    if (reported.has(key)) return;
    reported.add(key);
    console.warn(
      `[registry] ${type} props did not match the catalogue (${parsed.reason}); rendering as stored`,
    );
  };
}
