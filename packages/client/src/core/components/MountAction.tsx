import { useActions } from "@json-render/react";
import { useEffect, useRef } from "react";
import { runBrowserBackground } from "../../platform/browser-observability";
import type { CoreActionName } from "../actions";
import type { ComponentCtx } from "./types";

/**
 * Run a catalog action on mount (or when action/params change).
 * Never pass `execute` as a useEffect dependency — json-render recreates it
 * when loadingActions updates and that loops.
 *
 * Pass stable `params` (e.g. `useMemo` when derived inline) to avoid refetch churn.
 */
function stableParamsKey(params: Record<string, unknown> | null | undefined): string {
  if (params == null) return "";
  return JSON.stringify(params);
}

export function useMountAction(
  action: CoreActionName,
  params?: Record<string, unknown> | null,
): void {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const paramsKey = stableParamsKey(params);

  // biome-ignore lint/correctness/useExhaustiveDependencies: paramsKey serializes params for stable mount deps
  useEffect(() => {
    const currentParams = paramsRef.current;
    // A mount load is not a user action: fetches get their own fetch-root trace instead of an
    // action root (and never join a page-load root they did not belong to).
    void runBrowserBackground(() =>
      executeRef.current(currentParams ? { action, params: currentParams } : { action }),
    );
  }, [action, paramsKey]);
}

/**
 * Layout-spec hook for initial data loads.
 *
 * json-render has no built-in mount trigger — `watch` only fires on state
 * *changes*. See skills/spec-driven-ui/SKILL.md.
 */
export function MountAction({
  props,
}: ComponentCtx<{
  action: string;
  params?: Record<string, unknown> | null;
}>) {
  useMountAction(props.action as CoreActionName, props.params);
  return null;
}
