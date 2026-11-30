# Data and usage costs


All ad, product and search data comes from the [Vexqo](https://vexqo.dev) API. In a self-hosted install, you get an API key there and enter it in the app's settings. The app stores the key encrypted in your own database. Hosted customers use the operator's key and pay for their usage through the app.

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
