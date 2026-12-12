import type { SignupFormViewFields } from "@noname/catalog";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import type { ComponentCtx } from "../core/components/types";
import {
  fetchSignupStatus,
  fetchSlugAvailability,
  forgotSignup,
  rememberedSignup,
  rememberSignup,
  requestSignup,
  retrySignup,
  SignupApiError,
  type SignupErrorCode,
  takeVerificationTokenFromUrl,
  verifySignup,
} from "./signup-api";

export type SignupFormProps = {
  views: SignupFormViewFields;
  loginHref: string;
  pollIntervalMs: number;
  slugSuffix: string;
};

type Phase = "request" | "checkEmail" | "provisioning" | "ready";
type StepStatus = "pending" | "done" | "failed" | "unknown";

type Progress = {
  status: "pending_email" | "verified" | "provisioning" | "ready" | "failed";
  slug: string;
  steps: Array<{
    name: keyof SignupFormViewFields["provisioning"]["fields"]["steps"];
    status: StepStatus;
  }>;
  loginUrl: string;
  failure: "provisioning_failed" | "provisioning_stalled" | null;
};

/**
 * Which label a coded failure should show.
 *
 * Exported because it is the one piece of policy in this component worth testing on its own: a new code that
 * falls through to `genericError` is a UI that says "something went wrong" for a fixable problem, and that is
 * exactly the kind of regression a screenshot would not catch.
 */
export function errorLabelFor(
  code: SignupErrorCode | "SIGNUP_REQUEST_FAILED",
  views: SignupFormViewFields,
): string {
  switch (code) {
    case "SIGNUP_INVALID_EMAIL":
      return views.request.fields.invalidEmail;
    case "SIGNUP_INVALID_SLUG":
      return views.request.fields.invalidSlug;
    case "SIGNUP_SLUG_TAKEN":
      return views.request.fields.slugTaken;
    case "SIGNUP_SLUG_RESERVED":
      return views.request.fields.slugReserved;
    case "SIGNUP_RATE_LIMITED":
      // Its own sentence, not the generic one: "wait a minute" is actionable, "we could not start your site" reads
      // like an outage and invites an immediate retry that makes the window worse.
      return views.request.fields.rateLimited;
    case "SIGNUP_SUPERSEDED":
      // The claim lost to a newer signup for the same address: the only useful next step is the newest email.
      return views.request.fields.superseded;
    default:
      return views.request.fields.genericError;
  }
}

/** The step's status word, from the labels the layout supplies. */
function stepWord(
  status: StepStatus,
  fields: SignupFormViewFields["provisioning"]["fields"],
): string {
  if (status === "done") return fields.stepDone;
  if (status === "failed") return fields.stepFailed;
  // `unknown` means "this step did not apply to the run"; showing "waiting" would be a claim we cannot make.
  if (status === "unknown") return fields.stepPending;
  return fields.stepPending;
}

/**
 * Self-serve signup, as a **spec-rendered** block (G3).
 *
 * Registered in the platform catalogue and named by the `signup` layout, so the page is the catalogue's: the
 * route table, the spec the edge serves, and this component all come from one declaration. Every string is a
 * prop (`views`), which is what makes the surface rebrandable without a rebuild.
 *
 * The four phases are one state machine runtime, not four routes: the verification email returns to the same URL with
 * `?token=`, and the provisioning screen must survive a reload (people reload). The token is read once, stripped
 * from the address bar, and spent by the verify call.
 */
export function SignupForm({ props }: ComponentCtx<SignupFormProps>) {
  const { views, loginHref, pollIntervalMs, slugSuffix } = props;
  const remembered = useRef(rememberedSignup()).current;

  const [phase, setPhase] = useState<Phase>(remembered.statusToken ? "provisioning" : "request");
  const [email, setEmail] = useState(remembered.email ?? "");
  const [slug, setSlug] = useState("");
  const [slugCheck, setSlugCheck] = useState<null | { available: boolean; reason: string | null }>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusToken, setStatusToken] = useState<string | null>(remembered.statusToken);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  /**
   * The mount effect below may only run once — it consumes the URL's token and reads sessionStorage, both of which
   * are "the state of arrival". The guard (rather than an empty dependency list) is what lets it name `email` and
   * `views`, which it reads: silently capturing them would be the bug the lint rule exists to prevent.
   */
  const arrived = useRef(false);

  /** Resume: a verification token in the URL wins, otherwise a remembered status token polls. */
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    let cancelled = false;
    const token = takeVerificationTokenFromUrl();
    if (token) {
      void (async () => {
        try {
          const verified = await verifySignup(token);
          if (cancelled) return;
          rememberSignup({ email, statusToken: verified.statusToken });
          setStatusToken(verified.statusToken);
          setLoginUrl(verified.loginUrl);
          setPhase(verified.status === "ready" ? "ready" : "provisioning");
        } catch (cause) {
          if (cancelled) return;
          const apiError = cause instanceof SignupApiError ? cause : null;
          // A 503 after the mailbox was proven carries the status token: the row is already `failed` and resumable,
          // so the caller continues to the progress screen (with its retry button) instead of starting over.
          const resumable = apiError?.statusToken ?? null;
          if (resumable) {
            rememberSignup({ email, statusToken: resumable });
            setStatusToken(resumable);
            setPhase("provisioning");
            return;
          }
          setError(
            errorLabelFor((apiError?.code ?? "SIGNUP_REQUEST_FAILED") as SignupErrorCode, views),
          );
          setPhase("request");
          // A spent or expired link is a dead end: forget the status token so a reload starts over cleanly.
          forgotSignup();
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    const stored = rememberedSignup();
    if (stored.statusToken) {
      void (async () => {
        try {
          const status = await fetchSignupStatus(stored.statusToken as string);
          if (cancelled) return;
          setProgress(status);
          setLoginUrl(status.loginUrl);
          setPhase(status.status === "ready" ? "ready" : "provisioning");
        } catch {
          if (cancelled) return;
          // A dead status token is not an error worth showing: the person can start again.
          forgotSignup();
          setPhase("request");
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [email, views]);

  /** Poll while the tenant is being built. `ready` and `failed` are terminal, so polling stops. */
  useEffect(() => {
    if (phase !== "provisioning" || !statusToken) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = pollIntervalMs;

    const tick = async () => {
      try {
        const status = await fetchSignupStatus(statusToken);
        if (cancelled) return;
        delay = pollIntervalMs;
        setProgress(status);
        setLoginUrl(status.loginUrl);
        if (status.status === "ready") {
          setPhase("ready");
          return;
        }
        if (status.status === "failed") return; // terminal: the retry button takes over
      } catch (cause) {
        // A throttled poll must back off by what the server said, not keep hammering: the previous version swallowed
        // the 429 and retried on the same cadence, which is how a shared bucket turned into a stuck screen. Any other
        // failure keeps the normal cadence — the provisioning run is server-side and unaffected by this tab.
        const wait = cause instanceof SignupApiError ? cause.retryAfterSeconds : null;
        if (wait) delay = Math.max(pollIntervalMs, wait * 1000);
      }
      if (!cancelled) timer = setTimeout(() => void tick(), delay);
    };
    timer = setTimeout(() => void tick(), delay);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, statusToken, pollIntervalMs]);

  /** Inline availability, debounced: one request per pause, not one per keystroke. */
  useEffect(() => {
    if (phase !== "request" || slug.trim().length < 1) {
      setSlugCheck(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const result = await fetchSlugAvailability(slug.trim());
          if (!cancelled) setSlugCheck({ available: result.available, reason: result.reason });
        } catch {
          if (!cancelled) setSlugCheck(null);
        }
      })();
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phase, slug]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await requestSignup({ email: email.trim(), slug: slug.trim() });
      setPhase("checkEmail");
    } catch (cause) {
      const code = cause instanceof SignupApiError ? cause.code : "SIGNUP_REQUEST_FAILED";
      setError(errorLabelFor(code as SignupErrorCode, views));
    } finally {
      setBusy(false);
    }
  }

  async function onResend() {
    setBusy(true);
    setNotice(null);
    try {
      await requestSignup({ email: email.trim(), slug: slug.trim() });
      setNotice(views.checkEmail.fields.resendDone);
    } catch (cause) {
      const code = cause instanceof SignupApiError ? cause.code : "SIGNUP_REQUEST_FAILED";
      setError(errorLabelFor(code as SignupErrorCode, views));
    } finally {
      setBusy(false);
    }
  }

  async function onRetry() {
    if (!statusToken) return;
    setBusy(true);
    try {
      const resumed = await retrySignup(statusToken);
      setLoginUrl(resumed.loginUrl);
      setPhase(resumed.status === "ready" ? "ready" : "provisioning");
    } catch (cause) {
      const code = cause instanceof SignupApiError ? cause.code : "SIGNUP_REQUEST_FAILED";
      setError(errorLabelFor(code as SignupErrorCode, views));
    } finally {
      setBusy(false);
    }
  }

  function onStartOver() {
    forgotSignup();
    setStatusToken(null);
    setProgress(null);
    setError(null);
    setNotice(null);
    setPhase("request");
  }

  const chrome = views[phase];
  const failure = progress?.status === "failed";

  return (
    <Card>
      <CardHeader>
        <CardTitle>{failure ? views.provisioning.fields.failedTitle : chrome.title}</CardTitle>
        <CardDescription>
          {failure ? views.provisioning.fields.failedBody : chrome.description}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {phase === "request" ? (
          <form className="space-y-4" onSubmit={onSubmit}>
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor="signup-email">
                {views.request.fields.email}
              </label>
              <Input
                id="signup-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor="signup-slug">
                {views.request.fields.slug}
              </label>
              <div className="flex items-center gap-1">
                <Input
                  id="signup-slug"
                  inputMode="url"
                  autoComplete="off"
                  required
                  value={slug}
                  onChange={(event) => setSlug(event.target.value.toLowerCase())}
                  aria-describedby="signup-slug-hint"
                />
                {slugSuffix ? (
                  <span className="text-sm text-muted-foreground">{slugSuffix}</span>
                ) : null}
              </div>
              <p id="signup-slug-hint" className="text-xs text-muted-foreground">
                {slugCheck === null
                  ? views.request.fields.slugHint
                  : slugCheck.available
                    ? views.request.fields.slugAvailable
                    : slugCheck.reason === "reserved"
                      ? views.request.fields.slugReserved
                      : slugCheck.reason === "invalid"
                        ? views.request.fields.invalidSlug
                        : views.request.fields.slugTaken}
              </p>
            </div>
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? views.request.fields.submitting : views.request.fields.submit}
            </Button>
          </form>
        ) : null}

        {phase === "checkEmail" ? (
          <div className="space-y-4">
            <p className="text-sm" aria-live="polite">
              {views.checkEmail.fields.sentTo.replace("{email}", email)}
            </p>
            {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => void onResend()}
                disabled={busy}
              >
                {busy ? views.checkEmail.fields.resending : views.checkEmail.fields.resend}
              </Button>
              <Button type="button" variant="ghost" onClick={onStartOver}>
                {views.checkEmail.fields.back}
              </Button>
            </div>
          </div>
        ) : null}

        {phase === "provisioning" ? (
          <div className="space-y-4">
            {!failure ? (
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {views.provisioning.fields.status}
              </p>
            ) : null}
            <ol className="space-y-2">
              {(progress?.steps ?? defaultSteps()).map((step) => (
                <li key={step.name} className="flex items-center justify-between text-sm">
                  <span>{views.provisioning.fields.steps[step.name]}</span>
                  <span className="text-muted-foreground">
                    {stepWord(step.status, views.provisioning.fields)}
                  </span>
                </li>
              ))}
            </ol>
            {failure ? (
              <div className="flex gap-2">
                <Button type="button" onClick={() => void onRetry()} disabled={busy}>
                  {busy ? views.provisioning.fields.retrying : views.provisioning.fields.retry}
                </Button>
                <Button type="button" variant="ghost" onClick={onStartOver}>
                  {views.checkEmail.fields.back}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {phase === "ready" ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{views.ready.description}</p>
            <p className="text-sm">
              {views.ready.fields.addressLabel}: <strong>{progress?.slug ?? slug}</strong>
            </p>
            <p className="text-xs text-muted-foreground">{views.ready.fields.signInHint}</p>
            <Button asChild className="w-full">
              <a href={loginUrl ?? loginHref}>{views.ready.fields.cta}</a>
            </Button>
          </div>
        ) : null}
      </CardContent>
      <div className="flex items-center justify-center p-6 pt-0">
        <p className="text-xs text-muted-foreground">
          {views.request.fields.alreadyHaveSite}{" "}
          <a className="underline underline-offset-4" href={loginHref}>
            {views.request.fields.signIn}
          </a>
        </p>
      </div>
    </Card>
  );
}

/** Before the first poll lands, show every step as pending rather than an empty box. */
function defaultSteps(): Array<{
  name: keyof SignupFormViewFields["provisioning"]["fields"]["steps"];
  status: StepStatus;
}> {
  return (["directory", "identity", "eval_account", "layouts", "invite"] as const).map((name) => ({
    name,
    status: "pending" as const,
  }));
}

export type { Progress as SignupProgress };
