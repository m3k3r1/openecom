// What the web app learns from its first request, with a session and without one.

import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_API_KEY } from '../../../test/fake-vexqo';
import { createTestDeps, giveVexqoKey, type SignedInUser, signUp, type TestDeps } from '../../../test/helpers';
import { dataSourceUrl } from '../../shared/name';
import type { AppStateResponse } from '../../shared/types';
import { createApp } from '../app';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };
const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'tracker@example.test',
};

let test: TestDeps;

function start(settings: Record<string, string> = {}): void {
  test = createTestDeps(settings);
}

afterEach(() => {
  test.cleanup();
});

/** Reads the app state, as `as` or with no session. */
async function appState(as?: SignedInUser): Promise<AppStateResponse> {
  const response = await createApp(test.deps).request('/api/app-state', { headers: as?.headers });
  expect(response.status).toBe(200);
  return (await response.json()) as AppStateResponse;
}

describe('GET /api/app-state with no session', () => {
  it('says a new self-hosted install still needs its first account', async () => {
    start();

    expect(await appState()).toEqual({
      mode: 'selfhost',
      signUpOpen: true,
      needsFirstAccount: true,
      passwordResetByMail: false,
      workspace: null,
    });
  });

  it('says sign-up is closed once a self-hosted install has its account', async () => {
    start();
    await signUp(test.deps);

    expect(await appState()).toEqual({
      mode: 'selfhost',
      signUpOpen: false,
      needsFirstAccount: false,
      passwordResetByMail: false,
      workspace: null,
    });
  });

  it('keeps sign-up open on the hosted version, which never waits for a first account', async () => {
    start(HOSTED);

    expect(await appState()).toMatchObject({ mode: 'hosted', signUpOpen: true, needsFirstAccount: false });

    await signUp(test.deps);

    expect(await appState()).toMatchObject({ mode: 'hosted', signUpOpen: true, needsFirstAccount: false });
  });

  it('says a password can be reset by mail when the server has a mail server', async () => {
    start(MAIL);

    expect(await appState()).toMatchObject({ passwordResetByMail: true });
  });
});

describe('GET /api/app-state with a session', () => {
  it('describes a workspace that has no key yet: it reads sample data and nothing is stopped', async () => {
    start();
    const user = await signUp(test.deps, { name: 'Mara' });

    expect((await appState(user)).workspace).toEqual({
      id: user.workspaceId,
      name: 'Mara',
      readsSampleData: true,
      hasKey: false,
      creditState: 'ok',
      creditsNeeded: null,
      buyCreditsUrl: dataSourceUrl,
    });
  });

  it('says a workspace with a key has one, and that it reads its own data', async () => {
    start();
    const user = await signUp(test.deps);
    giveVexqoKey(test.deps, user.workspaceId, FAKE_API_KEY);

    expect((await appState(user)).workspace).toMatchObject({ hasKey: true, readsSampleData: false });
  });

  it('says a workspace on the hosted version has no key of its own, since the server has the key there', async () => {
    start({ ...HOSTED, VEXQO_API_KEY: FAKE_API_KEY });
    const user = await signUp(test.deps);

    expect((await appState(user)).workspace).toMatchObject({ hasKey: false });
  });
});
