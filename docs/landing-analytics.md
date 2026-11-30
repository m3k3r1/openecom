# Landing-page analytics

The landing page optionally sends `$pageview`, `$pageleave`, and
`openecom_landing_cta_clicked` events to PostHog. CTA events distinguish hosted
login, plan selection (with `plan_name`), self-host instructions, copying the
install commands, GitHub, and Vexqo links. These measure intent, not completed
signups or payments.

All events have `app = openecom`, `site_area = landing`, and `analytics_test`.
Filter the first two properties to separate this site from other products in
the same PostHog project, and exclude `analytics_test = true` from reports.
Append `?analytics_test=1` when checking the production integration.

## Configuration

Plain static copies do not send analytics. To enable it, build the landing
image and supply the three environment variables in `landing/.env.example`:

```sh
docker build -t openecom-landing landing
docker run --env-file landing/.env -p 8080:80 openecom-landing
```

Set `POSTHOG_PROJECT_TOKEN` to the project's public ingestion token,
`POSTHOG_HOST` to its ingestion URL, and `POSTHOG_SITE_HOST` to the production
landing hostname. The image generates `analytics-config.js` at startup. The
token is intentionally browser-visible; never use a PostHog personal API key.
Only HTTPS requests on the configured hostname enable collection, so local
previews and forks do not pollute the production project.

The SDK uses no persistent browser storage or person profiles. Each page load
has a fresh anonymous identity, so use pageview and click counts; unique-user
and returning-visitor counts are not reliable. Session replay, autocapture,
heatmaps, and error capture are disabled. Do Not Track and Global Privacy
Control are respected. URL query strings and fragments are stripped from URL
properties; the SDK's marketing attribution properties remain available.

Analytics loads asynchronously. Blocked requests do not prevent navigation or
the interactive demo from working. See the [PostHog JavaScript SDK docs](https://posthog.com/docs/libraries/js).
