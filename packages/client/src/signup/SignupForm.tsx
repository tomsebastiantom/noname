import { useActions, useStateStore, useStateValue } from "@json-render/react";
import type { SignupFormViewFields } from "@noname/catalog";
import {
  SIGNUP_PROVISIONING_STEP_NAMES,
  type SignupStatusResultDto,
  type SignupVerifyResultDto,
} from "@noname/contracts";
import { SITE_LOCALES } from "@noname/documents";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { runBrowserBackground } from "../platform/browser-observability";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import type { SignupOutcome, SignupSlugOutcome } from "../core/actions/signup";
import { ADMIN_STATE } from "../core/admin-state";
import type { ComponentCtx } from "../core/components/types";
import type { SignupErrorCode } from "./signup-errors";
import {
  forgetVerificationToken,
  forgotSignup,
  pendingVerificationToken,
  rememberedSignup,
  rememberSignup,
  rememberVerificationToken,
  takeVerificationTokenFromUrl,
} from "./signup-session";

export type SignupFormProps = {
  views: SignupFormViewFields;
  loginHref: string;
  pollIntervalMs: number;
  slugSuffix: string;
};

type Phase = "request" | "checkEmail" | "provisioning" | "ready";
type StepStatus = SignupStatusResultDto["steps"][number]["status"];
type Progress = SignupStatusResultDto;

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
    case "SIGNUP_INVALID_LOCALE":
      return views.request.fields.invalidLocale;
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

type StateReader = { get: (path: string) => unknown };

/** Read the latest action outcome from the catalog store after `execute` resolved (not a stale closure). */
function readOutcome<T>(store: StateReader, path: string): SignupOutcome<T> | undefined {
  return store.get(path) as SignupOutcome<T> | undefined;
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
 * from the address bar, and spent by the verify action.
 *
 * **No network calls here** (spec-driven-ui condition on the locale onboarding RFC): every request is
 * `execute(...)` against `core/actions/signup.ts`, which writes a structured outcome to `$state`. The form reads
 * the outcome after `execute` resolves, so the phase machine can stay local while the HTTP edge stays in one
 * handler-only wire module.
 */
export function SignupForm({ props }: ComponentCtx<SignupFormProps>) {
  const { views, loginHref, pollIntervalMs, slugSuffix } = props;
  const remembered = useRef(rememberedSignup()).current;
  const { execute } = useActions();
  const store = useStateStore();
  // `execute` is recreated when loadingActions changes; the mount/poll/timer callbacks must not restart on that.
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const storeRef = useRef(store);
  storeRef.current = store;

  const [phase, setPhase] = useState<Phase>(remembered.statusToken ? "provisioning" : "request");
  const [email, setEmail] = useState(remembered.email ?? "");
  const [slug, setSlug] = useState("");
  const [defaultLocale, setDefaultLocale] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusToken, setStatusToken] = useState<string | null>(remembered.statusToken);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  /** Bumped when a retry resumes a failed run so the polling effect restarts with the same phase and token. */
  const [pollEpoch, setPollEpoch] = useState(0);
  /**
   * The arrival values the resume effect reads. Refs (not effect deps) keep "state of arrival" logic
   * out of re-render loops and let the effect stay idempotent under StrictMode's mount → cleanup →
   * mount double run and under page-loader remounts: the first run may be cancelled, the second must
   * still resume the persisted attempt.
   */
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const emailRef = useRef(email);
  emailRef.current = email;

  /**
   * Resume: a remembered status token polls; otherwise a verification token (from the URL, or the
   * one persisted while a previous mount's verify was in flight) is spent through the verify action.
   *
   * The effect is deliberately idempotent rather than "run once": `takeVerificationTokenFromUrl`
   * strips the credential from the address bar, so it is persisted to sessionStorage first and the
   * action layer deduplicates the one-shot POST. A cancelled run therefore never loses the attempt —
   * the remount's run picks the persisted token up and handles the same outcome.
   */
  useEffect(() => {
    let active = true;
    void (async () => {
      const urlToken = takeVerificationTokenFromUrl();
      if (urlToken) rememberVerificationToken(urlToken);
      const stored = rememberedSignup();
      if (stored.statusToken) {
        // The verify outcome was already handled (or a previous attempt is resumable): polling wins.
        forgetVerificationToken();
        if (!active) return;
        setStatusToken(stored.statusToken);
        setPhase("provisioning");
        return;
      }
      const token = pendingVerificationToken();
      if (!token) return;
      try {
        await executeRef.current({ action: "verifySignup", params: { token } });
      } catch {
        if (!active) return;
        setError(errorLabelFor("SIGNUP_REQUEST_FAILED", viewsRef.current));
        setPhase("request");
        return;
      }
      if (!active) return;
      const outcome = readOutcome<SignupVerifyResultDto>(
        storeRef.current,
        ADMIN_STATE.signup.verify,
      );
      if (outcome?.kind === "ok") {
        rememberSignup({ email: emailRef.current, statusToken: outcome.value.statusToken });
        setStatusToken(outcome.value.statusToken);
        setLoginUrl(outcome.value.loginUrl);
        setPhase(outcome.value.status === "ready" ? "ready" : "provisioning");
        return;
      }
      const failure = outcome?.kind === "error" ? outcome.error : null;
      // A 503 after the mailbox was proven carries the status token: the row is already `failed` and resumable,
      // so the caller continues to the progress screen (with its retry button) instead of starting over.
      if (failure?.statusToken) {
        rememberSignup({ email: emailRef.current, statusToken: failure.statusToken });
        setStatusToken(failure.statusToken);
        setPhase("provisioning");
        return;
      }
      const code = (failure?.code ?? "SIGNUP_REQUEST_FAILED") as
        SignupErrorCode | "SIGNUP_REQUEST_FAILED";
      setError(errorLabelFor(code, viewsRef.current));
      setPhase("request");
      // Keep the pending token only for refusals that a retry can still overcome (rate limit or a
      // transport failure where the token was never consumed). A spent/invalid token or a shape
      // refusal is forgotten so a reload starts over cleanly instead of re-spending it.
      if (code !== "SIGNUP_RATE_LIMITED" && code !== "SIGNUP_REQUEST_FAILED") {
        forgotSignup();
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  /** Poll while the tenant is being built. `ready` and `failed` are terminal, so polling stops. */
  /** `pollEpoch` forces a fresh poll loop after a retry even though phase and token are unchanged. */
  const pollKey = statusToken === null ? null : `${pollEpoch}:${statusToken}`;
  useEffect(() => {
    if (phase !== "provisioning" || !statusToken || pollKey === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = pollIntervalMs;

    const tick = async () => {
      // Provisioning polls are background, never a user action or its child.
      await runBrowserBackground(() =>
        executeRef.current({ action: "loadSignupStatus", params: { statusToken } }),
      );
      if (cancelled) return;
      const outcome = readOutcome<SignupStatusResultDto>(
        storeRef.current,
        ADMIN_STATE.signup.status,
      );
      if (outcome?.kind === "ok") {
        const status = outcome.value;
        delay = pollIntervalMs;
        setProgress(status);
        setLoginUrl(status.loginUrl);
        if (status.status === "ready") {
          setPhase("ready");
          return;
        }
        if (status.status === "failed") return; // terminal: the retry button takes over
      } else if (outcome?.kind === "error") {
        // A dead status token is not a provisioning wait: forget it and let the person start again
        // (the old mount-time status read behaved the same; polling must not hammer a 404 forever).
        if (
          outcome.error.code === "SIGNUP_INVALID_TOKEN" ||
          outcome.error.code === "SIGNUP_UNVERIFIED"
        ) {
          forgotSignup();
          setStatusToken(null);
          setPhase("request");
          return;
        }
        // A throttled poll must back off by what the server said, not keep hammering: the previous version swallowed
        // the 429 and retried on the same cadence, which is how a shared bucket turned into a stuck screen. Any other
        // failure keeps the normal cadence — the provisioning run is server-side and unaffected by this tab.
        const wait = outcome.error.retryAfterSeconds;
        if (wait) delay = Math.max(pollIntervalMs, wait * 1000);
      }
      if (!cancelled) timer = setTimeout(() => void tick(), delay);
    };
    timer = setTimeout(() => void tick(), delay);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, statusToken, pollKey, pollIntervalMs]);

  /** Inline availability, debounced: one request per pause, not one per keystroke. */
  const trimmedSlug = slug.trim();
  useEffect(() => {
    if (phase !== "request" || trimmedSlug.length < 1) return;
    const timer = setTimeout(() => {
      void executeRef.current({ action: "checkSignupSlug", params: { slug: trimmedSlug } });
    }, 600);
    return () => clearTimeout(timer);
  }, [phase, trimmedSlug]);

  const slugOutcome = useStateValue(ADMIN_STATE.signup.slug) as SignupSlugOutcome | undefined;
  const slugCheck =
    slugOutcome?.kind === "ok" && slugOutcome.slug === trimmedSlug ? slugOutcome.value : null;

  const requestError = (outcome: SignupOutcome<unknown> | undefined): string =>
    errorLabelFor(
      (outcome?.kind === "error" ? outcome.error.code : "SIGNUP_REQUEST_FAILED") as SignupErrorCode,
      views,
    );

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    const trimmedSlug = slug.trim().toLowerCase();
    const selectedDefault = defaultLocale.trim();
    // `noValidate` on the form: the browser must not block submit on native `required` before our own
    // `role="alert"` copy can render, so each empty field maps to its own layout label here.
    if (!trimmedEmail) {
      setError(views.request.fields.invalidEmail);
      return;
    }
    if (!trimmedSlug) {
      setError(views.request.fields.invalidSlug);
      return;
    }
    if (!selectedDefault) {
      setError(views.request.fields.defaultLocaleRequired);
      return;
    }
    setBusy(true);
    try {
      await executeRef.current({
        action: "requestSignup",
        params: { email: trimmedEmail, slug: trimmedSlug, defaultLocale: selectedDefault },
      });
      const outcome = readOutcome<{ status: "pending_email" }>(
        storeRef.current,
        ADMIN_STATE.signup.request,
      );
      if (outcome?.kind === "ok") {
        setPhase("checkEmail");
        return;
      }
      setError(requestError(outcome));
    } finally {
      setBusy(false);
    }
  }

  async function onResend() {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await executeRef.current({
        action: "requestSignup",
        params: {
          email: email.trim(),
          slug: slug.trim().toLowerCase(),
          defaultLocale: defaultLocale.trim(),
        },
      });
      const outcome = readOutcome<{ status: "pending_email" }>(
        storeRef.current,
        ADMIN_STATE.signup.request,
      );
      if (outcome?.kind === "ok") {
        setNotice(views.checkEmail.fields.resendDone);
        return;
      }
      setError(requestError(outcome));
    } finally {
      setBusy(false);
    }
  }

  async function onRetry() {
    if (!statusToken) return;
    setBusy(true);
    setError(null);
    try {
      await executeRef.current({ action: "retrySignup", params: { statusToken } });
      const outcome = readOutcome<SignupVerifyResultDto>(
        storeRef.current,
        ADMIN_STATE.signup.retry,
      );
      if (outcome?.kind === "ok") {
        const resumed = outcome.value;
        setLoginUrl(resumed.loginUrl);
        setPhase(resumed.status === "ready" ? "ready" : "provisioning");
        if (resumed.status !== "ready") setPollEpoch((epoch) => epoch + 1);
        return;
      }
      setError(requestError(outcome));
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
          <form className="space-y-4" onSubmit={onSubmit} noValidate>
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
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor="signup-default-locale">
                {views.request.fields.defaultLocale}
              </label>
              <select
                id="signup-default-locale"
                required
                value={defaultLocale}
                disabled={busy}
                aria-describedby="signup-default-locale-hint"
                onChange={(event) => setDefaultLocale(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="">{views.request.fields.defaultLocalePlaceholder}</option>
                {SITE_LOCALES.map((locale) => (
                  <option key={locale.tag} value={locale.tag}>
                    {locale.autonym}
                  </option>
                ))}
              </select>
              <p id="signup-default-locale-hint" className="text-xs text-muted-foreground">
                {views.request.fields.defaultLocaleHint}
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
                  {/* A future step name with no label still renders copy, never a blank row. */}
                  <span>
                    {views.provisioning.fields.steps[step.name] ?? views.provisioning.fields.status}
                  </span>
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
  name: string;
  status: StepStatus;
}> {
  return SIGNUP_PROVISIONING_STEP_NAMES.map((name) => ({
    name,
    status: "pending" as const,
  }));
}

export type { Progress as SignupProgress };
