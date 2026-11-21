import type { ComponentCtx } from "../../../core/components/types";

/**
 * Fallback panel for the permission projection (RFC decision 19).
 *
 * Rendered instead of a console the caller may not see. It owns no copy: every string comes from the layout props, so
 * the same component serves the platform console, an admin settings page, or any future gated surface.
 */
type NoAccessPanelProps = {
  title: string;
  description: string;
  hint?: string | null;
};

export function NoAccessPanel({ props }: ComponentCtx<NoAccessPanelProps>) {
  const { title, description, hint } = props;
  return (
    <section className="rounded-md border border-border bg-card p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
      {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
    </section>
  );
}
