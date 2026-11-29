// The settings of a workspace: reading them, saving and removing the API key
// of the data source, and changing the name and the time zone.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeVexqo, type FakeVexqo } from '../../../test/fake-vexqo';
import { createTestDeps, type SignedInUser, signUp, type TestDeps } from '../../../test/helpers';
import type {
  ApiError,
  AppStateResponse,
  CompetitorListResponse,
  KeySavedResponse,
  SettingsResponse,
} from '../../shared/types';
import { createApp } from '../app';
import { decryptSecret } from '../db/crypto';
import { workspace } from '../db/schema';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };
const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'tracker@example.test',
};

let test: TestDeps;
let fake: FakeVexqo;
let app: ReturnType<typeof createApp>;
let user: SignedInUser;

/** A new server on a new fake, with one signed-in user whose workspace has no key. */
async function start(settings: Record<string, string> = {}): Promise<void> {
  fake = createFakeVexqo();
  test = createTestDeps(settings, { vexqoFetch: fake.fetch });
  app = createApp(test.deps);
  user = await signUp(test.deps, { name: 'Mara' });
}

beforeEach(() => start());

afterEach(() => {
  test.cleanup();
});

async function send(method: string, path: string, body?: unknown, as: SignedInUser | null = user): Promise<Response> {
  return app.request(path, {
    method,
    headers: { ...as?.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function readSettings(): Promise<SettingsResponse> {
  const response = await send('GET', '/api/settings');
  expect(response.status).toBe(200);
  return (await response.json()) as SettingsResponse;
}

/** The answer of a request that was turned down. */
async function refusal(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

function saveKey(key: string): Promise<Response> {
  return send('PUT', '/api/settings/key', { key });
}

/** The workspace's row, as the database holds it. */
function stored() {
  const row = test.deps.db.select().from(workspace).where(eq(workspace.id, user.workspaceId)).get();
  if (!row) throw new Error('The workspace is gone');
  return row;
}

function setWorkspace(values: Partial<typeof workspace.$inferInsert>): void {
  test.deps.db.update(workspace).set(values).where(eq(workspace.id, user.workspaceId)).run();
}

async function creditState(): Promise<string | undefined> {
  const response = await send('GET', '/api/app-state');
  return ((await response.json()) as AppStateResponse).workspace?.creditState;
}

describe('GET /api/settings', () => {
  it('shows a new workspace its name, the time zone UTC, no key, nothing stopped and no mail server', async () => {
    expect(await readSettings()).toEqual({
      workspace: { name: 'Mara', timeZone: 'UTC' },
      key: { stored: false, mask: null },
      creditState: 'ok',
      creditsNeeded: null,
      mailConfigured: false,
    });
  });

  it('says mail is configured when the server has a mail server', async () => {
    test.cleanup();
    await start(MAIL);

    expect(await readSettings()).toMatchObject({ mailConfigured: true });
  });

  it('shows why refreshes are stopped, and the credits that are needed', async () => {
    setWorkspace({ creditState: 'out_of_credits', creditsNeeded: 10, creditStateAt: Date.now() });

    expect(await readSettings()).toMatchObject({ creditState: 'out_of_credits', creditsNeeded: 10 });
  });
});

describe('PUT /api/settings/key', () => {
  it('stores nothing and says the key was refused when the data source does not accept it', async () => {
    const answer = await refusal(await saveKey('vx_live_not_the_key_of_the_fake'));

    expect(answer).toMatchObject({ status: 409, code: 'KEY_REFUSED' });
    expect(stored().vexqoKeyEncrypted).toBeNull();
    expect((await readSettings()).key).toEqual({ stored: false, mask: null });
    // The key was put to the data source, in a read of the account, which costs nothing.
    expect(fake.requests).toMatchObject([{ route: 'account', status: 401 }]);
  });

  it('keeps the key it has when the new one is refused', async () => {
    await saveKey(fake.apiKey);

    await saveKey('vx_live_not_the_key_of_the_fake');

    expect(decryptSecret(stored().vexqoKeyEncrypted ?? '', test.deps.env.APP_SECRET)).toBe(fake.apiKey);
  });

  it('stores a key the data source accepts, encrypted, and returns the balance and the plan', async () => {
    fake.balance = 321;

    const response = await saveKey(fake.apiKey);

    expect(response.status).toBe(200);
    expect((await response.json()) as KeySavedResponse).toEqual({
      key: { stored: true, mask: '••••only' },
      plan: 'trial',
      balance: 321,
      creditState: 'ok',
      creditsNeeded: null,
    });
    const kept = stored().vexqoKeyEncrypted ?? '';
    expect(kept).not.toContain(fake.apiKey);
    expect(decryptSecret(kept, test.deps.env.APP_SECRET)).toBe(fake.apiKey);
  });

  it('shows the mask of the key in the settings afterwards, and never the key', async () => {
    const saved = await saveKey(fake.apiKey);
    const read = await send('GET', '/api/settings');
    const texts = [await saved.text(), await read.text()];

    expect(JSON.parse(texts[1] ?? '')).toMatchObject({ key: { stored: true, mask: '••••only' } });
    for (const text of texts) expect(text).not.toContain(fake.apiKey);
  });

  it('takes a key with spaces around it, as a paste often has', async () => {
    const response = await saveKey(`  ${fake.apiKey}\n`);

    expect(response.status).toBe(200);
    expect(decryptSecret(stored().vexqoKeyEncrypted ?? '', test.deps.env.APP_SECRET)).toBe(fake.apiKey);
  });

  it('gives a workspace that saved a key no sample competitor any more', async () => {
    const watchlist = async () => {
      const response = await send('GET', '/api/competitors');
      return ((await response.json()) as CompetitorListResponse).competitors;
    };
    expect((await watchlist()).map((one) => one.isSample)).toEqual([true, true, true]);

    await saveKey(fake.apiKey);

    expect(await watchlist()).toEqual([]);
  });

  it('ends a refused key at once when the data source accepts the new one', async () => {
    setWorkspace({ creditState: 'key_refused', creditStateAt: Date.now() });

    const response = await saveKey(fake.apiKey);

    expect((await response.json()) as KeySavedResponse).toMatchObject({ creditState: 'ok' });
    expect(await creditState()).toBe('ok');
  });

  it('leaves out of credits set until the account of the key covers what the refused request needed', async () => {
    setWorkspace({ creditState: 'out_of_credits', creditsNeeded: 10, creditStateAt: Date.now() });
    fake.balance = 9;

    const short = await saveKey(fake.apiKey);

    expect((await short.json()) as KeySavedResponse).toMatchObject({
      balance: 9,
      creditState: 'out_of_credits',
      creditsNeeded: 10,
    });
    expect(await creditState()).toBe('out_of_credits');

    fake.balance = 10;
    const covered = await saveKey(fake.apiKey);

    expect((await covered.json()) as KeySavedResponse).toMatchObject({ creditState: 'ok', creditsNeeded: null });
  });

  it('takes one credit as enough when the refused request did not say what it needed', async () => {
    setWorkspace({ creditState: 'out_of_credits', creditsNeeded: null, creditStateAt: Date.now() });
    fake.balance = 0;

    const empty = await saveKey(fake.apiKey);

    expect((await empty.json()) as KeySavedResponse).toMatchObject({ creditState: 'out_of_credits' });

    fake.balance = 1;
    const one = await saveKey(fake.apiKey);

    expect((await one.json()) as KeySavedResponse).toMatchObject({ creditState: 'ok' });
  });

  it('is refused on the hosted version, before the data source is asked anything', async () => {
    test.cleanup();
    await start(HOSTED);

    const answer = await refusal(await saveKey(fake.apiKey));

    expect(answer).toMatchObject({ status: 403, code: 'SELF_HOSTED_ONLY' });
    expect(stored().vexqoKeyEncrypted).toBeNull();
    expect(fake.requests).toEqual([]);
  });

  it('turns down a request with no key in it', async () => {
    expect(await refusal(await send('PUT', '/api/settings/key', {}))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
    expect(await refusal(await saveKey('   '))).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect(fake.requests).toEqual([]);
  });
});

describe('DELETE /api/settings/key', () => {
  it('is refused on the hosted version, where a workspace has no key and its state is not its own to end', async () => {
    test.cleanup();
    await start(HOSTED);
    setWorkspace({ creditState: 'out_of_credits', creditsNeeded: 10, creditStateAt: Date.now() });

    const answer = await refusal(await send('DELETE', '/api/settings/key'));

    expect(answer).toMatchObject({ status: 403, code: 'SELF_HOSTED_ONLY' });
    expect(stored()).toMatchObject({ creditState: 'out_of_credits', creditsNeeded: 10 });
  });

  it('removes the key, and with it the state of its account', async () => {
    await saveKey(fake.apiKey);
    setWorkspace({ creditState: 'key_refused', creditStateAt: Date.now() });

    const response = await send('DELETE', '/api/settings/key');

    expect(response.status).toBe(204);
    expect(stored().vexqoKeyEncrypted).toBeNull();
    expect(await readSettings()).toMatchObject({ key: { stored: false, mask: null }, creditState: 'ok' });
  });
});

describe('PATCH /api/settings', () => {
  it('changes the name of the workspace and its time zone', async () => {
    const response = await send('PATCH', '/api/settings', { name: '  Northwind  ', timeZone: 'Europe/Lisbon' });

    expect(response.status).toBe(200);
    expect(((await response.json()) as SettingsResponse).workspace).toEqual({
      name: 'Northwind',
      timeZone: 'Europe/Lisbon',
    });
    expect((await readSettings()).workspace).toEqual({ name: 'Northwind', timeZone: 'Europe/Lisbon' });
  });

  it('changes one of the two and leaves the other', async () => {
    await send('PATCH', '/api/settings', { timeZone: 'America/New_York' });

    expect((await readSettings()).workspace).toEqual({ name: 'Mara', timeZone: 'America/New_York' });
  });

  it.each(['Mars/Olympus', '+02:00', 'lisbon', ''])(
    'turns down the time zone "%s", which is no IANA name, and changes nothing',
    async (timeZone) => {
      const answer = await refusal(await send('PATCH', '/api/settings', { timeZone }));

      expect(answer).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
      expect((await readSettings()).workspace.timeZone).toBe('UTC');
    },
  );

  it('turns down an empty name', async () => {
    const answer = await refusal(await send('PATCH', '/api/settings', { name: '  ' }));

    expect(answer).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect((await readSettings()).workspace.name).toBe('Mara');
  });
});

describe('the settings routes', () => {
  it.each([
    ['GET', '/api/settings'],
    ['PATCH', '/api/settings'],
    ['PUT', '/api/settings/key'],
    ['DELETE', '/api/settings/key'],
  ])('answer 401 to %s %s with no session', async (method, path) => {
    const response = await send(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}, null);

    expect(await refusal(response)).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });
});
