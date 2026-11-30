// Sign-up, sign-in, sign-out and password reset, against the routes of the
// sign-in service under /api/auth. The session itself is a cookie the server
// sets, so nothing is kept here.

import type { QueryClient } from '@tanstack/react-query';
import { api, hasCode, problemMessage } from './api';

/** The fewest characters a password may have. */
export const MIN_PASSWORD_LENGTH = 8;

/** What a form says about a shorter password, before it sends and when the sign-in service turns it down. */
export const PASSWORD_TOO_SHORT = `The password is too short. Use at least ${MIN_PASSWORD_LENGTH} characters.`;

export function signUp(input: { name: string; email: string; password: string }) {
  return api('/api/auth/sign-up/email', { body: input });
}

export function signIn(input: { email: string; password: string }) {
  return api('/api/auth/sign-in/email', { body: input });
}

export function signOut() {
  return api('/api/auth/sign-out', { body: {} });
}

/** Asks for a mail with a reset link. The answer is the same whether or not the address has an account. */
export function requestPasswordReset(email: string) {
  return api('/api/auth/request-password-reset', { body: { email } });
}

export function resetPassword(input: { newPassword: string; token: string }) {
  return api('/api/auth/reset-password', { body: input });
}

/** Drops everything that was read for the session before, so the next page reads for the new one. */
export function sessionChanged(client: QueryClient): Promise<void> {
  return client.resetQueries();
}

export function sessionProblemMessage(error: unknown): string {
  if (hasCode(error, 'SIGN_UP_CLOSED')) {
    return 'This install already has its account, so sign-up is closed. Sign in with that account.';
  }
  if (hasCode(error, 'USER_ALREADY_EXISTS') || hasCode(error, 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL')) {
    return 'An account with this email address exists already. Sign in with it.';
  }
  if (hasCode(error, 'INVALID_EMAIL_OR_PASSWORD')) return 'The email address or the password is wrong.';
  if (hasCode(error, 'PASSWORD_TOO_SHORT')) return PASSWORD_TOO_SHORT;
  if (hasCode(error, 'PASSWORD_TOO_LONG')) return 'The password is too long.';
  if (hasCode(error, 'INVALID_EMAIL')) return 'Enter a valid email address.';
  if (hasCode(error, 'INVALID_TOKEN')) {
    return 'This reset link is no longer valid. A link works for one hour and only once. Ask for a new one.';
  }
  if (hasCode(error, 'RESET_PASSWORD_DISABLED')) {
    return 'This install cannot send a reset mail. The password is reset with a command on the server.';
  }
  return problemMessage(error);
}
