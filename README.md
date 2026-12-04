# Repro Premium Apparel

A Shopify embedded app for Repro Graphics (reprographics.co.nz). It imports **Premium Apparel** garments into Shopify as draft products and keeps their price and stock up to date every hour, the same way the Repro Vendor Management (Trends) app does for Trends.

Project notes, decisions and safety rules: see `CLAUDE.md`.

## What it does

1. **Upload** an Excel/CSV sheet with a `style` column (e.g. `101CVC`). No row limit (5 MB file limit, like Trends); invalid codes are skipped. **Import all** then imports every style one by one with a progress bar.
2. **Fetch from Premium** reads those styles from Premium's API (read-only: GET requests only) and saves colours, sizes, SKUs, costs and stock in the app's database.
3. **Import to Shopify** creates one **DRAFT** product per style (tag `Premium Apparel`, options Colour × Size, Premium's exact SKUs), up to 20 styles per click. A second import updates the same product, never a duplicate.
4. **Hourly sync** (`POST /cron/premium`) updates stock, cost and price of imported products. Discontinued SKUs go to stock 0; nothing is ever deleted automatically.

- Sell price = Premium cost (ex GST) + markup % (Settings; default 40%). Changing the markup reprices every imported product straight away.
- Cost is stored only on the Shopify inventory item (admin-only), never on the storefront.
- Stock is tracked at an existing location (Settings, default: the primary location); overselling is denied.
- New products are added to Online Store, Point of Sale and Shop (they stay Draft until staff set them Active).
- Product page: the store's `tees-polos` template; the app fills Specifications, the top line, Short description and colour photos only where they are empty.

Admin pages: **Home** (overview), **Premium styles** (upload, fetch, import, sync, table), **Activity** (run history), **Settings** (Premium token, markup, location, template, status).

## Environment variables

Local development reads `.env` (never committed). Production values go only into Hostinger's environment variables; `hostinger.env.example` lists the names.

| Variable | Where | Purpose |
|---|---|---|
| `NODE_ENV` | server | `production` |
| `PORT` | server | Set by Hostinger |
| `SHOPIFY_APP_URL` | server | `https://premium.reprographics.co.nz` (the CLI sets it locally) |
| `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET` | server | Production app's client ID and secret (the CLI sets them locally) |
| `SCOPES` | server | Same list as `[access_scopes]` in the TOML file |
| `DATABASE_URL` | server | MySQL `repro_premium` (locally SQLite `prisma/dev.sqlite`, no variable needed) |
| `ENCRYPTION_KEY` | both | 32 random bytes, base64. Encrypts the Premium token saved in Settings |
| `CRON_SECRET` | both | At least 32 characters. Required by `POST /cron/premium` |
| `PREMIUM_TOKEN` | local only | Optional backup token for development. On the server, save the token in Settings |

## Local development (dev store only)

Use Command Prompt (in PowerShell use `shopify.cmd`).

```
npm install
npx prisma migrate dev
npm run dev
```

Press **P** to open the app on the dev store `repro-premium-apparel-dev`. Restart `npm run dev` after changing `.env` or `shopify.app.toml`. Stop it before Prisma migrations on Windows.

Checks:

```
node --test app/lib/*.test.js
npm run lint
npm run build
```

## Two database schemas

| File | Database | Used by |
|---|---|---|
| `prisma/schema.prisma` + `prisma/migrations/` | SQLite | your computer |
| `prisma/production/schema.prisma` + `prisma/production/migrations/` | MySQL | Hostinger |

Keep them in step: change a field in both files. `app/lib/schema-match.test.js` fails if they differ. For a production change, make the MySQL migration with `prisma migrate diff` and commit it; the server applies it with `prisma migrate deploy`. **Never** use `prisma db push --accept-data-loss`, and never run `prisma generate --schema prisma/production/schema.prisma` on your computer.

## Deployment on Hostinger

Same Hostinger account as the Trends app, but its **own** sub-domain and database. Never reuse the Trends ones.

1. In hPanel create the sub-domain `premium.reprographics.co.nz` and an empty MySQL database `repro_premium` (with its own user).
2. Create a Node.js Web App (Node.js 22) from the GitHub repository, branch `main`.
3. Add the environment variables from `hostinger.env.example`.
4. Build command:

   ```
   npm run build:hostinger
   ```

   (Prisma client for MySQL → app build → copy `prisma/production` into `build/prisma-production`. No database access during the build: Hostinger's build machine may not log in to MySQL. The copy is needed because Hostinger does not deploy the `prisma/` folder.)
5. Entry file `server.mjs` (start command `npm run start:hostinger` where one is asked for). At start-up it first runs `prisma migrate deploy` (only for a `mysql://` `DATABASE_URL`), then loads the app. If the migration fails, every page answers 503 "Application failed to initialize" and the runtime log shows Prisma's error.
6. Check the health address. It should show `"ok": true` and `"database": "ok"`:

   ```
   https://premium.reprographics.co.nz/health
   ```

7. Shopify production app (once): run `shopify app config link`, choose **Create a new app**, name it `Repro Premium Apparel`, config name `production`. Then make `shopify.app.production.toml` look like this (keep the `client_id` the CLI wrote):

   ```toml
   client_id = "<written by the CLI>"
   name = "Repro Premium Apparel"
   application_url = "https://premium.reprographics.co.nz"
   embedded = true

   [access_scopes]
   scopes = "write_products,write_inventory,read_locations,write_files,read_publications,write_publications,write_metaobjects,write_metaobject_definitions,read_shipping,write_shipping,read_themes"

   [webhooks]
   api_version = "2027-01"

     [[webhooks.subscriptions]]
     uri = "/webhooks/app/uninstalled"
     topics = [ "app/uninstalled" ]

     [[webhooks.subscriptions]]
     uri = "/webhooks/app/scopes_update"
     topics = [ "app/scopes_update" ]

   [auth]
   redirect_urls = [ "https://premium.reprographics.co.nz/auth/callback" ]

   [build]
   include_config_on_deploy = true
   automatically_update_urls_on_dev = false
   ```

   and deploy it:

   ```
   shopify app deploy --config production
   ```

8. In the Partner Dashboard choose **Custom distribution** for the live store and open the install link. The store owner installs it.
9. In the app's Settings: save the Premium token, set the markup, location and template `tees-polos`. Import one small batch and check it before anything else.
10. Add the cron job (below) only after that works.

## Cron jobs (like the Trends app)

Create these as **Custom** cron jobs in hPanel. Replace `YOUR_CRON_SECRET` with the server's `CRON_SECRET`. `--retry` is needed: Hostinger puts the app to sleep after 5 quiet minutes and the first answer while it wakes up is 503 "Application is starting".

### 1. Stock and price sync: every 15 minutes

**Cron expression:** `*/15 * * * *`

```
/usr/bin/curl -fsS --retry 6 --retry-delay 10 --max-time 60 -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://premium.reprographics.co.nz/cron/premium
```

### 2. Catalog: auto import + daily refresh, every 30 minutes

Fetches and imports newly uploaded style codes by itself, then refreshes products not refreshed for 24 hours (title, description, tags, status, photos when Premium's changed, branding, size guide…), like Trends' daily full refresh. A style Premium removed is set to Draft. It works in batches of 10 styles (set `CATALOG_BATCH`, max 20) so each run stays under Hostinger's 120-second limit.

**Cron expression:** `7,37 * * * *` (the 7-minute offset keeps it apart from the sync, like Trends' offsets)

```
/usr/bin/curl -fsS --retry 6 --retry-delay 10 --max-time 110 -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" "https://premium.reprographics.co.nz/cron/premium?mode=catalog"
```

The address answers 405 to GET, 401 to a missing or wrong secret and 400 to an unknown mode. Each run appears on the app's **Activity** page; a warning shows there when no sync has succeeded for an hour.

## Troubleshooting on Hostinger

- **Pages show 503 "Application failed to initialize"**: open the runtime log. `P1000` = MySQL refused the login. The host in `DATABASE_URL` must be **`localhost`**: the public host hPanel shows (e.g. `srv1763.hstgr.io`) counts as an external connection and is refused even with the right password. If it still fails, set the password again on the database page. `P1001` = wrong host.
- **The app keeps restarting**: check `DATABASE_URL` (host, user, password, database `repro_premium`). At start-up Shopify's session library checks the `Session` table and stops the app if MySQL can't be reached (it logs `MissingSessionTableError`). `/health` shows `"database": "error"` until it works.
- **The build log says npm skipped install scripts** (`npm warn install-scripts … prisma … esbuild`): newer npm versions do this. It was harmless in testing: `prisma generate` downloads its engine itself. If the build fails at `prisma generate`, that is the place to look.
- **`/health` answers 503 "Application is starting"**: normal for a second or two after a deploy or restart.

## Important files

- `server.mjs`: production server (Hostinger), with the Hostinger stdin fix from the Trends app.
- `app/routes/health.jsx`: `/health`, which checks the app and the database.
- `app/routes/cron.premium.jsx`: the secret-protected hourly sync address.
- `app/lib/`: the app's logic (Premium client, pricing, product builder, import, sync, encryption).
- `hostinger.env.example`: environment variable names for the server.
