// The test function of the browser tests, and the short ways a test sets an
// install up: make the account, save the key, add a competitor, sign out.

import { type APIRequestContext, test as base, expect, type Locator, type Page } from '@playwright/test';
import { FAKE_API_KEY } from '../fake-vexqo';
import { BASE_URL, CLIENT_HEADER, STORE_DOMAIN, STORE_PAGE_ID, STORE_PAGE_NAME } from './shared';

export const ADMIN = { name: 'Site Admin', email: 'admin@example.test', password: 'a long test password' };

let clients = 0;

/**
 * Every test starts on a fresh install with an empty database, and its
 * requests carry a client address of their own, so the sign-up limit of one
 * address never counts two tests together.
 */
export const test = base.extend({
  // Playwright reads the fixtures a function needs from this pattern, so it stays a pattern with none.
  extraHTTPHeaders: async ({}, use) => {
    clients += 1;
    await use({ [CLIENT_HEADER]: `10.20.${(clients >> 8) & 255}.${clients & 255}` });
  },
  page: async ({ page }, use) => {
    await control(page.request, 'reset');
    await use(page);
  },
});

export { expect };

/** Calls one of the test server's own routes under /e2e/. */
export async function control(request: APIRequestContext, route: string, body: unknown = {}): Promise<void> {
  const response = await request.post(`/e2e/${route}`, { data: body });
  expect(response.ok(), `/e2e/${route} answered ${response.status()}`).toBe(true);
}

async function send(page: Page, method: 'post' | 'put' | 'patch', path: string, data: unknown) {
  // The sign-in service takes a POST only from the origin of the app. A browser sends that by itself.
  const response = await page.request[method](path, { data, headers: { Origin: BASE_URL } });
  expect(response.ok(), `${method.toUpperCase()} ${path} answered ${response.status()}: ${await response.text()}`).toBe(
    true,
  );
  return response;
}

/** Makes the install's one account through the sign-up route. The page's browser is signed in afterwards. */
export async function createAdmin(page: Page): Promise<void> {
  await send(page, 'post', '/api/auth/sign-up/email', ADMIN);
}

/** Saves the fake's API key for the signed-in workspace, through the settings route. */
export async function saveKey(page: Page): Promise<void> {
  await send(page, 'put', '/api/settings/key', { key: FAKE_API_KEY });
}

/** An account of the hosted version. The install takes any number of them. */
export const MEMBER = { name: 'Store Owner', email: 'owner@example.test', password: 'a long test password' };

/**
 * Starts the install again as the hosted version with billing, on the fake
 * payment provider, and signs a new account up. The page's browser is signed
 * in afterwards, with no subscription.
 */
export async function startHostedAccount(page: Page, settings: Record<string, string> = {}): Promise<void> {
  await control(page.request, 'reset', { hostedBilling: true, settings });
  await send(page, 'post', '/api/auth/sign-up/email', MEMBER);
}

/**
 * Subscribes the signed-in account to a tier: the fake payment provider
 * reports the invoice as paid, and the event is delivered. The first tier of
 * the test plan when none is named.
 */
export async function subscribe(page: Page, tierId?: string): Promise<void> {
  await control(page.request, 'billing/invoice', { tierId });
}

/** Signs the page's browser out, so it is a visitor again. */
export async function signOut(page: Page): Promise<void> {
  await send(page, 'post', '/api/auth/sign-out', {});
}

/**
 * Adds a competitor through the API and runs its first load. Returns its id.
 * The page's browser has to be signed in, with a key saved.
 */
export async function trackCompetitor(
  page: Page,
  competitor: { pageId?: string; pageName?: string; store?: string } = {
    pageId: STORE_PAGE_ID,
    pageName: STORE_PAGE_NAME,
    store: STORE_DOMAIN,
  },
): Promise<string> {
  const response = await send(page, 'post', '/api/competitors', competitor);
  const { competitor: added } = (await response.json()) as { competitor: { id: string } };
  await control(page.request, 'tick');
  return added.id;
}

/** Waits until every image under `scope` is drawn, and returns how many there are. */
export async function expectImagesDrawn(scope: Locator): Promise<number> {
  const images = scope.locator('img');
  const count = await images.count();
  for (let index = 0; index < count; index++) {
    const image = images.nth(index);
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
  }
  return count;
}
