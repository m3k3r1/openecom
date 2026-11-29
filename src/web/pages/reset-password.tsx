// The page a forgotten password is reset on. With a token from a reset mail
// it takes the new password. Without one it asks for the email address when
// the server can send mail, and shows the command for the server's host when
// it cannot.

import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { type FormEvent, useId, useState } from 'react';
import { AUTH_LINK_CLASS, AuthCard, AuthInput, AuthSubmit } from '../components/auth-page';
import { FieldError, FieldHint } from '../components/ui/label';
import { Skeleton } from '../components/ui/skeleton';
import { appStateQuery } from '../lib/queries';
import { requestPasswordReset, resetPassword, sessionProblemMessage } from '../lib/session';

const route = getRouteApi('/account/reset-password');

/**
 * The command that sets a new password on an install with no mail server. It
 * is the built script, because a production install has no development tools.
 */
export const RESET_COMMAND = "node dist/server/reset-password.js <email> '<new password>'";

const MIN_PASSWORD_LENGTH = 8;

const backToSignIn = (
  <Link to="/sign-in" className={AUTH_LINK_CLASS}>
    Back to sign in
  </Link>
);

function NewPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const passwordId = useId();
  const hintId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setProblem(`The password is too short. Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setPending(true);
    setProblem(null);
    try {
      await resetPassword({ newPassword: password, token });
      setDone(true);
    } catch (error) {
      setProblem(sessionProblemMessage(error));
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <AuthCard
        title="Your password is changed"
        helperText="You were signed out everywhere. Your agent tokens and your Slack address were removed with the reset, so set those up again."
        footer={
          <Link to="/sign-in" className={AUTH_LINK_CLASS}>
            Sign in with the new password
          </Link>
        }
      >
        {null}
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" footer={backToSignIn}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <label htmlFor={passwordId} className="sr-only">
            New password
          </label>
          <AuthInput
            id={passwordId}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="New password"
            autoComplete="new-password"
            aria-describedby={hintId}
            required
          />
          <FieldHint id={hintId}>At least {MIN_PASSWORD_LENGTH} characters.</FieldHint>
        </div>
        {problem ? <FieldError>{problem}</FieldError> : null}
        <AuthSubmit pending={pending} disabled={password === ''}>
          Save the new password
        </AuthSubmit>
      </form>
    </AuthCard>
  );
}

function RequestForm() {
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const emailId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblem(null);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (error) {
      setProblem(sessionProblemMessage(error));
    } finally {
      setPending(false);
    }
  }

  if (sent) {
    return (
      <AuthCard
        title="Check your mail"
        helperText="If an account has this address, a mail with a reset link is on its way. The link works for one hour."
        footer={backToSignIn}
      >
        {null}
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Reset your password"
      helperText="Enter the email address of your account, and a mail with a reset link is sent to it."
      footer={backToSignIn}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor={emailId} className="sr-only">
            Email address
          </label>
          <AuthInput
            id={emailId}
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Email address"
            autoComplete="email"
            required
          />
        </div>
        {problem ? <FieldError>{problem}</FieldError> : null}
        <AuthSubmit pending={pending} disabled={email.trim() === ''}>
          Send the reset link
        </AuthSubmit>
      </form>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const { token } = route.useSearch();
  const { data: appState } = useQuery(appStateQuery);

  if (token) return <NewPasswordForm token={token} />;

  if (!appState) {
    return (
      <AuthCard title="Reset your password">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </AuthCard>
    );
  }

  if (appState.passwordResetByMail) return <RequestForm />;

  return (
    <AuthCard
      title="Reset your password"
      helperText="This install has no mail server, so it cannot send a reset link. The password is reset with a command, run in the app's folder on the server."
      footer={backToSignIn}
    >
      <pre
        data-slot="reset-command"
        className="rounded-lg border border-border bg-card p-3 text-left font-mono text-xs break-words whitespace-pre-wrap"
      >
        <code>{RESET_COMMAND}</code>
      </pre>
      <FieldHint className="text-center">
        With Docker Compose, put <code className="font-mono">docker compose exec app</code> in front of it.
      </FieldHint>
      <FieldHint className="text-center">
        The reset signs the account out everywhere and removes its agent tokens and its Slack address.
      </FieldHint>
    </AuthCard>
  );
}
