// The server the browser tests run against. It is the real app, made by
// `createApp`, with the built web app served the way the production server
// serves it. Three things are stand-ins, so a test needs no network: the data
// source is the in-process fake of test/fake-vexqo.ts, the hosts of images
// answer one small PNG, and the data folder is a temporary one.
//
// The routes under /e2e/ are for the tests alone. They start a fresh install,
// run the scheduler once on demand, change the fake account, set what a
// keyword search finds, set the creatives of a page, what the library says
// about a page and what a store sells, make the data source fail, and show
// the mails the install would have sent. For an install of the hosted version with
// billing, the payment provider is the fake of src/server/billing/provider.ts,
// and three more routes let it report a paid invoice or a completed top-up
// for the signed-in workspace, and set what that workspace has left.
//
// Run it from the repository's root, after `vite build`:
//
//   tsx test/e2e/server.ts
//
// E2E_PORT sets the port. The browser has to use http://127.0.0.1:<port>,
// because the sign-in service takes a POST from that origin alone.

import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { deflateSync } from 'node:zlib';
import { createAdaptorServer, type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { html } from 'hono/html';
import { createApp } from '../../src/server/app';
import { adjustBalance, billingAccountOf } from '../../src/server/billing/allowance';
import type { FakeBillingProvider } from '../../src/server/billing/provider';
import {
  accountCheckTask,
  createScheduler,
  refreshTask,
  type Scheduler,
} from '../../src/server/scheduler/scheduler';
import type { MediaAccess } from '../../src/server/tracker/media';
import type { QueueTime } from '../../src/server/vexqo/queue';
import type { AppStateResponse } from '../../src/shared/types';
import { hostedBilling, signatureOf, TEST_PLAN, type TestPlan } from '../billing';
import {
  createFakeVexqo,
  type FailOptions,
  type FakeFailure,
  type FakeVexqo,
  FIXTURE_PAGE_ID,
  type RawCreativeSpec,
  type RawPageInfoSpec,
  type RawProductSpec,
  rawCreative,
  rawPageInfo,
  rawProduct,
} from '../fake-vexqo';
import { createTestDeps } from '../helpers';
import { CLIENT_HEADER, E2E_PORT, NO_LIVE_PAGE_ID, NO_STORE_PAGE_ID, START_BALANCE } from './shared';

const PORT = Number(process.env.E2E_PORT ?? E2E_PORT);
const APP_URL = `http://127.0.0.1:${PORT}`;
const WEB_DIR = 'dist/web';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PREVIEW = process.env.HOSTED_PREVIEW === '1';
if (PREVIEW && process.env.NODE_ENV === 'production') throw new Error('The hosted preview is for local development only.');
const PREVIEW_PLAN: TestPlan = { ...TEST_PLAN, tiers: [...TEST_PLAN.tiers, {
  id: 'scale', name: 'Scale', priceId: 'price_fake_scale', monthlyPriceCents: 10000, includedUsageMicros: 120000000,
}] };

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  const chunk = new Uint8Array(8 + data.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(body, 4);
  view.setUint32(8 + data.length, crc32(body));
  return chunk;
}

/** A real PNG image of one colour, 64 pixels square, so a browser draws it. The colour follows from `seed`. */
function pngImage(seed: string): Uint8Array<ArrayBuffer> {
  const size = 64;
  let hash = 7;
  for (const letter of seed) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  const colour = [80 + (hash & 0x7f), 80 + ((hash >> 8) & 0x7f), 80 + ((hash >> 16) & 0x7f)];

  // Each row is a filter byte and then three bytes for every pixel.
  const row = new Uint8Array(1 + size * 3);
  for (let x = 0; x < size; x++) row.set(colour, 1 + x * 3);
  const pixels = new Uint8Array(row.length * size);
  for (let y = 0; y < size; y++) pixels.set(row, y * row.length);

  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 2, 0, 0, 0], 8);

  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...pngChunk('IHDR', header),
    ...pngChunk('IDAT', deflateSync(pixels)),
    ...pngChunk('IEND', new Uint8Array()),
  ]);
}

/** Every file a creative shows is answered with a small image of its own colour, and nothing is fetched. */
const media: MediaAccess = {
  fetch: async (input) => {
    const address = new URL(input instanceof Request ? input.url : String(input));
    const body = pngImage(`${address.origin}${address.pathname}`);
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': String(body.byteLength) },
    });
  },
  lookup: async () => ['203.0.113.10'],
  freeBytes: async () => Number.MAX_SAFE_INTEGER,
};

/**
 * The clock of the requests to the data source. A wait moves it on and ends
 * at once, so a run with more requests than a minute allows takes no minute.
 */
function instantClock(): QueueTime {
  let ahead = 0;
  return {
    now: () => Date.now() + ahead,
    sleep: async (ms) => {
      ahead += ms;
    },
  };
}

/** What the fake knows at the start of every install. */
function seed(fake: FakeVexqo): void {
  // The fixture page comes with the fake: five live and two stopped creatives
  // that lead to fixture-trail.example. Its products get prices here, so a
  // first load reads them.
  fake.setProduct(
    rawProduct({
      url: 'https://fixture-trail.example/products/summit-bottle',
      name: 'Summit Bottle 750ml',
      variants: [{ id: '44000000000011', price: '32.00' }],
    }),
  );
  // A search for the store's name finds the fixture page, so a store address alone gets its page proposed.
  fake.setSearch('fixture-trail', fake.page(FIXTURE_PAGE_ID).live);

  // A page whose creatives lead nowhere, so no store can be proposed for it.
  const unlinked = [1, 2, 3].map((number) => {
    const record = rawCreative({
      id: `90080070071${number}`,
      pageId: NO_STORE_PAGE_ID,
      pageName: 'Quiet Harbor Studio',
      text: `Open studio day ${number}. Come and see the kiln.`,
      title: `Open studio ${number}`,
    });
    (record.snapshot as Record<string, unknown>).link_url = null;
    return record;
  });
  fake.setPage(NO_STORE_PAGE_ID, { live: unlinked, stopped: [] });

  // A page that runs nothing now.
  fake.setPage(NO_LIVE_PAGE_ID, { live: [], stopped: [] });
}

interface Install {
  app: ReturnType<typeof createApp>;
  deps: ReturnType<typeof createTestDeps>['deps'];
  fake: FakeVexqo;
  /** The fake payment provider. An install with no billing never calls it. */
  payments: FakeBillingProvider;
  /** The tiers and top-ups the install sells. Null for an install with no billing. */
  plan: TestPlan | null;
  scheduler: Scheduler;
  /** Every mail the install sent, oldest first. It fills only when the settings have a mail server. */
  mailbox: { to: string; subject: string; text: string }[];
  cleanup(): void;
}

const indexHtml = await readFile(`${WEB_DIR}/index.html`, 'utf8').catch(() => {
  console.error(`There is no built web app in ${WEB_DIR}. Run \`pnpm build\` first.`);
  process.exit(1);
});

/** A new install on an empty database, as a server that has just been set up. */
function startInstall(settings: Record<string, string> = {}): Install {
  const fake = createFakeVexqo({
    balance: START_BALANCE,
    limits: { requests_per_minute: 600, max_concurrency: 4, daily_credit_cap: null },
  });
  seed(fake);

  const test = createTestDeps(
    {
      APP_URL,
      PORT: String(PORT),
      VEXQO_API_URL: fake.url,
      // Sign-up is limited by client address, and every browser of a test run
      // has the same one. Each test names an address of its own in this header.
      TRUSTED_CLIENT_ADDRESS_HEADER: CLIENT_HEADER,
      ...settings,
    },
    { vexqoFetch: fake.fetch, time: instantClock() },
  );
  const deps = { ...test.deps, media };
  if (PREVIEW && deps.billing) {
    const provider = deps.billing.provider;
    deps.billing.provider = {
      ...provider,
      async startSubscriptionCheckout(input) {
        const result = await provider.startSubscriptionCheckout(input);
        const tier = PREVIEW_PLAN.tiers.find((one) => one.priceId === input.priceId);
        return { ...result, url: `${APP_URL}/preview/checkout?tier=${encodeURIComponent(tier?.id ?? '')}` };
      },
      async startTopupCheckout(input) {
        const result = await provider.startTopupCheckout(input);
        return { ...result, url: `${APP_URL}/preview/checkout?amount=${input.amountCents}` };
      },
      async openPortal() { return { url: `${APP_URL}/preview/checkout?portal=1` }; },
    };
  }
  const app = createApp(deps);

  // The same two lines as the production server: files of the built web app
  // first, and its index page for every other address that is no API path.
  app.use('*', serveStatic({ root: WEB_DIR }));
  const pageHtml = PREVIEW ? indexHtml.replace('</body>', '<div style="position:fixed;bottom:8px;left:50%;transform:translateX(-50%);z-index:100;pointer-events:none;background:#1c1c1c;color:#fff;padding:6px 12px;border:1px solid #555;border-radius:8px;font:12px system-ui;white-space:nowrap">Hosted preview · Simulated data and payments</div></body>') : indexHtml;
  app.get('*', (c, next) => (c.req.path.startsWith('/api/') ? next() : c.html(pageHtml)));

  return {
    app,
    deps,
    fake,
    payments: test.payments,
    plan: deps.billing && settings.BILLING_TIERS ? (JSON.parse(settings.BILLING_TIERS) as TestPlan) : null,
    scheduler: createScheduler([accountCheckTask(deps), refreshTask(deps)]),
    mailbox: test.mailbox,
    cleanup: test.cleanup,
  };
}

let install = startInstall(PREVIEW ? { ...hostedBilling(PREVIEW_PLAN), APP_URL } : {});
if (PREVIEW) install.scheduler.start();

const server = new Hono<{ Bindings: HttpBindings }>();

// Serve the real marketing files with this test install as their hosted app.
server.get('/e2e/site/config.js', (c) => c.body(
  `window.openEcomSite = ${JSON.stringify({ appUrl: APP_URL, repositoryUrl: '' })};`,
  200,
  { 'Content-Type': 'application/javascript' },
));
server.use('/e2e/site/*', serveStatic({
  root: 'landing',
  rewriteRequestPath: (path) => path.replace('/e2e/site/', '/'),
}));

// Ends the install and starts a fresh one. `settings` adds to its environment.
// `hostedBilling` makes it an install of the hosted version that sells the
// test plan through the fake payment provider, at the address of this server.
server.post('/e2e/reset', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    settings?: Record<string, string>;
    hostedBilling?: boolean;
  };
  install.cleanup();
  install = startInstall({ ...(body.hostedBilling ? { ...hostedBilling(), APP_URL } : {}), ...body.settings });
  return c.json({ ok: true });
});

// Runs everything the scheduler has due, and answers when it is done.
// `hoursAhead` runs it as if that much time had passed.
server.post('/e2e/tick', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { hoursAhead?: number };
  await install.scheduler.tick(Date.now() + (body.hoursAhead ?? 0) * HOUR_MS);
  return c.json({ ok: true });
});

// Sets the credits the fake account has left.
server.post('/e2e/balance', async (c) => {
  const body = (await c.req.json()) as { balance: number };
  install.fake.balance = body.balance;
  return c.json({ ok: true, balance: install.fake.balance });
});

// Sets what a keyword search for `query` finds, from short descriptions of
// the creatives. `repeat` makes every load after the first start that many
// creatives early, the way a live list repeats some between two requests.
server.post('/e2e/search', async (c) => {
  const body = (await c.req.json()) as { query: string; creatives: RawCreativeSpec[]; repeat?: number };
  install.fake.setSearch(body.query, body.creatives.map(rawCreative));
  if (body.repeat) install.fake.repeatAcrossPages(body.repeat);
  return c.json({ ok: true });
});

// Sets the creatives a page runs now, the ones that stopped, or both, from
// short descriptions of them. A list that is left out stays as it is.
server.post('/e2e/page', async (c) => {
  const body = (await c.req.json()) as { pageId: string; live?: RawCreativeSpec[]; stopped?: RawCreativeSpec[] };
  const built = (specs: RawCreativeSpec[] | undefined, active: boolean) =>
    specs?.map((spec) => rawCreative({ pageId: body.pageId, active, ...spec }));
  install.fake.setPage(body.pageId, { live: built(body.live, true), stopped: built(body.stopped, false) });
  return c.json({ ok: true });
});

// Sets what the library says about a page, from a short description of it.
// `none: true` makes the data source answer no details for the page.
server.post('/e2e/page-info', async (c) => {
  const body = (await c.req.json()) as RawPageInfoSpec & { none?: boolean };
  install.fake.setPageInfo(body.pageId, body.none ? null : rawPageInfo(body));
  return c.json({ ok: true });
});

// Makes a store sell a product, or changes what it sells it for, from a short description of it.
server.post('/e2e/product', async (c) => {
  install.fake.setProduct(rawProduct((await c.req.json()) as RawProductSpec));
  return c.json({ ok: true });
});

// Makes the next request to the data source fail, or the next `times` of
// them. `cursor_expired` fails the next request that carries a cursor.
server.post('/e2e/fail', async (c) => {
  const body = (await c.req.json()) as { failure: FakeFailure } & FailOptions;
  install.fake.failNext(body.failure, { times: body.times, retryAfter: body.retryAfter, on: body.on });
  return c.json({ ok: true });
});

// The mails the install sent. Nothing is sent for real: a mail goes into this list and nowhere else.
server.get('/e2e/mailbox', (c) =>
  c.json({ mails: install.mailbox.map(({ to, subject, text }) => ({ to, subject, text })) }),
);

/** The workspace of the session a request of a test carries, as the app itself reads it. */
async function workspaceOf(cookie: string | undefined): Promise<string> {
  const response = await install.app.request('/api/app-state', { headers: { cookie: cookie ?? '' } });
  const { workspace } = (await response.json()) as AppStateResponse;
  if (!workspace) throw new Error('The request of the test carries no session');
  return workspace.id;
}

let events = 0;

/** Posts an event about a customer to the webhook route, signed as the payment provider signs it. */
async function deliverEvent(customerId: string, type: string): Promise<void> {
  events += 1;
  const record = type.replace(/^customer\.(?=.+\.)/, '').split('.').slice(0, -1).join('.');
  const body = JSON.stringify({
    id: `evt_e2e_${events}`,
    object: 'event',
    type,
    data: { object: { object: record, customer: customerId } },
  });
  const response = await install.app.request('/api/billing/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signatureOf(body) },
    body,
  });
  if (response.status !== 200) throw new Error(`The webhook answered ${response.status}: ${await response.text()}`);
}

// Lets the fake payment provider report the invoice of a subscription as
// paid for the signed-in workspace, and delivers the event. A workspace that
// has started no checkout yet starts one for `tierId` first, through the app.
server.post('/e2e/billing/invoice', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { tierId?: string };
  const cookie = c.req.header('cookie');
  const workspaceId = await workspaceOf(cookie);
  const tier = install.plan?.tiers.find((one) => one.id === (body.tierId ?? install.plan?.tiers[0]?.id));
  if (!tier) return c.json({ ok: false, message: 'The install sells no such tier.' }, 400);

  if (!install.payments.customerOf(workspaceId)) {
    const started = await install.app.request('/api/billing/checkout/subscription', {
      method: 'POST',
      headers: { cookie: cookie ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ tierId: tier.id }),
    });
    if (started.status !== 200) throw new Error(`Starting the checkout answered ${started.status}`);
  }
  const customerId = install.payments.customerOf(workspaceId);
  if (!customerId) throw new Error('The checkout made no customer');
  const periodEndAt = Date.now() + 30 * DAY_MS;
  install.payments.payInvoice(customerId, { priceId: tier.priceId, periodEndAt });
  await deliverEvent(customerId, 'invoice.paid');
  return c.json({ ok: true, periodEndAt });
});

// Lets the fake payment provider report a completed top-up payment of the
// signed-in workspace, and delivers the event.
server.post('/e2e/billing/topup', async (c) => {
  const body = (await c.req.json()) as { amountCents: number };
  const customerId = install.payments.customerOf(await workspaceOf(c.req.header('cookie')));
  if (!customerId) return c.json({ ok: false, message: 'The workspace has started no checkout.' }, 409);
  install.payments.completePayment(customerId, { amountCents: body.amountCents });
  await deliverEvent(customerId, 'checkout.session.completed');
  return c.json({ ok: true });
});

// Sets what the signed-in workspace has left of its allowance and its
// top-ups together, in millionths of a dollar, with an adjustment of the
// ledger as the command on the host writes one.
server.post('/e2e/billing/balance', async (c) => {
  const body = (await c.req.json()) as { micros: number };
  const { db, billing } = install.deps;
  if (!billing) return c.json({ ok: false, message: 'The install has no billing.' }, 409);
  const workspaceId = await workspaceOf(c.req.header('cookie'));
  const account = billingAccountOf(db, workspaceId);
  const left = (account?.allowanceMicros ?? 0) + (account?.topupMicros ?? 0);
  events += 1;
  const result = adjustBalance(
    db,
    workspaceId,
    body.micros - left,
    `e2e-${events}`,
    billing.rateMicrosPerCredit,
    Date.now(),
  );
  return c.json({ ok: result.outcome === 'applied' || body.micros === left, outcome: result.outcome });
});

if (PREVIEW) {
  server.get('/preview/checkout', (c) => {
    const tier = PREVIEW_PLAN.tiers.find((one) => one.id === c.req.query('tier'));
    const amount = Number(c.req.query('amount'));
    const topup = PREVIEW_PLAN.topups.find((one) => one.amountCents === amount);
    const portal = c.req.query('portal') === '1';
    if (!tier && !topup && !portal) return c.text('No such preview checkout', 400);
    return c.html(html`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Local payment preview</title>
      <body style="margin:0;background:#0d0d0d;color:#f2f2f2;font:16px/1.6 system-ui;display:grid;min-height:100dvh;place-items:center"><main style="max-width:440px;padding:32px">
      <h1>${portal ? 'Subscription preview' : 'Checkout preview'}</h1><p>Local testing only. No card details, real payment or external requests.</p>
      <p>${tier ? `${tier.name}: $${tier.monthlyPriceCents / 100}/month` : topup ? `$${topup.amountCents / 100} top-up` : 'The live app opens the Stripe customer portal here.'}</p>
      <form method="post" action="/preview/pay"><input type="hidden" name="tier" value="${tier?.id ?? ''}"><input type="hidden" name="amount" value="${topup?.amountCents ?? ''}"><input type="hidden" name="portal" value="${portal ? '1' : ''}">
      <button style="padding:12px 20px;border:0;border-radius:8px;cursor:pointer;font:inherit">${portal ? 'Simulate cancellation' : 'Simulate successful payment'}</button></form>
      <p><a style="color:#aaa" href="/billing?checkout=cancelled">Back to billing</a></p><p>To test tracking, use fixture-trail.example after subscribing.</p></main></body></html>`);
  });
  server.post('/preview/pay', async (c) => {
    if (c.req.header('origin') !== APP_URL) return c.text('Origin refused', 403);
    const body = await c.req.parseBody();
    const workspaceId = await workspaceOf(c.req.header('cookie'));
    const customerId = install.payments.customerOf(workspaceId);
    if (!customerId) return c.text('Start a checkout from the app first.', 409);
    const tier = PREVIEW_PLAN.tiers.find((one) => one.id === body.tier);
    const topup = PREVIEW_PLAN.topups.find((one) => one.amountCents === Number(body.amount));
    if (body.portal === '1') install.payments.endSubscription(customerId);
    else if (tier) install.payments.payInvoice(customerId, { priceId: tier.priceId, periodEndAt: Date.now() + 30 * DAY_MS });
    else if (topup) install.payments.completePayment(customerId, { amountCents: topup.amountCents });
    else return c.text('No such offer', 400);
    await deliverEvent(customerId, body.portal === '1' ? 'customer.subscription.deleted' : 'invoice.paid');
    return c.redirect(body.portal === '1' ? '/billing' : '/billing?checkout=success', 303);
  });
}

server.all('*', (c) => install.app.fetch(c.req.raw, c.env));

const listener = createAdaptorServer({ fetch: server.fetch }) as Server;
listener.listen(PORT, '127.0.0.1', () => {
  console.log(`The browser test server listens on ${APP_URL}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    listener.close();
    install.cleanup();
    process.exit(0);
  });
}
