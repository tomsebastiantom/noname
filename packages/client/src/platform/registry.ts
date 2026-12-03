import { defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { adminComponents } from "../admin/registry";
import { coreActionHandlers } from "../core/actions";
import { coreComponents } from "../core/components";
import { catalog } from "./catalog";
import { dedupedParseReporter, withParsedProps } from "./parsed-props";

// CAT-06: every component receives props parsed through its catalogue schema, so a block that omits a defaulted prop
// renders the default instead of `undefined`.
export const { registry, handlers, executeAction } = defineRegistry(catalog, {
  // Our core/admin components are canonical — spread after shadcn so they win name conflicts.
  components: withParsedProps(
    { ...shadcnComponents, ...coreComponents, ...adminComponents },
    dedupedParseReporter(),
  ),
  // Handlers use path-based setState (json-render store); catalog types expect React setState.
  actions: coreActionHandlers as never,
});
