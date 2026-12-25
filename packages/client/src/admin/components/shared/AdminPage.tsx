import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

/**
 * Shared admin page measure.
 *
 * List-first panels (tables, boards, multi-card workspaces) use the available admin content width up to a high
 * ceiling so a wide monitor is not left with a dead right gutter. Reading/forms keep a narrower measure; that is a
 * per-page decision, not a `max-w-*` class chosen independently inside each panel.
 */
export function AdminPage({
  children,
  measure = "wide",
  className,
}: Readonly<{
  children: ReactNode;
  measure?: "wide" | "reading";
  className?: string;
}>) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-6",
        measure === "wide" ? "max-w-[1600px]" : "max-w-3xl",
        className,
      )}
    >
      {children}
    </div>
  );
}
