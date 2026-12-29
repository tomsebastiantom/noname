import { authCallbackLabels } from "@noname/layout-defaults";
import { useEffect, useState } from "react";
import { getAppLocation } from "../platform/app-navigation";
import { appQueryValue } from "../platform/app-url-state";
import { completeOAuthCallback } from "./idp-login";

export function AuthCallbackPage() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const location = getAppLocation();
    const code = appQueryValue(location, "code");
    const oauthError = appQueryValue(location, "error");

    if (oauthError) {
      setError(oauthError);
      return;
    }

    if (!code) {
      setError(authCallbackLabels.missingCodeError);
      return;
    }

    void completeOAuthCallback(code)
      .then((redirectPath) => {
        // Telemetry must not gate auth completion: navigating first lets the next document initialise
        // observability and sync its user from the session, instead of leaving the visitor on "Completing
        // sign-in…" for as long as a host lookup or the replay recorder's rrweb import takes.
        window.location.href = redirectPath || "/";
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, []);

  if (error) {
    return (
      <div className="noname-auth flex min-h-screen flex-col items-center justify-center p-6">
        <p className="max-w-md text-center text-destructive">{error}</p>
        <a href="/login" className="mt-4 text-sm text-primary underline-offset-4 hover:underline">
          {authCallbackLabels.backToSignInLabel}
        </a>
      </div>
    );
  }

  return (
    <div className="noname-auth flex min-h-screen items-center justify-center p-6 text-muted-foreground">
      {authCallbackLabels.completingLabel}
    </div>
  );
}
