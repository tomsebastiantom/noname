import { FORM_PASSWORD_MIN_LENGTH } from "@noname/contracts";
import { useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { passwordAttempt, passwordTooShort } from "./password-model";

/**
 * The password gate (RFC-FORM-003 §5.3 "a gate before the form renders; the password is a tenant secret, not in the
 * layout").
 *
 * A **presentational** component on purpose: the page's state and the two actions live in `FormBlock` (which owns the
 * json-render hooks), so this can be rendered statically by a test and the surface cannot grow a second code path to
 * the API. What it owns is the one thing a credential form must get right without help:
 *
 * - the input is `type="password"` with `autoComplete="current-password"`, so a browser's password manager fills it and
 *   nothing renders the value back;
 * - the submit button is disabled while a call is in flight (one click, one attempt — the route rate-limits by
 *   address, and a double submit would spend two of the ten);
 * - the server's own sentence is what a failure shows ("that password is not correct", "too many attempts"), never a
 *   paraphrase and never the value that was typed.
 */
export interface FormPasswordGateProps {
  /** The server's gate sentence (it carries none of the form — a forwarded link learns only that a password exists). */
  message: string | null;
  /** The origin's refusal, verbatim. */
  error?: string | null;
  /** True while an unlock call is in flight. */
  pending?: boolean;
  onSubmit: (password: string) => void;
  /** Flat props from the page spec. */
  labels: FormPasswordGateLabels;
}

export type FormPasswordGateLabels = {
  formPasswordProtectedMessage: string;
  formPasswordLabel: string;
  formPasswordTooShortTemplate: string;
  formPasswordCheckingLabel: string;
  formPasswordUnlockLabel: string;
};

export function FormPasswordGate({
  message,
  error,
  pending,
  onSubmit,
  labels,
}: Readonly<FormPasswordGateProps>) {
  const [password, setPassword] = useState("");
  // The bound the wire enforces, shown before the request: a 400 that says "too short" after a round trip is a form
  // that could have said so. The **maximum** is not a user-facing rule — nobody types 200 characters — so it is not
  // advertised.
  const tooShort = passwordTooShort(password);
  return (
    <form
      className="space-y-3"
      data-form-password
      onSubmit={(event) => {
        event.preventDefault();
        // The attempt is cleared before it is sent: a refused password must not sit in the input (a screenshot, a
        // shared screen), and this rule is the one `password-model` tests — the component stays presentational.
        const attempt = passwordAttempt(password, pending === true);
        if (!attempt.submit) return;
        setPassword(attempt.nextValue);
        onSubmit(password);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {message ?? labels.formPasswordProtectedMessage}
      </p>
      <div className="space-y-1">
        <Label htmlFor="form-password">{labels.formPasswordLabel}</Label>
        <Input
          id="form-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {tooShort ? (
          <p className="text-xs text-muted-foreground">
            {labels.formPasswordTooShortTemplate.replace("{min}", String(FORM_PASSWORD_MIN_LENGTH))}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={pending || password.length === 0}>
        {pending ? labels.formPasswordCheckingLabel : labels.formPasswordUnlockLabel}
      </Button>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
