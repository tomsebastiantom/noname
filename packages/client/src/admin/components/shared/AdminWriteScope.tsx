import type { ReactNode } from "react";
import type { AdminAccessState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";

/**
 * The write-affordance half of the admin access split (ADMIN-ACCESS §5.1/§5.6).
 *
 * The page itself is never gated here: the server projected the panel, so it renders. What changes is the **write
 * surface**, and it changes into three different things — all of them honest:
 *
 *   - `allowed`      the controls work;
 *   - `denied`       the caller keeps reading, the controls are read-only ("You can view this page but not change it.");
 *   - `unavailable`  the session read failed, so we do not know — "We couldn't check your access." + Retry. Never a
 *                    role message: an availability failure is not a denial (AUTH-03).
 *
 * Native `fieldset[disabled]` is used deliberately: it disables every form control underneath (inputs, selects and
 * buttons) without each panel having to thread a `disabled` prop through its own markup, and it leaves the read
 * surface visible.
 */
export const ACCESS_CHECK_FAILED_MESSAGE = "We couldn't check your access.";
export const ACCESS_CHECK_FAILED_REQUEST = "GET /api/auth/:org/session";
export const ACCESS_RETRY_LABEL = "Retry";
export const ACCESS_READ_ONLY_MESSAGE = "You can view this page but not change it.";

export function AdminWriteStateNotice({
  state,
  onRetry,
}: Readonly<{ state: AdminAccessState; onRetry: () => void }>) {
  if (state === "unavailable") {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <div className="flex flex-wrap items-center gap-3">
            <span>{ACCESS_CHECK_FAILED_MESSAGE}</span>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              {ACCESS_RETRY_LABEL}
            </Button>
          </div>
          <p className="mt-1 font-mono text-xs opacity-80">{ACCESS_CHECK_FAILED_REQUEST}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (state === "denied") {
    return <p className="text-sm text-muted-foreground">{ACCESS_READ_ONLY_MESSAGE}</p>;
  }
  return null;
}

export function AdminWriteScope({
  state,
  onRetry,
  children,
}: Readonly<{
  state: AdminAccessState;
  onRetry: () => void;
  children: ReactNode;
}>) {
  return (
    <>
      {state === "unavailable" || state === "denied" ? (
        <div className="mb-4">
          <AdminWriteStateNotice state={state} onRetry={onRetry} />
        </div>
      ) : null}
      <fieldset
        disabled={state === "denied" || state === "unavailable"}
        className="contents min-w-0 border-0 p-0"
      >
        {children}
      </fieldset>
    </>
  );
}
