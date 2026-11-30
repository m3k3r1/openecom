# Self-hosting

This page is for running the app on your own machine or server. A self-hosted install has one account, uses your own Vexqo API key, and pays nothing to this project. Running the app for many accounts with billing is on another page, [Run the hosted version](hosted.md).

## Requirements

- Linux or macOS on a 64-bit x86 or ARM machine. On Windows, use Docker.
- Docker with the Compose plugin, or Node 24 and pnpm 10.
- Disk space for the database and for the stored media. The app keeps a copy of the images and videos of every ad it tracks.
- Outgoing HTTPS. The server calls the Vexqo API, downloads the images and videos of ads, and posts to Slack if you set that up.
- A Vexqo API key from [vexqo.dev](https://vexqo.dev). You can start without one. The app shows sample data until you enter a key.

A mail server is optional. Without one, the app sends no email digests, and you reset a password from the command line.

## Install with Docker Compose

1. Get the code. Replace `<repository>` with the address of this repository.

   ```sh
   git clone <repository> tracker
   cd tracker
   ```

2. Create the settings file with a random secret.

   ```sh
   echo "APP_SECRET=$(openssl rand -hex 32)" > .env
   ```

   Run this once and keep the file private. The app signs sessions and encrypts stored secrets with `APP_SECRET`. If the value changes later, everyone is signed out and the app can no longer read the API key it stored.

3. Build the image and start the app.

   ```sh
   docker compose up -d --build
   ```

4. Open `http://localhost:3000`. The app shows sample data.

5. Create the admin account, as the next section describes. Then open Settings and enter your Vexqo API key under Data source.

`docker compose ps` shows the container as healthy once the app answers. `docker compose logs app` shows what the server printed. For your own monitoring, the address `/api/health` answers `{"ok":true}` while the server runs.

The Compose file publishes the port to this machine only. On a remote server, reach it through an SSH tunnel for the first visit:

```sh
ssh -L 3000:localhost:3000 you@your-server
```

Then open `http://localhost:3000` on your own machine.

## Create the first account before you open the port

A self-hosted install has one account. The first person who opens a new install and fills in the sign-up form becomes its admin, and sign-up closes after that.

So create your account while only you can reach the app. Do it before you change the `ports` line in `compose.yaml`, before you put a reverse proxy in front, and before you open the port in a firewall. If a stranger gets there first, the install is theirs. The way back is to stop the app, delete the data folder and start again.

A visitor who is not signed in sees the sample data and a sign-in link. Nobody sees your competitors without signing in.

## Install without Docker

You need Node 24 and pnpm 10.

```sh
git clone <repository> tracker
cd tracker
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env
```

Open `.env` and set `APP_SECRET`. This command prints a value you can use:

```sh
openssl rand -hex 32
```

Then start the server.

```sh
pnpm start
```

It listens on port 3000 and reads `.env` from the folder it starts in. Open `http://localhost:3000` and create the admin account.

Always start the server in the folder of the install. It finds the web app in `dist/web`, the database migrations in `drizzle` and, by default, its data in `data`, all relative to that folder. `pnpm start` runs in the foreground, so use your system's service manager to keep it running and to start it at boot.

## The address people open

`APP_URL` is the address people type into the browser, such as `https://tracker.example.com`. Without it the app assumes `http://localhost:<PORT>`.

Sign-in and sign-up refuse a request that comes from a page at any other address. The scheme, the host and the port all count, so `http://127.0.0.1:3000` is not `http://localhost:3000`. If sign-in answers "Invalid origin", `APP_URL` does not match the address in the browser.

The app also builds the links in emails and Slack messages from `APP_URL`. The agent endpoint uses it too, to refuse a request that a page of another site sends.

Set it whenever the app is reached at anything other than `http://localhost:<PORT>`. That includes a changed port in `compose.yaml`. Restart the app after you change it. With Docker that is `docker compose up -d`.

## Behind a reverse proxy

To serve the app on a public address, put a reverse proxy in front of it. The reverse proxy handles HTTPS and passes every path on to the app's port.

1. Create the admin account first.
2. Set `APP_URL` to the public address, with `https://`.
3. Keep the app's own port closed to the outside, so that every request comes through the reverse proxy. The Compose file already publishes the port to the local machine only.

The app limits sign-in attempts by client address. One address gets ten tries a minute at sign-in, sign-up and password reset, and three reset emails a minute. The app takes the address from the connection. Behind a reverse proxy every connection comes from the reverse proxy, so all visitors share one limit.

To give each visitor a limit of their own, set `TRUSTED_CLIENT_ADDRESS_HEADER` to the header your reverse proxy writes the client's address into, for example `X-Forwarded-For`. The app reads the last address in that header, which is the one your reverse proxy added.

Set it only when both of these hold:

- Your reverse proxy sets or extends this header on every request.
- Nothing reaches the app's port except through your reverse proxy.

Otherwise a client can send the header itself and pick its own address, and the limit stops nothing. With two reverse proxies in a row, the last address in the header is the outer one's. In that case, name a header that the inner one fills with the real client address.

## Settings

The server reads its settings from the environment. `pnpm start` also reads `.env` in the folder it starts in, and Docker Compose passes `.env` to the container. A setting with an empty value counts as not set. When a setting is missing or wrong, the server names it and does not start.

| Setting | Default | What it does |
|---|---|---|
| `APP_MODE` | `selfhost` | `selfhost` or `hosted`. A self-hosted install has one account. Hosted mode lets anyone sign up. See [Run the hosted version](hosted.md). |
| `APP_SECRET` | none | Required. A random string of at least 32 characters. The app signs sessions with it and encrypts the Vexqo API key and the Slack address it stores. The server refuses the example value from `.env.example`. |
| `APP_URL` | `http://localhost:<PORT>` | The address people open in the browser. Required in hosted mode. |
| `PORT` | `3000` | The port the server listens on. In Docker, leave it and change the `ports` line in `compose.yaml`. |
| `DATA_DIR` | `./data` | The folder for the database and the stored media. In Docker it is fixed to `/app/data`, where the volume is mounted. |
| `TRUSTED_CLIENT_ADDRESS_HEADER` | not set | The request header that carries the client's address. Set it only behind a reverse proxy that you control. |
| `VEXQO_API_URL` | `https://api.vexqo.dev` | The address of the Vexqo API. |
| `VEXQO_API_KEY` | not set | Hosted mode only. The key that every account's requests go out with. A self-hosted install does not read it. There you enter the key in the app, under Settings. |
| `MEDIA_MAX_BYTES` | `26214400` | The largest image or video the app stores, in bytes. The default is 25 MB. The app does not store a larger file. |
| `MEDIA_MIN_FREE_BYTES` | `1073741824` | The app stops storing media when the disk has fewer free bytes than this. The default is 1 GB. Tracking goes on without the files. |
| `SMTP_HOST` | not set | The mail server's host name. Set all five mail settings, or none. |
| `SMTP_PORT` | not set | The mail server's port. Port 465 uses TLS from the start. Any other port starts in plain text and upgrades when the mail server offers it. |
| `SMTP_USER` | not set | The user name for the mail server. |
| `SMTP_PASSWORD` | not set | The password for the mail server. |
| `MAIL_FROM` | not set | The sender of the app's mail, such as `Tracker <tracker@example.com>`. |
| `STRIPE_SECRET_KEY` | not set | Hosted mode only. This and the next three settings switch billing on. Set all four, or none. See [Run the hosted version](hosted.md). |
| `STRIPE_WEBHOOK_SECRET` | not set | Hosted mode only. The signing secret of the billing webhook. |
| `BILLING_TIERS` | not set | Hosted mode only. The subscription tiers, as JSON on one line. |
| `OPERATOR_EMAIL` | not set | Hosted mode only. The address that receives messages for the operator. |
| `USAGE_RATE_MICROS_PER_CREDIT` | `3136` | Hosted mode only. What one Vexqo credit of usage costs an account, in millionths of a dollar. |

With the mail settings in place, the app sends email digests and password reset links. Slack digests need no setting here. You paste a Slack webhook address in the app.

## Where the data lives

Everything the app stores is in the data folder. That is `data` in the install folder, or the `data` volume in Docker.

| Path | What it is |
|---|---|
| `app.db` | The database: the account, the competitors, their ads, products, prices, the timeline and the usage records. |
| `app.db-wal` and `app.db-shm` | Files that the database keeps next to `app.db` while the server runs. The `-wal` file holds the newest writes. The server folds them into `app.db` when it stops, and the two files go away. |
| `media/` | The stored images and videos of ads, one file each. |

The stored Vexqo API key and Slack address are encrypted with `APP_SECRET`. A copy of the data folder is of full use only together with that secret, so keep a copy of `.env` too, in another place than the data.

## Back up

Stop the app, copy the whole data folder, and start the app again. A stopped server leaves one complete `app.db`.

Without Docker:

```sh
cp -R data "backup-$(date +%F)"
```

With Docker:

```sh
docker compose stop
docker cp "$(docker compose ps -aq app)":/app/data "./backup-$(date +%F)"
docker compose start
```

If you find `app.db-wal` and `app.db-shm` in the folder while the server is stopped, it did not stop cleanly. Copy them along with `app.db`. They belong together, and the database needs them at its next start.

To restore, stop the app, put the files back into the data folder and start it. The user the server runs as must be able to write them. In the image that is the user `node`, with the id 1000.

`docker compose down` removes the container and keeps the volume. `docker compose down -v` deletes the volume and all your data with it.

## Reset a password

Without a mail server, the sign-in page cannot send a reset link. Set a new password from the command line, in the folder of the install.

Without Docker:

```sh
node dist/server/reset-password.js you@example.com 'the new password'
```

With Docker:

```sh
docker compose exec app node dist/server/reset-password.js you@example.com 'the new password'
```

The command reads the same settings as the server, so it needs `APP_SECRET` in `.env` or in the environment. It works while the server runs.

A reset signs the account out everywhere, revokes its agent tokens and clears its email and Slack digest destinations. Set those up again afterwards. Your shell keeps the command with the password in its history, so remove that line.

## Other commands

One more command ships with the build. It adjusts the balance of an account in hosted mode, and [Run the hosted version](hosted.md) says when to use it. In a production install it runs like the password reset:

```sh
node dist/server/adjust-balance.js <workspace id> <signed amount in dollars> <reference>
```

With Docker, put `docker compose exec app` in front.

## Update

Back up the data first. A new version can change the database when it starts, and those changes only go forward. To return to an older version, restore the backup you made before the update.

With Docker:

```sh
git pull
docker compose up -d --build
```

Without Docker, stop the server, then:

```sh
git pull
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

## One instance per database

Run one server on one data folder. The scheduler and the request queue live inside the server process and expect to be alone. Two servers on one database are not supported.
