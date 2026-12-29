import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

/**
 * Shared admin content stack.
 *
 * Page width belongs to `AdminShell`: every admin page uses the full available canvas. The shell's page frame wraps
 * the header and content together, and page components no longer choose a page-level `max-w-*`.
 */
export function AdminPage({
  children,
  className,
}: Readonly<{
  children: ReactNode;
  className?: string;
}>) {
  return <div className={cn("flex w-full min-w-0 flex-col gap-6", className)}>{children}</div>;
}
