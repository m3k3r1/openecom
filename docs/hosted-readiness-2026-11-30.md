# Hosted readiness — 2026-11-30

The repository, landing page and hosted app are public. Live Stripe billing and managed Vexqo access are configured. The landing shows the live plans, and the deployed app creates live Checkout and customer portal sessions. No real payment was submitted during verification; the remaining checks are listed below.

## Published

- Repository: https://github.com/m3k3r1/openecom, with a dedicated Vexqo API key section.
- Landing: https://openecom.vexqo.dev. The default interactive example uses the real store snapshot collected on November 30. Invented samples remain available with `?set=sample`.
- Hosted app: https://app-openecom.vexqo.dev. The landing's **Use hosted** button opens `/sign-in`, with **Create account** available there.
- A separate OpenEcom project on Dokploy runs the static landing and Docker app. The app has a persistent data volume, one replica and stop-first updates. Both domains use Cloudflare DNS and HTTPS.
- The Docker image built successfully on Dokploy, the app container became healthy, and the public `/api/health` returned `{"ok":true}`. The public login and real landing examples were checked in the in-app browser.

For this custom Git source, `application.redeploy` rebuilt the existing checkout. `application.deploy` fetched the new commit. Always verify public page contents after deploying.

## Stripe sandbox verification

The separate Stripe business account is labeled **OpenEcom**. Its dedicated sandbox has Starter ($10), Growth ($30) and Scale ($100) monthly prices, plus an OpenEcom customer portal configuration.

The actual app Stripe adapter was exercised against the sandbox through the authorized Stripe CLI profile. A temporary local database and a fake Vexqo provider kept these checks isolated from production data and API usage.

- Starter Checkout completed with Stripe's test card and granted a $10 monthly allowance.
- A $10 top-up completed and added $10 to the separate top-up balance. The app displayed payment confirmation after returning from Checkout.
- The portal upgraded Starter to Growth, charged the sandbox's $20 proration, and increased the allowance to $36 without changing the $10 top-up balance.
- Repeating synchronization left both balances unchanged; payments were not counted twice.
- The portal scheduled cancellation at the end of the paid period on December 30. The subscription and paid balance remained active until then.
- Subscription and top-up Checkout amounts stay in USD. Stripe accepted an explicit subscription Checkout request with adaptive pricing disabled.

These checks synchronized real Stripe payment records locally. They did **not** verify delivery to a deployed webhook, automatic renewals, payment failures or production mail. The first subscription return required signing in again in the shared local browser setup; the subsequent top-up return preserved the session. Repeat the return flow on the isolated deployed sandbox before enabling paid access.

## Running locally

| Service | Address | Data and payments |
|---|---|---|
| Landing page | http://127.0.0.1:8080 | Interactive real store snapshot; hosted offers from port 3001 |
| Existing self-hosted app | http://localhost:3000 | Existing database and saved Vexqo key |
| Hosted preview | http://127.0.0.1:3001 | Temporary database, invented tracking data and simulated payments |

Run the hosted preview again with `pnpm preview:hosted`. Its accounts and data disappear on restart. Use `fixture-trail.example` when adding a competitor. It does not load the live install's environment or API key.

## Implemented

- Separate hosted and self-hosted actions on the landing page, a hosted pricing section, and a working mobile Hosted navigation link.
- Public `/api/plans` returns prices and included usage from the billing configuration. It contains no customer data or Stripe price identifiers. The marketing site reads it without credentials.
- New hosted signups open the plan picker, with a route back to sample data. The existing self-hosted signup path is preserved.
- Local preview checkout, top-up and cancellation pages drive the app's actual billing webhook and balance code through the fake provider. All are labelled as simulations and bound to loopback.
- Plan changes within one paid period preserve already-spent usage and only grant an increase above the highest allowance paid for in that period. Downgrading and upgrading again cannot refill that allowance. Paid upgrades are retained when their events arrive after a downgrade.
- Pending usage reservations are durable and are released once at startup. Refunds retain their allowance/top-up source; an old allowance is not added to a newer period. Unverifiable provider costs remain the operator's responsibility.
- Digests wait for overlapping refreshes to finish, preventing later events from falling behind the delivery watermark.
- Password resets clear both email and Slack digest destinations, along with the existing session/token revocation.

## Verification

- `pnpm test`: 1,011 tests passed across 63 files after adding the portal configuration check. The subsequent currency change passed all 10 Stripe adapter tests and type checking.
- Full browser suite: 80 tests passed before the final mobile pricing regression was added. The subsequent billing and landing run passed all 19 tests, including that new regression. The suite now contains 81 tests.
- `pnpm typecheck`, `pnpm build`, `pnpm check:names`, `pnpm check:text` and `git diff --check` passed. The existing client bundle size warning remains.
- `pnpm db:generate`: no further schema changes after migration `0006_dizzy_johnny_blaze.sql`.
- In-app browser: signup, plan selection, simulated payment, competitor lookup/import, top-up, cancellation, history after cancellation, and subscription restart worked. The fixture imported five live creatives and four products. Desktop landing styling and narrow billing were inspected; the automated landing check covers 390px pricing and its signup link.
- The existing database was backed up to `data/backups/hosted-review-2026-11-30.db` before migration. After restart, both databases passed `quick_check`, and counts matched: 1 competitor, 326 creatives, 4 products and 333 timeline events. Both new billing schema fields/tables are present. Both running apps answered their health checks.

## Production billing verification

OpenEcom's Stripe account is now activated and live CLI access is authorized. The live Starter, Growth and Scale prices, customer portal and production webhook have been created. Stripe's business website, portal return URL and webhook URL use the corrected OpenEcom domains. Checkout's one-subscription limit is enabled, with existing subscribers directed to the app's billing page.

- After the operator entered both Stripe secrets, the app was deployed with the complete configuration and became healthy. Public `/api/plans` returns `available: true`, with Starter $10, Growth $30 and Scale $100 monthly, including $10, $36 and $120 of usage respectively.
- The live landing visibly renders all three cards and the top-up explanation. **Use hosted** leads to the working sign-in page. The real store examples remain the default.
- A separate verification account successfully signed up, read its billing state, created a live Starter Checkout session for $10 USD, and opened a customer portal session. Stripe readback confirmed the correct live price, workspace metadata and OpenEcom return URLs. Checkout visibly displayed **OpenEcom Starter** at **$10.00 per month**. No payment details or charge were submitted; the verification account was signed out.
- Stripe delivered a harmless `product.created` event to the production webhook and recorded HTTP 200 with `{"received":true}`. That event was enabled temporarily for this connectivity check; the endpoint was restored to its seven billing events afterward. An unsigned request was rejected with HTTP 400. This verifies signed delivery and rejection of unsigned requests, not paid credit fulfillment.

## Remaining production checks

1. Verify renewal, payment failure and checkout return behavior in an isolated deployed sandbox. A real paid production transaction has not been tested; the earlier sandbox checks above cover payment records and balance synchronization.
2. Configure an actual mail sender and verify password reset and digest delivery.
3. Configure and test off-server backups of the persistent data volume.

The earlier handoff references twelve review findings but describes only the four fixed here. This report does not assert that the other findings are resolved. The earlier open product work also remains: paid reach details, dynamic creative version copy, active-time/display-link fields, decisions about stop detection and continued product refreshes, and the reported upstream Shopify inconsistencies. The stop rules were not changed in this work.

See [Run the hosted version](hosted.md) for deployment settings and billing behavior.
