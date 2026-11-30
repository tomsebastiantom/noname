import { Component, type ErrorInfo, type ReactNode } from "react";

type SurfaceBoundaryProps = {
  /** What is wrapped, for the console line and the recovery panel. */
  surface: string;
  children: ReactNode;
};

type SurfaceBoundaryState = {
  error: string | null;
};

/**
 * A render error in a spec-driven component is a *data* error — the spec comes from the server.
 *
 * Until now there was exactly one boundary, inside the editor's content pane, so any throwing block, marketplace
 * component or admin panel unmounted the whole application: the admin chrome and the "back to site" affordance went
 * with it and the user saw a blank document (CLI-08). This boundary keeps the shell alive and offers a way out.
 */
export class SurfaceBoundary extends Component<SurfaceBoundaryProps, SurfaceBoundaryState> {
  state: SurfaceBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): SurfaceBoundaryState {
    return { error: error.message || "This view failed to render" };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[surface:${this.props.surface}] render failed`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-12 text-center"
        >
          <p className="font-medium text-destructive">
            This view failed to render: {this.state.error}
          </p>
          <p className="text-sm text-muted-foreground">
            The page specification is server data, so a bad block affects only this surface.
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              className="rounded-md border px-3 py-1 text-sm"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
            <a className="rounded-md border px-3 py-1 text-sm" href="/">
              Back to site
            </a>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
