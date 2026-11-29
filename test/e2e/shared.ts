// What the browser tests and their server agree on: the port, and the pages
// and the store the fake data source knows. It imports nothing but the fake,
// so the server can load it without the test runner.

import { FIXTURE_PAGE_ID } from '../fake-vexqo';

export const E2E_PORT = 4319;
export const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

/** The header a test names its client address in, for the limits of the sign-in service. */
export const CLIENT_HEADER = 'X-E2E-Client';

/** The credits the fake account starts with. */
export const START_BALANCE = 5000;

/** A page whose ads lead to the store `fixture-trail.example`. */
export const STORE_PAGE_ID = FIXTURE_PAGE_ID;
export const STORE_PAGE_NAME = 'Fixture Trail Co';
export const STORE_DOMAIN = 'fixture-trail.example';

/** A page whose ads lead nowhere, so no store is proposed for it. */
export const NO_STORE_PAGE_ID = '700100200777';
export const NO_STORE_PAGE_NAME = 'Quiet Harbor Studio';

/** A page that runs no ads. */
export const NO_LIVE_PAGE_ID = '700100200888';

/** A store address the fake finds no page for. */
export const UNKNOWN_STORE = 'lanternmoss.example';

/** Settings that give an install a mail server. A test server puts each mail in a list and sends none. */
export const MAIL_SETTINGS = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'tracker',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'Tracker <tracker@example.test>',
};
