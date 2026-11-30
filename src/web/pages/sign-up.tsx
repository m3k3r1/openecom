import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type FormEvent, useId, useState } from 'react';
import { AUTH_LINK_CLASS, AuthCard, AuthField, AuthInput, AuthSubmit } from '../components/auth-page';
import { FieldError, FieldHint } from '../components/ui/label';
import { Skeleton } from '../components/ui/skeleton';
import { appStateQuery } from '../lib/queries';
import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_TOO_SHORT,
  sessionChanged,
  sessionProblemMessage,
  signUp,
} from '../lib/session';

export function SignUpPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: appState } = useQuery(appStateQuery);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const hintId = useId();

  const signInLink = (
    <>
      Have an account?{' '}
      <Link to="/sign-in" className={AUTH_LINK_CLASS}>
        Sign in
      </Link>
    </>
  );

  if (!appState) {
    return (
      <AuthCard title="Create account">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </AuthCard>
    );
  }

  // A self-hosted install has one account. Once it exists, nobody else signs up.
  if (!appState.signUpOpen && !pending) {
    return (
      <AuthCard
        title="Sign-up is closed"
        helperText="This install already has its account. Sign in with that account."
        footer={
          <Link to="/sign-in" className={AUTH_LINK_CLASS}>
            Sign in
          </Link>
        }
      />
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setProblem(PASSWORD_TOO_SHORT);
      return;
    }
    setPending(true);
    setProblem(null);
    try {
      await signUp({ name: name.trim(), email: email.trim(), password });
      await sessionChanged(queryClient);
      const state = await queryClient.fetchQuery(appStateQuery);
      void navigate({ to: state.workspace?.billing ? '/billing' : '/' });
    } catch (error) {
      setProblem(sessionProblemMessage(error));
      setPending(false);
    }
  }

  const first = appState.needsFirstAccount;
  return (
    <AuthCard
      title={first ? 'Create the admin account' : 'Create account'}
      helperText={
        first
          ? 'The first account of this install is its admin. Sign-up closes once it exists.'
          : 'Your own workspace. No server or API key to set up.'
      }
      footer={first ? undefined : signInLink}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <AuthField
          label="Name"
          id={nameId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name"
          autoComplete="name"
          required
        />
        <AuthField
          label="Email address"
          id={emailId}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="Email address"
          autoComplete="email"
          required
        />
        <div className="space-y-1.5">
          <label htmlFor={passwordId} className="sr-only">
            Password
          </label>
          <AuthInput
            id={passwordId}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            autoComplete="new-password"
            aria-describedby={hintId}
            required
          />
          <FieldHint id={hintId}>At least {MIN_PASSWORD_LENGTH} characters.</FieldHint>
        </div>
        {problem ? <FieldError>{problem}</FieldError> : null}
        <AuthSubmit pending={pending} disabled={name.trim() === '' || email.trim() === '' || password === ''}>
          {first ? 'Create the admin account' : 'Create account'}
        </AuthSubmit>
      </form>
    </AuthCard>
  );
}
