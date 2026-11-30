// The hosted version with billing, in the browser: what an account sees
// before it subscribes, the billing page with its checkouts and their
// returns, a balance that is used up, and the data provider being
// unavailable. The data source is the fake Vexqo and the payment provider is
// the fake one, which takes no money and reaches nothing. Its payment pages
// are at an address outside the app, so a test answers that address itself.

import type { Page } from '@playwright/test';
import {
  control,
  createAdmin,
  expect,
  saveKey,
  startHostedAccount,
  subscribe,
  test,
  trackCompetitor,
} from './fixtures';
import { BASE_URL, STORE_DOMAIN, STORE_PAGE_ID, STORE_PAGE_NAME } from './shared';

// What one credit costs an account of the test install, in millionths of a dollar. It is the default of the setting.
const RATE = 3136;

test('hosted signup goes straight to plans without asking for an API key', async ({ page }) => {
  await control(page.request, 'reset', { hostedBilling: true });
  const offers = await page.request.get('/api/plans');
  expect(offers.headers()['access-control-allow-origin']).toBe('*');
  expect(await offers.json()).toMatchObject({ available: true, tiers: [{ id: 'starter' }, { id: 'growth' }] });
  expect(await offers.text()).not.toContain('price_fake');
  await page.goto('/sign-up');
  await page.getByLabel('Name', { exact: true }).fill('Hosted Customer');
  await page.getByLabel('Email address', { exact: true }).fill('hosted-new@example.test');
  await page.getByLabel('Password', { exact: true }).fill('a long preview password');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(`${BASE_URL}/billing`);
  await expect(page.getByRole('button', { name: 'Subscribe to Starter' })).toBeVisible();
});

const CHECKOUT_ADDRESS = /^https:\/\/pay\.example\.test\/checkout\/cs_fake_\d+$/;
const PORTAL_ADDRESS = /^https:\/\/pay\.example\.test\/portal\/cus_fake_\d+$/;

/** What a number of credits costs at the rate of the test install, as the app writes it. */
function dollars(credits: number): string {
  const micros = credits * RATE;
  if (micros > 0 && micros < 10_000) return 'less than $0.01';
  return `$${(Math.round(micros / 10_000) / 100).toFixed(2)}`;
}

/** Answers the pages of the fake payment provider, which exist nowhere, with a page of the test's own. */
async function answerPaymentPages(page: Page): Promise<void> {
  await page.route('https://pay.example.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>The payment page of the test</h1>' }),
  );
}

const checkoutNotice = (page: Page) => page.locator('[data-slot="checkout-return"]');
const stat = (page: Page, slot: string) => page.locator(`[data-slot="billing-usage"] [data-slot="${slot}"] dd`).first();

/** Opens the billing page as the browser returns from a paid checkout, and waits until it has read the billing state. */
async function returnFromCheckout(page: Page): Promise<void> {
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/billing');
  await page.goto('/billing?checkout=success');
  await read;
  // The page asks again while it waits. A second answer shows that it did not take the first for the payment.
  await page.waitForResponse((response) => new URL(response.url()).pathname === '/api/billing');
}

test('a new hosted account sees sample data, the notice offers "Subscribe", and adding and searching are disabled with that reason', async ({
  page,
}) => {
  await startHostedAccount(page);

  await page.goto('/');
  const cards = page.locator('[data-slot="competitor-card"]');
  await expect(cards).toHaveCount(3);
  await expect(cards.locator('[data-mark="sample"]')).toHaveText(['Sample', 'Sample', 'Sample']);

  const notice = page.locator('[data-slot="alert"][data-state="hosted_not_subscribed"]');
  await expect(notice).toContainText('You are looking at sample data. Subscribe to track your own competitors.');
  await expect(notice.getByRole('link')).toHaveText(['Subscribe']);

  const add = page.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription('Subscribe to add competitors.');

  await page.goto('/discover');
  const search = page.getByRole('button', { name: 'Search' });
  await expect(search).toBeDisabled();
  await expect(search).toHaveAccessibleDescription('Subscribe to add competitors.');
  // The cost of a search is in credits with its dollar amount beside them.
  await expect(page.locator('[data-slot="search-cost"]')).toHaveText(`3 credits (${dollars(3)}) a search`);

  // The one action of the notice leads to the billing page, which the sidebar lists as well.
  await page.locator('[data-slot="alert"][data-state]').getByRole('link', { name: 'Subscribe' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/billing`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Billing');
  await expect(
    page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Billing' }),
  ).toHaveAttribute('aria-current', 'page');
});

test('the billing page shows the tiers with their prices and included usage, and Subscribe sends the browser to the checkout address', async ({
  page,
}) => {
  await startHostedAccount(page);
  await answerPaymentPages(page);

  await page.goto('/billing');
  const tiers = page.locator('[data-slot="billing-tier"]');
  await expect(tiers.getByRole('heading')).toHaveText(['Starter', 'Growth']);
  await expect(tiers.locator('[data-slot="tier-price"]')).toHaveText(['$10.00', '$30.00']);
  await expect(tiers.locator('[data-slot="tier-usage"]')).toHaveText([
    'Includes $10.00 of usage each month, about 3,188 credits.',
    'Includes $36.00 of usage each month, about 11,479 credits.',
  ]);
  // One action for each tier, and none to manage a subscription that does not exist.
  await expect(tiers.getByRole('button')).toHaveText(['Subscribe', 'Subscribe']);
  await expect(page.getByRole('button', { name: 'Manage subscription' })).toHaveCount(0);

  // The usage region says what one credit costs, and the top-ups wait for a subscription.
  await expect(page.locator('[data-slot="billing-rate"]')).toContainText('One credit costs $0.003136.');
  const buy = page.getByRole('button', { name: 'Buy a $10.00 top-up' });
  await expect(buy).toBeDisabled();
  await expect(buy).toHaveAccessibleDescription('A top-up needs an active subscription.');

  const started = page.waitForRequest((request) => request.url().endsWith('/api/billing/checkout/subscription'));
  await page.getByRole('button', { name: 'Subscribe to Growth' }).click();
  expect((await started).postDataJSON()).toEqual({ tierId: 'growth' });
  await page.waitForURL(CHECKOUT_ADDRESS);
  await expect(page.getByRole('heading')).toHaveText('The payment page of the test');
});

test('a return with checkout=success shows "Confirming payment", and once the paid invoice is delivered the page shows the tier, the allowance and the period end, and the watchlist is the account\'s own', async ({
  page,
}) => {
  await startHostedAccount(page);
  await answerPaymentPages(page);
  await page.goto('/billing');
  await page.getByRole('button', { name: 'Subscribe to Starter' }).click();
  await page.waitForURL(CHECKOUT_ADDRESS);

  // The browser is back before the server has heard of the payment.
  await returnFromCheckout(page);
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirming');
  await expect(checkoutNotice(page)).toContainText('Confirming payment');
  await expect(page.locator('[data-slot="billing-tier"]')).toHaveCount(2);
  await expect(page.locator('[data-slot="billing-plan"]')).toHaveCount(0);

  // The payment provider reports the invoice as paid, and the page finds out by itself.
  const paid = await page.request.post('/e2e/billing/invoice', { data: { tierId: 'starter' } });
  const { periodEndAt } = (await paid.json()) as { periodEndAt: number };

  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirmed');
  await expect(checkoutNotice(page)).toContainText('Payment confirmed');
  await expect(page).toHaveURL(`${BASE_URL}/billing`);

  const plan = page.locator('[data-slot="billing-plan"]');
  await expect(plan.locator('[data-slot="plan-name"]')).toHaveText('Starter');
  await expect(plan.locator('[data-slot="badge"]')).toHaveText('Active');
  await expect(page.locator('[data-slot="billing-tier"]')).toHaveCount(0);
  await expect(stat(page, 'allowance')).toHaveText('$10.00');
  await expect(stat(page, 'topup-balance')).toHaveText('$0.00');
  const periodEnd = await page.evaluate(
    (at) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(at),
    periodEndAt,
  );
  await expect(stat(page, 'period-end')).toHaveText(periodEnd);
  await expect(page.locator('[data-slot="billing-rate"]')).toHaveText(
    'One credit costs $0.003136. Your balance of $10.00 comes to about 3,188 credits.',
  );

  // The sample data is gone: the watchlist is the account's own, and empty, and nothing stands in the way.
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Watchlist' }).click();
  await expect(page.getByText('No competitors yet')).toBeVisible();
  await expect(page.locator('[data-slot="competitor-card"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="alert"][data-state]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add competitor' }).first()).toBeEnabled();
});

test('a return with checkout=cancelled says nothing was charged', async ({ page }) => {
  await startHostedAccount(page);

  await page.goto('/billing?checkout=cancelled');

  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'cancelled');
  await expect(checkoutNotice(page)).toContainText('The checkout was cancelled');
  await expect(checkoutNotice(page)).toContainText('Nothing was charged.');
  // The account is where it was: the plans are still on offer.
  await expect(page.locator('[data-slot="billing-tier"]')).toHaveCount(2);
});

test('a payment that does not show within two minutes stops the page from asking, and "Check again" asks anew', async ({
  page,
}) => {
  await startHostedAccount(page);
  // The clock of the page is the test's to move.
  await page.clock.install();

  await page.goto('/billing?checkout=success');
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirming');

  await page.clock.fastForward('02:01');
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'slow');
  await expect(checkoutNotice(page)).toContainText('The payment is not confirmed yet');
  await expect(checkoutNotice(page)).toContainText('You are not charged again while you wait.');

  // It asks no more by itself, however long the page stays open.
  let asked = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/billing') asked += 1;
  });
  await page.clock.fastForward('00:30');
  expect(asked).toBe(0);

  // The payment arrives in the meantime, and the page finds it when it is told to look.
  await subscribe(page);
  await checkoutNotice(page).getByRole('button', { name: 'Check again' }).click();
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirming');
  await page.clock.fastForward('00:03');
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirmed');
  await expect(page.locator('[data-slot="billing-plan"] [data-slot="plan-name"]')).toHaveText('Starter');
});

test('a subscribed account buys a top-up, and after delivery the top-up balance shows', async ({ page }) => {
  await startHostedAccount(page);
  await subscribe(page);
  await answerPaymentPages(page);

  await page.goto('/billing');
  await expect(stat(page, 'topup-balance')).toHaveText('$0.00');
  const started = page.waitForRequest((request) => request.url().endsWith('/api/billing/checkout/topup'));
  await page.getByRole('button', { name: 'Buy a $25.00 top-up' }).click();
  expect((await started).postDataJSON()).toEqual({ topupId: 'topup-25' });
  await page.waitForURL(CHECKOUT_ADDRESS);

  // The subscription was active all along, so the page waits for the balance to grow.
  await returnFromCheckout(page);
  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirming');
  await expect(stat(page, 'topup-balance')).toHaveText('$0.00');

  await control(page.request, 'billing/topup', { amountCents: 2500 });

  await expect(checkoutNotice(page)).toHaveAttribute('data-return', 'confirmed');
  await expect(checkoutNotice(page)).toContainText('The top-up is in your balance.');
  await expect(stat(page, 'topup-balance')).toHaveText('$25.00');
  await expect(stat(page, 'allowance')).toHaveText('$10.00');
  await expect(page.locator('[data-slot="billing-rate"]')).toContainText('Your balance of $35.00 comes to');
  await expect(page).toHaveURL(`${BASE_URL}/billing`);
});

test('an account whose balance is used up sees the notice with "Top up", its timelines still open, and adding is disabled with that reason', async ({
  page,
}) => {
  await startHostedAccount(page);
  await subscribe(page);
  const id = await trackCompetitor(page);

  // Nothing is left of the allowance, and the next scheduled refresh is turned down for it.
  await control(page.request, 'billing/balance', { micros: 0 });
  await control(page.request, 'tick', { hoursAhead: 25 });

  await page.goto('/');
  const notice = page.locator('[data-slot="alert"][data-state="hosted_balance_used_up"]');
  await expect(notice).toContainText('Your allowance and your top-up balance are used up, so refreshes are stopped.');
  await expect(notice).toContainText('Your history stays readable.');
  await expect(notice.getByRole('link')).toHaveText(['Top up']);
  await expect(notice.getByRole('link', { name: 'Top up' })).toHaveAttribute('href', '/billing');
  // No word of it is about a key or about an account at the data source.
  await expect(notice).not.toContainText(/key|Vexqo/i);

  const add = page.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription('Your balance is used up. Top up to add competitors.');

  // What the app has stored stays readable.
  await page.goto(`/competitors/${id}`);
  await expect(notice).toBeVisible();
  const timeline = page.locator('[data-slot="timeline"]');
  await timeline.getByRole('button', { name: /Loaded when added/ }).click();
  await expect(timeline.locator('[data-slot="timeline-entry"]').first()).toBeVisible();
  await page.getByRole('tab', { name: /Live ads/ }).click();
  await expect(page.locator('[data-slot="creative-card"]').first()).toBeVisible();

  // The action leads to where a top-up is bought.
  await notice.getByRole('link', { name: 'Top up' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/billing`);
  await expect(stat(page, 'allowance')).toHaveText('$0.00');
  await expect(page.getByRole('button', { name: 'Buy a $10.00 top-up' })).toBeEnabled();
});

test('a search and a lookup that the balance does not cover say so in words about the balance, with "Top up" as the action', async ({
  page,
}) => {
  await startHostedAccount(page);
  await subscribe(page);
  // The balance pays for one credit and a half. A search can cost three, and so can a lookup.
  await control(page.request, 'billing/balance', { micros: RATE + RATE / 2 });
  await control(page.request, 'search', { query: 'tent', creatives: [{ id: '880000000001' }] });

  await page.goto('/discover');
  await page.getByLabel('Keyword').fill('tent');
  await page.getByRole('button', { name: 'Search' }).click();

  const problem = page.locator('[data-slot="discover-problem"]');
  await expect(problem).toHaveAttribute('data-problem', 'balance_used_up');
  await expect(problem).toContainText('Your balance does not cover this search');
  await expect(problem).toContainText('so nothing was searched');
  await expect(problem.locator('dd')).toHaveText([
    `up to 3 credits (${dollars(3)})`,
    `1 credit (${dollars(1)})`,
  ]);
  await expect(problem).not.toContainText(/key|Vexqo/i);
  await expect(problem.getByRole('link', { name: 'Top up' })).toHaveAttribute('href', '/billing');
  await expect(problem.getByRole('link', { name: 'Buy credits' })).toHaveCount(0);

  // The add flow says the same about a lookup.
  await page.goto('/');
  await page.getByRole('button', { name: 'Add competitor' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Facebook page').fill(STORE_PAGE_ID);
  await dialog.getByRole('button', { name: 'Look up' }).click();
  const shortfall = dialog.locator('[data-step="credit_shortfall"]');
  await expect(shortfall.getByRole('heading')).toHaveText('Your balance does not cover this lookup');
  await expect(shortfall).not.toContainText(/key|Vexqo/i);
  await expect(shortfall.getByRole('link', { name: 'Buy credits' })).toHaveCount(0);
  await shortfall.getByRole('link', { name: 'Top up' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/billing`);
});

test('"Manage subscription" sends the browser to the portal address', async ({ page }) => {
  await startHostedAccount(page);
  await subscribe(page);
  await answerPaymentPages(page);

  await page.goto('/billing');
  await page.getByRole('button', { name: 'Manage subscription' }).click();

  await page.waitForURL(PORTAL_ADDRESS);
  await expect(page.getByRole('heading')).toHaveText('The payment page of the test');
});

test('with the data provider unavailable the notice says so and offers no action', async ({ page }) => {
  await startHostedAccount(page);
  await subscribe(page);
  const id = await trackCompetitor(page);

  // The data source turns the key of the server down, on the next refresh of the account.
  await control(page.request, 'fail', { failure: 'key_refused', times: 20 });
  await control(page.request, 'tick', { hoursAhead: 25 });

  await page.goto('/');
  const notice = page.locator('[data-slot="alert"][data-state="hosted_provider_unavailable"]');
  await expect(notice).toContainText('The data provider is unavailable, so refreshes are stopped.');
  await expect(notice).toContainText('Tracking resumes by itself, and there is nothing you need to do.');
  await expect(notice.getByRole('link')).toHaveCount(0);
  await expect(notice.getByRole('button')).toHaveCount(0);
  // The key and its account are the operator's, so the notice names neither.
  await expect(notice).not.toContainText(/key|credit|Vexqo/i);

  // The history stays readable.
  await page.goto(`/competitors/${id}`);
  await expect(notice).toBeVisible();
  await page.locator('[data-slot="timeline"]').getByRole('button', { name: /Loaded when added/ }).click();
  await expect(page.locator('[data-slot="timeline-entry"]').first()).toBeVisible();
});

test('on a self-hosted install there is no Billing item, /billing shows the not-found state, and an estimate is in credits alone', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);

  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(navigation.getByRole('link')).toHaveText(['Watchlist', 'Discover', 'Usage', 'Settings']);
  await expect(navigation.getByRole('link', { name: 'Billing' })).toHaveCount(0);

  await page.goto('/billing');
  await expect(page.getByText('No such page')).toBeVisible();
  await expect(page.getByText('This address leads to no page of the app.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Billing' })).toHaveCount(0);
  // The install has no billing route to ask, and the page asked none.
  expect((await page.request.get('/api/billing')).status()).toBe(404);

  // With no billing, nothing in the app speaks of dollars.
  await page.goto('/discover');
  await expect(page.locator('[data-slot="search-cost"]')).toHaveText('3 credits a search');
  await page.goto('/');
  await page.getByRole('button', { name: 'Add competitor' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Facebook page').fill(STORE_PAGE_ID);
  await dialog.getByLabel('Store address').fill(STORE_DOMAIN);
  await dialog.getByRole('button', { name: 'Look up' }).click();
  const estimate = dialog.locator('[data-step="preview"] [data-slot="estimate"]');
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  await expect(estimate.locator('[data-slot="credit-dollars"]')).toHaveCount(0);
  await expect(estimate).not.toContainText('$');
});

test("the add flow's preview on a hosted account shows credits with a dollar amount beside them", async ({ page }) => {
  await startHostedAccount(page);
  await subscribe(page);

  await page.goto('/');
  await page.getByRole('button', { name: 'Add competitor' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Facebook page').fill(STORE_PAGE_ID);
  await dialog.getByLabel('Store address').fill(STORE_DOMAIN);
  const lookedUp = page.waitForResponse((response) => response.url().endsWith('/api/competitors/preview'));
  await dialog.getByRole('button', { name: 'Look up' }).click();
  const { preview } = (await (await lookedUp).json()) as {
    preview: { estimate: { perRun: number; firstLoad: number; perMonth: number } };
  };

  const review = dialog.locator('[data-step="preview"]');
  const estimate = review.locator('[data-slot="estimate"]');
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  const { perRun, firstLoad, perMonth } = preview.estimate;
  await expect(estimate.locator('[data-slot="estimate-figure"]')).toHaveText([
    String(perRun),
    String(firstLoad),
    String(perMonth),
  ]);
  await expect(estimate.locator('[data-slot="credit-dollars"]')).toHaveText([
    dollars(perRun),
    dollars(firstLoad),
    dollars(perMonth),
  ]);
  // A month of refreshes costs more than a cent, so the amount is a real one and not a floor.
  expect(dollars(perMonth)).toMatch(/^\$\d+\.\d\d$/);

  // The same holds once the competitor is added: its schedule and the usage page give both.
  await review.getByRole('button', { name: 'Add competitor' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(STORE_PAGE_NAME);
  await control(page.request, 'tick');
  await page.goto('/usage');
  const row = page.locator('[data-slot="usage-estimates"] tbody tr').first();
  await expect(row).toContainText(STORE_PAGE_NAME);
  await expect(row.locator('[data-slot="credit-dollars"]').first()).toHaveText(/^(\$\d+\.\d\d|less than \$0\.01)$/);
  await expect(page.locator('[data-slot="usage-figures"] [data-slot="credit-dollars"]')).toHaveCount(3);
});
