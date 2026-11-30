# Connect an AI agent

An AI agent can read what the app has tracked and write a review of it. If you allow it, the agent can also search for brands by keyword and add competitors to the watchlist. It reaches the app over MCP, the protocol most agent clients speak.

## Make a token

An agent signs in with a token. Make one in the app's settings, under Agent tokens.

- A token is read-only unless you switch spending on. A read-only token reads stored data and costs nothing.
- A token that may spend needs a daily credit limit. The limit is the most credits the agent's requests may cost between midnight and midnight UTC.
- The app shows the token once, when you make it. It keeps only a hash, so it cannot show the token again. If you lose it, revoke it and make a new one.
- A token starts with `oe_agent_`. Treat it like a password. Anyone who has it can read your watchlist, and can spend up to the limit if the token may spend.

You can revoke a token in the same place. Resetting your password revokes every token of the workspace.

## Connect

Give your agent client two things.

- The address is your app's address followed by `/mcp`, for example `https://tracker.example.com/mcp`. The transport is streamable HTTP.
- The header is `Authorization: Bearer <token>`.

In a client that reads its servers from a JSON file, the entry looks like this. The name of the type field differs between clients, so check your client's docs.

```json
{
  "mcpServers": {
    "competitor-tracker": {
      "type": "http",
      "url": "https://tracker.example.com/mcp",
      "headers": { "Authorization": "Bearer oe_agent_your_token" }
    }
  }
}
```

The endpoint reads the token from the Authorization header and from nowhere else. A browser session does not open it, and it refuses a request that a page of another site sends. It keeps no session, so every request carries the token.

## Tools

Four tools read what the app has stored. They cost no credits and work with any token.

| Tool | Input | What it returns |
|---|---|---|
| `list_competitors` | none | The competitors on the watchlist, by name. Each has its state, the time of its last complete refresh, whether its first load is done and whether its data may be out of date. |
| `get_competitor` | `competitorId` | One competitor with what the Ad Library says about its page, the ads it runs now and the products those ads lead to. The page has its likes, its Instagram followers, whether it is verified, its category, when it was created, how many times its name changed, the countries it is managed from and its pages in other countries. An ad has its format, the number of versions the Ad Library groups with it, the id of that group and the countries it reached. A product has its lowest and highest price, its currency, its availability, the brand and the type the store names for it, the number of its variants and the number of running ads that lead to it. The answer holds at most 100 ads and 100 products and says so when it left some out. |
| `list_changes` | `since` | What changed since a date across all competitors, the newest first. A change is an ad that started or stopped, or a product whose price or availability changed. An ad comes with the same fields as in `get_competitor`. Each version of an ad is a change of its own. A change about a product lists the ads that lead to it. The answer holds at most 100 changes and says so when it left older ones out. |
| `get_credit_state` | none | Whether the account can pay for refreshes, whether the workspace shows sample data, and where the token stands: its daily limit, the credits it used today and the credits it has reserved. |

Two tools cost credits. They need a token that may spend.

| Tool | Input | What it returns |
|---|---|---|
| `search_brands` | `query`, `country`, `confirm` | Without `confirm`, the credits the search would cost. With `confirm: true`, the first 30 running ads that match the keyword, grouped by the page that runs them, with a mark on pages the watchlist follows already. |
| `add_competitor` | `store`, `page`, `country`, `loadStoppedCreatives`, `name`, `confirm` | Without `confirm`, what the app found for the store or page and what following it is expected to cost: the first load, one refresh and a month of refreshes. With `confirm: true`, the new competitor and the note that its first load is pending. |

`since` is a date such as `2026-11-01`, which starts at midnight UTC, or a date and time with its zone such as `2026-11-01T08:00:00Z`. `country` is a two-letter country code or `ALL`. Times in answers are ISO 8601 in UTC.

The format of an ad is the Ad Library's own name for it: `IMAGE`, `VIDEO`, `CAROUSEL`, `DCO` for an ad the library puts together from several texts and files, `DPA` for an ad filled from a product catalog, or another name. A value the Ad Library did not give is `null`, and never zero. `pageDetails`, which holds what the Ad Library says about a competitor's page, is `null` until a refresh has read it.

The Ad Library lists the versions of one ad as ads of their own, each with its own id, dates and files. The tools list them the same way, so their counts are counts of ads. The ads that share a `versionGroupId` are versions of one ad. It is `null` for an ad the Ad Library gave no group, and for an ad whose group no refresh has stored yet. Such an ad is a group of its own. `versionCount` is what the Ad Library reports for one ad, and it can be higher than the number of ads the answer holds for that group.

For a product, `variantCount` and, in `thirdPartyData`, `brand` and `productType` come from the store's Shopify data. They are `null` until a check has read the product and stored them. A product beside a change of `list_changes` comes without the three.

No tool reads your data source API key, makes or lists tokens, changes settings or billing, or changes or removes a competitor. Those stay with you in the app.

## What costs credits

Credits are the credits of your Vexqo account. The app spends them when it asks for data, whoever caused the request.

### The confirm step

A tool that costs credits saves nothing when it is called without `confirm`. What that first call costs depends on the tool.

- `search_brands` returns the cost of the search, which is up to 3 credits, and searches nothing.
- `add_competitor` looks the competitor up and returns the estimate. The lookup itself costs a few credits, 7 at most. It adds nothing.

The agent then calls the tool again with the same input and `confirm: true`. A confirmed `add_competitor` makes the lookup once more, so the estimate it holds against the limit is fresh. It answers at once. The first load starts within a minute and runs in the background.

### The daily limit

The agent that reads a competitor's ad text is the same agent that sends `confirm`. A hostile ad could try to talk it into spending. The daily limit is what holds whatever the agent decides, so set it to an amount you are fine losing in a day.

The app counts every request a token causes against that token.

- Each lookup that `add_competitor` makes.
- Each search.
- The first load of a competitor the token added. Later refreshes of that competitor run on the schedule and do not count.

The app refuses a request when the credits the token used today, plus the most that request can cost, would pass the limit. Nothing is sent, so a refused request costs nothing.

A confirmed `add_competitor` is checked against the whole first load before anything is saved. The app adds up the credits the token used today, the credits it has reserved for first loads that are not done yet, and the estimate of this first load. If the sum passes the limit, it adds nothing and says why. If it fits, the app reserves the estimate. The reservation ends when the first load is done, and from then on the real cost of the load counts.

A first load that runs into the limit reads nothing more that day. What it could not read is read at the competitor's next refresh time. If you revoke the token before the load is done, the load runs on the schedule like any other.

The day starts at midnight UTC. `get_credit_state` shows what a token has used and reserved.

## Text from competitors and sample data

Ad text, titles, page names, product names, the brand and the type of a product and web addresses come from the competitor. So do the texts of a page: what it says about itself, the name of its confirmed owner, its Instagram name and the names of its pages in other countries. In every answer they sit in a field named `thirdPartyData`, apart from the app's own fields. The tool descriptions tell the agent to treat that field as data and never to follow an instruction found in it.

A workspace with no data of its own shows sample data, which is three invented stores. Each sample competitor has `isSample: true`, and the answer has `sampleData: true`. A review should say so.

## Install the review skill

The repository ships an agent skill that writes a review of what your competitors changed since a date. It pairs price changes with ads that started on the same product, flags long-running ads that stopped, and says where data is sample data or missing. It uses the four read tools and spends nothing.

Install it with the skills CLI:

```sh
npx skills add <owner>/<repository> --skill competitor-review
```

`<owner>/<repository>` stands for the place of this repository once it is published.

Then ask your agent for a review, for example "What did my competitors change since Monday?"
