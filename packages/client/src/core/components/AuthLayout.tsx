import type { ReactNode } from "react";
import type { ComponentCtx } from "./types";

export function AuthLayout({
  props,
  children,
}: ComponentCtx<{
  layout: "centered" | "split";
  brandTitle: string | null;
  brandSubtitle: string | null;
}>) {
  const { layout, brandTitle, brandSubtitle } = props;

  if (layout === "split") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <aside className="flex w-full flex-col justify-between gap-6 bg-muted p-6 lg:w-1/2 lg:overflow-y-auto lg:p-8 xl:p-12">
          <div className="hidden lg:block">
            {brandTitle && <p className="text-lg font-semibold tracking-tight">{brandTitle}</p>}
          </div>
          <div>
            {brandTitle && <h1 className="text-3xl font-bold tracking-tight">{brandTitle}</h1>}
            {brandSubtitle && <p className="mt-2 text-muted-foreground">{brandSubtitle}</p>}
          </div>
        </aside>
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-4 sm:p-6">
          <div className="my-auto w-full max-w-md">{children as ReactNode}</div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-muted/30 p-4 sm:p-6">
      <div className="my-auto flex w-full flex-col items-center">
        {(brandTitle || brandSubtitle) && (
          <div className="mb-6 max-w-md text-center sm:mb-8">
            {brandTitle && <h1 className="text-2xl font-bold tracking-tight">{brandTitle}</h1>}
            {brandSubtitle && <p className="mt-1 text-sm text-muted-foreground">{brandSubtitle}</p>}
          </div>
        )}
        <div className="w-full max-w-md">{children as ReactNode}</div>
      </div>
    </div>
  );
}
