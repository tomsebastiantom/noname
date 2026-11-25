import type { ReactNode } from "react";

export interface ComponentCtx<P = Record<string, unknown>> {
  props: P;
  children?: ReactNode;
  emit: (event: string) => void;
  /**
   * json-render write-back map: prop name → state path, present when the spec bound that prop with `$bindState`.
   * Use `useBoundProp(props.value, bindings?.value)` to read + write in one step.
   */
  bindings?: Record<string, string>;
}
