import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type FormEvent, useId, useState } from 'react';
import { AUTH_LINK_CLASS, AuthCard, AuthInput, AuthSubmit } from '../components/auth-page';
import { FieldError } from '../components/ui/label';
import { appStateQuery } from '../lib/queries';
import { sessionChanged, sessionProblemMessage, signIn } from '../lib/session';

export function SignInPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: appState } = useQuery(appStateQuery);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const emailId = useId();
  const passwordId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblem(null);
    try {
      await signIn({ email: email.trim(), password });
      await sessionChanged(queryClient);
      void navigate({ to: '/' });
    } catch (error) {
      setProblem(sessionProblemMessage(error));
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Sign in"
      helperText={
        appState?.needsFirstAccount ? (
          <>
            This install has no account yet.{' '}
            <Link to="/sign-up" className={AUTH_LINK_CLASS}>
              Create the admin account
            </Link>
          </>
        ) : undefined
      }
      footer={
        <div className={appState?.signUpOpen && !appState.needsFirstAccount ? 'flex w-full justify-between' : 'w-full'}>
          <Link to="/reset-password" className={AUTH_LINK_CLASS}>
            Forgot password?
          </Link>
          {appState?.signUpOpen && !appState.needsFirstAccount ? (
            <Link to="/sign-up" className={AUTH_LINK_CLASS}>
              Create account
            </Link>
          ) : null}
        </div>
      }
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
        <div>
          <label htmlFor={passwordId} className="sr-only">
            Password
          </label>
          <AuthInput
            id={passwordId}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            autoComplete="current-password"
            required
          />
        </div>
        {problem ? <FieldError>{problem}</FieldError> : null}
        <AuthSubmit pending={pending}>{pending ? 'Signing in' : 'Sign in'}</AuthSubmit>
      </form>
    </AuthCard>
  );
}
