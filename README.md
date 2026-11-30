# OpenEcom

A free, open-source tracker that shows which Meta ads your competitors run, which products those ads sell and what those products cost.

![The watchlist with three sample stores](docs/images/watchlist.png)

The picture shows the built-in sample data. The three stores are invented.

## What it does

- You add a competitor by its store address, its Facebook page, or both. From one of the two, the app proposes the other where it can find it, and you confirm it.
- It reads each competitor's Meta ads on a schedule, once a day unless you change it, and keeps a dated timeline of the ads that started and stopped. A stopped ad stays viewable with its image or video and its text.
- For each ad it shows the format, how many versions of the ad run and the countries it was shown in where the Ad Library says so, with a link to the ad in the Ad Library.
- The Ad Library lists the versions of one ad as ads of their own. The app shows them as one card with their count, as one timeline entry for the versions that started or stopped on one day, and lists each version in the ad's detail, where you switch between them.
- For each competitor it shows what the Ad Library says about the advertiser's page: its likes, its Instagram account and followers, whether it is verified, its category, its confirmed owner, when it was created and which countries it is managed from.
- For an ad that links to a product on a Shopify store, it tracks the product's price and availability. Each change goes on the same timeline, next to the ads. A product link to the store's internal Shopify address, which ends in `.myshopify.com`, counts as a product of the store.
- A product opens from the list of products. Its view shows the ads that lead to it, running and stopped, its price history, and what the store's Shopify data says about it: its brand, type, options, variants with their SKU, price and availability, tags, images and description. A rating and a quantity in stock show for the stores that publish them.
- It sends a digest of what changed, daily or weekly, by email or to Slack.
- A keyword search finds the advertisers behind matching ads and lists each one's longest-running ads first. You add one to the watchlist from the results.
- An MCP endpoint and an agent skill let an AI agent read the history and write a review of it.
- It runs on sample data until you enter a Vexqo API key.

![A competitor's timeline on sample data](docs/images/timeline.png)

## How it works with Vexqo

All ad, product and search data comes from the [Vexqo](https://vexqo.dev) API. You get an API key there and enter it in the app's settings. The app stores the key encrypted in your own database.

The app is free. A self-hosted install costs you the Vexqo credits that your key spends, and nothing else.

| What the app reads | Credits |
|---|---|
| A competitor's ads | 1 for every 10 ads, rounded up |
| A product's price and availability | 2 for each product |
| An ad that left the list, to confirm that it stopped | 2 for each ad |
| A keyword search, for every 30 ads it lists | 3 at most |
| The lookup before you add a competitor | 7 at most |

What the Ad Library says about an ad and about the advertiser's page comes with the read of the ads and costs nothing more.

A competitor with sixty live ads and fifteen products costs 36 credits a refresh. That is 6 credits for the ads and 30 for the products. At one refresh a day it comes to 1,080 credits in 30 days. Confirmed stops come on top of that. When you add a competitor, the app can also load its stopped ads, at 1 credit for every 10.

These are the list prices of 2026-11-29. The app reads the price list of your own Vexqo account and works with that one.

The app shows the estimate for a competitor before you add it: the first load, one refresh and a month of refreshes. The Usage page shows what your key has spent. When Vexqo refuses the key or the credits run out, the app stops refreshing, keeps all history and tells you what to do.

## Limits

- Meta ads only. The app reads no other ad platform.
- Product data only for stores on Shopify. For any other store the app shows the ads without prices and says why.
- The history of prices starts on the day you add a competitor. The app has no prices from before.
- A self-hosted install has one account. There are no teams or seats.

## Status

No live Vexqo key was available while this was built. The tests run against a local stand-in for the Vexqo API that answers in its documented shapes. The first run with a real key is the real test.

## Quick start

You need Docker with the Compose plugin. Replace `<repository>` with the address of this repository.

```sh
git clone <repository> tracker
cd tracker
echo "APP_SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d --build
```

Open `http://localhost:3000`. The app opens on sample data.

1. Create the admin account. The first person to open a new install becomes its admin, so do this before anyone else can reach the port.
2. Open Settings and enter your Vexqo API key.
3. Add your first competitor from the watchlist. The app shows what it will cost before you confirm.

[Self-hosting](docs/self-hosting.md) has the full steps, the install without Docker, every setting, and how to back up and update.

## Connect an AI agent

The app serves an MCP endpoint at `/mcp`. An agent signs in with a token that you make in the app's settings. A token is read-only unless you allow it to spend, and a token that may spend has a daily credit limit. [Connect an AI agent](docs/agent-access.md) lists the tools and explains what costs credits.

The repository also ships a skill that writes a review of what your competitors changed since a date. It reads stored data and spends no credits. Install it with the skills CLI:

```sh
npx skills add <owner>/<repository> --skill competitor-review
```

`<owner>/<repository>` stands for the place of this repository once it is published.

## Self-hosting and hosted mode

- [Self-hosting](docs/self-hosting.md) covers Docker Compose, the install without Docker, the settings, running behind a reverse proxy, backups, password reset and updates.
- The code also has a hosted mode that an operator can run for many accounts, with sign-up and billing. [Run the hosted version](docs/hosted.md) describes it.

## Local development

You need Node 24 and pnpm 10.

```sh
pnpm install
cp .env.example .env
```

Set `APP_SECRET` in `.env` to a random string of at least 32 characters. Then start the server.

```sh
pnpm dev
```

It serves the API and the web app on port 3000 and reloads when a file changes.

| Command | What it does |
|---|---|
| `pnpm typecheck` | Checks the types of the server, the web app and the tests. |
| `pnpm test` | Runs the unit and integration tests against a local stand-in for the Vexqo API. |
| `pnpm test:e2e` | Runs the browser tests. They use the Chrome that is installed on your machine. |
| `pnpm check:names` | Fails on a name in the code that an ad blocker would hide in the browser. |
| `pnpm check:text` | Keeps the README, the docs and the web app to what the app shows and where its data comes from. |
| `pnpm build` | Builds the web app and the server into `dist`. |
| `pnpm db:generate` | Writes a migration after a change to the database schema. |

## The look

The interface follows the look of [OpenSEO](https://github.com/every-app/open-seo). Its theme tokens and component styles are adapted from that project. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists what was taken and under which licence.

## Licence

[MIT](LICENSE)
