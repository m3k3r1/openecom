# Run the hosted version

The hosted version is the same app with accounts and billing added. Anyone can sign up, every account gets a workspace of its own, and no account needs a Vexqo API key: the server uses one key, yours, for all of them. An account pays a monthly subscription that includes an amount of usage, and can buy top-ups when that runs out. Stripe takes the payments.

Nothing in the tracker is hosted-only. A self-hosted install has every feature except the accounts and the billing.

## What an account goes through

1. A new account sees sample data. It cannot add a competitor yet.
2. Sign-up opens the plan picker, with a link back to sample data. It picks a tier and pays in Stripe Checkout. When Stripe reports the invoice as paid, the account gets the tier's usage allowance and sees its own, empty watchlist.
3. Each request the app makes for the account takes its cost from the allowance.
4. When the allowance is used up, the account can buy a top-up. Top-ups are spent after the allowance.
5. When neither covers a request, refreshes stop for that account. What the app has stored stays readable. A top-up or the next paid period starts refreshes again.
6. The account changes or cancels its plan in Stripe's customer portal, which the billing page links to. After a subscription has ended, refreshes stop and the history stays readable.

## Settings

Set these in the environment or in `.env`. The first group is the same as for any install.

| Setting | What it is |
|---|---|
| `APP_MODE` | Set it to `hosted`. |
| `APP_SECRET` | A random string of at least 32 characters. |
| `APP_URL` | The public address of the app, such as `https://tracker.example.com`. Required in hosted mode. Checkout and email links are built from it. |
| `VEXQO_API_KEY` | Your own Vexqo API key. Every account's requests go out with it. |
| `DATA_DIR`, `PORT` | Where the database and the stored media live, and the port to listen on. |
| `TRUSTED_CLIENT_ADDRESS_HEADER` | Set it when the app runs behind a reverse proxy that you control. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | The mail server. Password resets, digests and the message to the operator go through it. |

The second group switches billing on. Set all four, or none.

| Setting | What it is |
|---|---|
| `STRIPE_SECRET_KEY` | The secret key of your Stripe account. |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint you register below. It starts with `whsec_`. |
| `BILLING_TIERS` | The tiers and top-ups you sell, as JSON on one line. The shape is below. |
| `OPERATOR_EMAIL` | Where the app writes to you when your own Vexqo key stops working. |

Optionally set `STRIPE_PORTAL_CONFIGURATION_ID` to the `bpc_` identifier of this service's customer portal configuration. Without it, Stripe uses the account's default portal. Checkout displays the product name for subscriptions and usage top-ups.

One more setting has a default.

| Setting | What it is |
|---|---|
| `USAGE_RATE_MICROS_PER_CREDIT` | What one Vexqo credit of usage costs an account, in millionths of a dollar. The default is `3136`, which is 0.3136 cents. |

A hosted server with no billing settings charges nobody. Every account that signs up uses your key at your cost, and reads real data at once. That suits a team that shares one server. The server says so in its log when it starts.

## Tiers and top-ups

`BILLING_TIERS` is one JSON object with two lists.

```json
{
  "tiers": [
    {
      "id": "starter",
      "name": "Starter",
      "priceId": "price_REPLACE_WITH_THE_STARTER_PRICE",
      "monthlyPriceCents": 1000,
      "includedUsageMicros": 10000000
    },
    {
      "id": "growth",
      "name": "Growth",
      "priceId": "price_REPLACE_WITH_THE_GROWTH_PRICE",
      "monthlyPriceCents": 3000,
      "includedUsageMicros": 36000000
    },
    {
      "id": "scale",
      "name": "Scale",
      "priceId": "price_REPLACE_WITH_THE_SCALE_PRICE",
      "monthlyPriceCents": 10000,
      "includedUsageMicros": 120000000
    }
  ],
  "topups": [
    { "id": "topup-10", "amountCents": 1000 },
    { "id": "topup-25", "amountCents": 2500 }
  ]
}
```

This default set is 10 dollars a month with 10 dollars of usage, 30 dollars with 36, and 100 dollars with 120, plus top-ups of 10 and 25 dollars.

A tier has these fields.

| Field | What it is |
|---|---|
| `id` | The tier's name in the app's own records, in lower-case letters, digits, `-` or `_`. Keep it once accounts have subscribed. |
| `name` | The name the billing page shows. |
| `priceId` | The id of the tier's price in Stripe. It has to be a recurring monthly price in US dollars. A paid invoice names its tier by this price. |
| `monthlyPriceCents` | The monthly price in cents, for the billing page. Stripe charges what the price in Stripe says, so keep the two the same. |
| `includedUsageMicros` | The usage each paid month includes, in millionths of a dollar. Ten dollars is `10000000`. |

A top-up has an `id` and an `amountCents`. The amount is what the account pays and what is added to its balance. A top-up needs no price in Stripe. The smallest amount is 50 cents. Leave `topups` out to sell none.

Two tiers cannot share an `id` or a `priceId`. The server refuses to start on a plan it cannot read, and names the field.

Keep a tier in the setting for as long as any subscription is on its price. An invoice for a price that is no longer in the setting grants no allowance, and the server writes a warning to its log.

## Set up Stripe

1. Create one product for each tier, each with a recurring monthly price in US dollars. Put each price's id into `priceId`.
2. Register a webhook endpoint at `<APP_URL>/api/billing/webhook`, for example `https://tracker.example.com/api/billing/webhook`. Put its signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Send these events to the endpoint:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `invoice.paid`
   - `invoice.payment_failed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
4. In the customer portal settings, switch on cancelling a subscription and switching plans, and list the tier prices as the plans a customer can switch between. The app has no cancel button of its own: it sends the account to the portal. With these two switched off, an account can open the portal and can neither cancel nor change its plan there.
5. In the Checkout settings, limit each customer to one subscription. The app refuses to start a second checkout for an account whose subscription is active, and this setting covers two checkouts that were opened before either was paid.

All amounts are in US dollars.

## How the money is counted

The app keeps its own ledger. Stripe is not asked to meter anything.

- **Units.** Balances are whole millionths of a dollar, because most requests cost less than a cent. Cents appear only on the billing page and in Stripe.
- **The cost of a request.** A request costs its Vexqo credits times `USAGE_RATE_MICROS_PER_CREDIT`. At the default rate a request of 2 credits costs 6,272 millionths of a dollar, and fifty of them cost 313,600, which is about 31 cents.
- **Holds.** Before a request is sent, the most it can cost is taken from the balance. When the answer is in, the account gets back what the request did not cost. A request that failed costs nothing. A request whose largest possible cost the balance does not cover is not sent.
- **Two balances.** The allowance is spent first, then the top-up balance.
- **A new period.** When the invoice of the next period is paid, the allowance is set to the tier's amount. What was left of the old allowance does not carry over. The top-up balance stays.
- **A change of plan.** The new tier counts from the moment its invoice is paid. Within the same period, an upgrade adds only the difference above the highest allowance already granted. Usage already spent stays spent. A downgrade keeps the remaining allowance until the next period; switching back up cannot grant it twice.
- **Every change is a row.** Each grant, top-up, hold, settlement and adjustment is one row in the ledger with a reference of its own, so nothing is applied twice.

The app never takes a webhook event's word for a payment. An event only says which customer changed. The app then reads that customer's paid invoices, completed checkout payments and subscriptions from Stripe, and grants from what Stripe reports. A top-up is a checkout payment that the app itself started as a top-up for that workspace. A payment that belongs to an invoice pays for a subscription and never counts as a top-up.

Pending reservations are stored with the balance they came from. On restart, before requests or scheduled work begin, the server releases each unfinished reservation once. Top-up amounts return to top-ups; allowance amounts return only if their period has not changed. The operator covers any provider cost whose response was lost. Holds from versions before this recovery feature have no stored split and still need an operator adjustment.

## Preview the hosted flow locally

Run `pnpm preview:hosted`, then open `http://127.0.0.1:3001`. This starts a separate, temporary install with invented data and simulated payments. It uses no live API key and never charges a card. The preview is bound to loopback and is not part of the production build. Do not expose it to the internet. Restarting it discards its accounts and data.

Create an account, choose a plan, then use **Simulate successful payment**. The billing page confirms the plan. Add `fixture-trail.example` to test competitor tracking; scheduled refreshes use the local fixture. Top-ups and cancellation also have simulated pages.

The existing self-hosted install can stay on port 3000. Serve `landing/` on port 8080 as usual; on localhost its hosted buttons and pricing connect to the preview on port 3001.

## Connect the landing page

Before publishing, set `appUrl` in `landing/config.js` to the public hosted app URL and `repositoryUrl` to the published repository. Prices are read from the app's public `GET /api/plans` endpoint and use the same tier configuration as checkout. Only public offer fields are returned, with no customer data or Stripe price identifiers. When no hosted app is configured, the page explains that the service is being prepared instead of linking to a nonexistent signup page.

The production hosted service still needs a domain, persistent storage, the operator's Vexqo key, Stripe products and webhook, and a working mail sender. Verify checkout, renewal, top-up, cancellation and password reset with Stripe test mode and the actual mail sender before opening paid signups. The local simulated preview does not verify those integrations.

## When refreshes stop

The app shows an account why its refreshes are stopped. There are four reasons.

| Reason | What ends it |
|---|---|
| The account has not subscribed. It sees sample data. | Subscribing. |
| The subscription has ended. | A new subscription. |
| The allowance and the top-ups do not cover a request. | A top-up, or the next paid period. The competitors that are due are refreshed within a minute. |
| Your Vexqo key was refused, or your Vexqo account is out of credits. | See below. |

In every case what the app has stored stays readable.

### Your own Vexqo key

The key in `VEXQO_API_KEY` and its account are yours. When Vexqo refuses the key or the account runs out of credits, no account is told that a key or credits of its own failed. Every account sees that the data provider is unavailable, and no scheduled refresh starts.

You get one email at `OPERATOR_EMAIL` when this starts. You get no further email while it lasts. Without a mail server the message goes to the server's log.

The server looks at your Vexqo account once an hour. Refreshes start again by themselves once the key is accepted, or once the balance covers the request that was refused. Restarting the server makes it try again at once.

## Adjust a balance

A refund in Stripe does not change a balance in the app. To take balance back after a refund, or to give an account a credit, run the adjustment command in the folder of the install.

Without Docker:

```sh
node dist/server/adjust-balance.js <workspace id> <signed amount in dollars> <reference>
```

With Docker:

```sh
docker compose exec app node dist/server/adjust-balance.js <workspace id> <signed amount in dollars> <reference>
```

For example, `node dist/server/adjust-balance.js 3f6c2a1e-... -12.50 refund-re_123` takes 12.50 dollars away.

The command reads the same settings as the server, so it needs them in `.env` or in the environment. It works while the server runs. In a checkout with the development tools, the same command is `tsx scripts/adjust-balance.ts`.

The workspace id of a Stripe customer is in the customer's metadata in Stripe, under `workspaceId`. It is also in the `billing_account` table of the database, next to the customer's id.

- A negative amount is taken from the top-up balance first and from the allowance after it. The command refuses an amount that is more than the account has.
- A positive amount is added to the top-up balance, so a new period keeps it.
- The reference names the reason. The command writes one row to the ledger under it, and a second run with the same reference changes nothing.

This command is the only way to adjust a balance. No page, no API route and no agent tool can do it.

## Limits

- Run one server on one data directory. Two servers on one database are not supported.
- Email addresses are not verified at sign-up.
- A subscription whose renewal failed keeps running while Stripe retries the payment. The account keeps what is left of its balance in that time and gets no new allowance until an invoice is paid.
- A store that keeps one price list for each country shows a different price in each of them. When a product is read for another country than the time before, the app records the difference as a change of price, although the store changed nothing. The app compares a price only with an earlier price in the same currency, so this shows only between countries that share a currency.
