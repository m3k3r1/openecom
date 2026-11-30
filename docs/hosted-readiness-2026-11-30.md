# Hosted readiness — 2026-11-30

The landing page and the app have a connected hosted signup path. This is a local implementation and verification report; no service or repository was published.

## Running locally

| Service | Address | Data and payments |
|---|---|---|
| Landing page | http://127.0.0.1:8080 | Interactive sample stores; hosted offers from port 3001 |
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

- `pnpm test`: 1,010 tests passed across 63 files.
- Full browser suite: 80 tests passed before the final mobile pricing regression was added. The subsequent billing and landing run passed all 19 tests, including that new regression. The suite now contains 81 tests.
- `pnpm typecheck`, `pnpm build`, `pnpm check:names`, `pnpm check:text` and `git diff --check` passed. The existing client bundle size warning remains.
- `pnpm db:generate`: no further schema changes after migration `0006_dizzy_johnny_blaze.sql`.
- In-app browser: signup, plan selection, simulated payment, competitor lookup/import, top-up, cancellation, history after cancellation, and subscription restart worked. The fixture imported five live creatives and four products. Desktop landing styling and narrow billing were inspected; the automated landing check covers 390px pricing and its signup link.
- The existing database was backed up to `data/backups/hosted-review-2026-11-30.db` before migration. After restart, both databases passed `quick_check`, and counts matched: 1 competitor, 326 creatives, 4 products and 333 timeline events. Both new billing schema fields/tables are present. Both running apps answered their health checks.

## Remaining before a paid public launch

1. Choose the public app/domain and deployment target, configure persistent storage/backups and the operator's Vexqo account.
2. Create real Stripe products/prices and a webhook, configure the customer portal, and verify checkout, renewal, top-up, cancellation and payment failures in Stripe test mode. The local provider does not verify Stripe connectivity or configuration.
3. Configure an actual mail sender and verify password reset and digest delivery.
4. Verify the Docker image. The local Docker version request returned a daemon HTTP 500 during this session, so no image build was verified.
5. Publish the repository when ready, then set `appUrl` and `repositoryUrl` in `landing/config.js`. Without configuration the published landing page shows a preparation notice; it does not promise an available signup.

The earlier handoff references twelve review findings but describes only the four fixed here. This report does not assert that the other findings are resolved. The earlier open product work also remains: paid reach details, dynamic creative version copy, active-time/display-link fields, decisions about stop detection and continued product refreshes, and the reported upstream Shopify inconsistencies. The stop rules were not changed in this work.

See [Run the hosted version](hosted.md) for deployment settings and billing behavior.
