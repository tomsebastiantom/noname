import type { MouseEvent } from "react";
import type { ComponentCtx } from "../../../core/components/types";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";

function adminHomeLinkProps(href: string): { href: string; onClick?: (e: MouseEvent) => void } {
  const spa =
    href.startsWith("/") &&
    !href.startsWith("//") &&
    isPlatformPath(href) &&
    !href.startsWith("/login");
  if (!spa) return { href };
  return {
    href,
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      navigateApp(href);
    },
  };
}

type AdminHomeProps = {
  title: string;
  description: string | null;
  links: { id: string; href: string }[];
  linksConfig: Record<string, { label: string; description: string }>;
};

export function AdminHome({ props }: ComponentCtx<AdminHomeProps>) {
  const labels = props;

  // `links` arrives already filtered by the permission projection (the server applies the same route rules as the nav),
  // so the component renders what it was given and holds no rules of its own.
  const links = props.links.map((link) => ({
    href: link.href,
    label: props.linksConfig[link.id]?.label ?? link.id,
    description: props.linksConfig[link.id]?.description ?? "",
  }));

  return (
    <div className="max-w-2xl">
      {labels.description ? (
        <p className="mb-6 text-sm text-muted-foreground">{labels.description}</p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {links.map((link) => (
          <a
            key={link.href}
            {...adminHomeLinkProps(link.href)}
            className="rounded-lg border bg-card p-4 shadow-sm transition-colors hover:bg-muted/40"
          >
            <p className="font-medium">{link.label}</p>
            <p className="mt-1 text-sm text-muted-foreground">{link.description}</p>
          </a>
        ))}
      </div>
    </div>
  );
}
