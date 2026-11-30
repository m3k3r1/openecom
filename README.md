# OpenEcom

> Open-source competitor tracking for Meta ads and Shopify products.

See the ads your competitors run, the products they sell, and the prices they change—all in one timeline. Keep a watchlist, get a digest of what changed, and let an AI agent review the history.

**[Website & interactive demo](https://openecom.vexqo.dev) · [Self-host](#self-hosting) · [Connect an AI agent](docs/agent-access.md)**

![OpenEcom watchlist](docs/images/watchlist.png)

*Screenshots use invented stores from the built-in sample data.*

## Hosted version

Want to use OpenEcom without running a server? The hosted version includes your account, storage, scheduled refreshes and managed data access. You do not need your own API key.

Each monthly plan includes a usage allowance. Need more? Buy a top-up from the billing page. Top-ups carry over between months; the monthly allowance resets each paid period. Refreshes pause when the balance runs out, and your saved history stays readable.

**[View hosted plans](https://openecom.vexqo.dev/#hosted)**. Plans start at $10 per month, with optional usage top-ups. Sign in or create an account to subscribe through Stripe.

## Why OpenEcom?

- **Ads next to products.** Connect a competitor's Meta creatives to its Shopify products, prices and availability.
- **A history you can revisit.** Follow new and stopped ads alongside product changes. Saved creatives remain viewable after they stop.
- **Costs before you commit.** See estimates for the first import, a refresh and a month of tracking before adding a competitor.
- **Useful between visits.** Receive a daily or weekly digest by email or Slack.
- **Works with your AI agent.** Read the timeline through MCP, or install the included competitor-review skill.
- **Yours to run and change.** MIT licensed. Self-host with your Vexqo API key, keep your database, and fork the code.

## Main workflows

1. Add a competitor by its store URL, Facebook page, or both.
2. Review the cost estimate and choose a refresh schedule.
3. Browse running and stopped ads, grouped by creative, with their formats and variations.
4. Open a product to see its linked ads, price history, variants and availability.
5. Search for advertisers by keyword and add them to your watchlist.
6. Read the timeline or digest to see what changed since your last visit.

![A competitor's timeline](docs/images/timeline.png)

## Connect an AI agent

OpenEcom serves an MCP endpoint at `/mcp`. Create a token in Settings, then connect your agent. Tokens are read-only by default. You can explicitly allow paid actions with a daily credit limit.

The included skill reviews stored competitor history without spending API credits:

```sh
npx skills add m3k3r1/openecom --skill competitor-review
```

[Agent setup and available tools →](docs/agent-access.md)

## Self-hosting

You need Docker with Compose. The app starts with sample data, so you can explore before connecting an API key.

```sh
git clone https://github.com/m3k3r1/openecom.git
cd openecom
echo "APP_SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d --build
```

Open <http://localhost:3000>, create the first admin account, and add your [Vexqo API key](https://vexqo.dev) in Settings. Create the admin account before exposing the app publicly.

[Installation, settings, backups and updates →](docs/self-hosting.md)

## Vexqo API key

You need a [Vexqo](https://vexqo.dev) API key to use live Meta ad and Shopify product data in a self-hosted OpenEcom install.

1. [Create a Vexqo account and get your API key](https://dashboard.vexqo.dev).
2. Open **Settings** in OpenEcom and enter your key.
3. Add a competitor. OpenEcom shows the estimated credit cost before you confirm.

Your key is stored encrypted in your own database. You pay Vexqo for the API credits you use; OpenEcom's self-hosted software is free. [See credit costs and examples](docs/data-costs.md).

The [hosted version](https://openecom.vexqo.dev/#hosted) includes managed Vexqo access, so hosted users do not need a separate API key.

## What does it cost?

The self-hosted software is free. You pay for your server and the Vexqo API credits you use. All ad, product and search data comes from Vexqo.

For example, a competitor with 60 live ads and 15 products uses 36 credits per refresh at the documented list prices: 6 for ads and 30 for products. Confirming stopped ads costs extra. The app reads your account's actual price list and shows an estimate before importing.

The hosted version charges a subscription with included usage and optional top-ups. Reading stored history does not spend credits.

[Credit costs and examples →](docs/data-costs.md) · [Run your own hosted service →](docs/hosted.md)

## Current scope

- Meta ads and Shopify product data. Other stores can be tracked for ads without product prices.
- Price history begins when you add a competitor.
- A self-hosted install has one account; teams and seats are not included.
- Ad longevity and public activity are research signals. OpenEcom does not have a competitor's private spend, sales or return on ad spend.

## Local development

Use Node 24 and pnpm 10.

```sh
pnpm install
cp .env.example .env
# Set APP_SECRET to a random string of at least 32 characters.
pnpm dev
```

The app runs on port 3000. For a separate hosted preview with simulated payments and sample data, run `pnpm preview:hosted` and open <http://127.0.0.1:3001>.

| Command | Purpose |
|---|---|
| `pnpm typecheck` | Check server, UI and test types. |
| `pnpm test` | Run unit and integration tests. |
| `pnpm test:e2e` | Run browser tests with installed Chrome. |
| `pnpm build` | Build the server and web app into `dist`. |
| `pnpm check:names` | Check browser-facing names for blocker conflicts. |
| `pnpm check:text` | Check public wording. |
| `pnpm db:generate` | Generate a database migration. |

Tests use local stand-ins for Vexqo and Stripe. They do not prove live payment processing or email delivery. See the [hosted deployment checks](docs/hosted.md) before accepting payments on your own installation.

## Contributing

Bug reports and focused pull requests are welcome. Include reproduction steps for bugs, and run the relevant checks above for code changes. Never include API keys, account data or your local database in an issue or commit.

## License and credits

[MIT](LICENSE). The interface adapts theme tokens and component styles from [OpenSEO](https://github.com/every-app/open-seo). See [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and licenses.
