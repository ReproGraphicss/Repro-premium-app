# CLAUDE.md — Repro Premium Apparel App

Read this first, every session.

## What this project is

A Shopify custom app for **Repro Graphics** (New Zealand, reprographics.co.nz). It imports
**Premium Apparel** garments into Shopify and keeps their price and stock up to date, the
same way the existing "Repro Vendor Management – Trends Products" app does for the supplier
Trends.

How staff will use it (v1, Trends-style):
1. Upload an Excel/CSV sheet with a column `style` (e.g. `101CVC`).
2. Click **Fetch from Premium**: the app looks those styles up in Premium's catalogue and
   saves colours, sizes, SKUs, prices and stock in the database.
3. Click **Import to Shopify**: each style becomes one **draft** Shopify product with
   Colour × Size options and the exact Premium SKUs.
4. Hourly jobs update stock and prices of products already imported.

Out of scope for v1: browsing the whole catalogue, branding/decoration pricing,
placing orders with Premium.

## Who I am and how to help me

- I'm Farhan, Repro's website support person. I know the MERN stack basics but this is my
  first production app.
- **Explain before you edit.** Say what you will change, which file, and why, in simple
  English, comparing to MERN where useful (route file = React page + Express route,
  `loader` = GET handler, `action` = POST handler, Prisma model = Mongoose model).
- Make small changes, one step at a time, and tell me how to test each one.
- **Do not run git add/commit/push for me.** Tell me the commands and a good commit message;
  I run them myself so the history is mine.
- When something fails, show me the error and explain it before fixing it.

## Safety rules — never break these

1. Work only in the **dev store `repro-premium-apparel-dev.myshopify.com`**. Never connect to,
   install on, or change the live store `repro-graphics-4.myshopify.com` / reprographics.co.nz.
2. Never touch the Trends app, its code, its server (integrations.reprographics.co.nz) or its
   database.
3. Every product the app creates starts as **DRAFT** and is tagged `Premium Apparel`.
4. Use a **read-only** Premium token only. Never call `POST /v1/orders` or any write endpoint
   on Premium's API — orders there are real and immediate.
5. Secrets (Premium token, CRON_SECRET, encryption key) live only in `.env`. Never put them in
   code, commits, logs or chat. Check `.gitignore` covers `.env` and `*.sqlite`.
6. Never send Premium's cost price to the storefront (no public metafields, no app-proxy
   responses containing cost or markup). Cost goes on the Shopify inventory item (admin-only)
   and in our database.
7. Never use `prisma db push --accept-data-loss`. Use `prisma migrate dev` locally and
   `prisma migrate deploy` in production.
8. Ask me before deleting files, data or Shopify records.

## Setup (my machine)

- Windows. Project at `C:\repro-projects\repro-premium-app`.
- Use **Command Prompt** in VS Code, not PowerShell (PowerShell blocks `shopify.ps1`;
  in PowerShell use `shopify.cmd` instead).
- Node 22, Git, Shopify CLI. CLI logged in as codefarhan12@gmail.com.
- Shopify organisation: **Repro Graphics (249442936)**. App: `repro-premium-app`.
- Dev store: `repro-premium-apparel-dev` — plan Grow, currency NZD, prices exclude tax.
  Store country is locked to United States (Shopify restriction); set up NZ GST via
  Markets/Taxes when testing checkout.
- Run the app: `shopify app dev` (keep it running in terminal 1; press P to open).
  Stop it (Ctrl+C) before Prisma migrations on Windows.
- GitHub: private repo `Farhannn1212/repro-premium-app`, branch `main`.

## Stack

Shopify's React Router app template (JavaScript): React Router 7, React 18, Vite,
Polaris web components (`<s-page>`, `<s-section>`, `<s-banner>`…), App Bridge,
Prisma with SQLite locally (MySQL later on Hostinger), Shopify Admin GraphQL API 2026-10.
Use `barcodes`, not the deprecated `ProductVariant.barcode`.

## Premium Apparel API (NZ)

- Base: `https://api.premiumapparel.co.nz`. Docs: `/docs`, spec: `/v1/openapi.json`,
  FAQ: `/docs/faq`, changelog: `/docs/changelog`.
- Auth: `Authorization: Bearer <token>`. Without a token, prices are RRP incl. GST.
  With token: account price **ex GST**, one price per SKU, no quantity breaks.
  Token status (27 Nov 2026): **working token in `.env` as `PREMIUM_TOKEN`** (tested:
  `/v1/products` and `/v1/prices` return 200 with account prices, e.g. 101CVC cost $7.30
  vs RRP $24.95). Read-only status still to be confirmed with Premium. Master copy belongs
  in a password manager. A 401 `invalid_token` means the token is wrong/expired (the code
  after `onetimesecret.com/secret/` is a link ID, never the token). Restart
  `shopify app dev` after changing `.env`.
- **Pricing decided (27 Nov 2026): sell price = Premium cost (ex GST) + Repro's markup %.**
  The markup % is set by staff in Settings (default 40%: 101CVC $7.30 → $10.22).
- `GET /v1/products` — full catalogue (~1.8 MB), `{ products: [ … ] }`. Cannot filter by
  style (`?style=` returns 400). With `since`: `{ as_of, count, products, removed_styles }`.
  Style fields: `style, title, brand, category, fabric, features, html_description,
  size_chart (HTML), hero[], packing_units, colours[]`.
  Colour: `name` (code, e.g. BL), `description` (e.g. Black), `images[]`, `sizes[]`.
  Size: `size, sku, barcode, price (string), rrp, stock, stock_nz, stock_au, ships_from_au,
  units_per_carton`.
- `GET /v1/stock` and `GET /v1/prices` — filter by `style`, `product_id`, `sku` (max 200
  values), plus `since`. Return `{ as_of, count, items[], removed[] }`.
- Codes: style `101CVC` → product_id (one colour) `A101CVC2BL` → SKU `A101CVC2BL-LS`.
- Prices can be long decimals (`"34.950000000000003"`) — round to cents.
- Stock 0 = out of stock (keep live). SKU in `removed` = discontinued (set 0, flag, never
  auto-delete). Missing from a `since` reply = unchanged, NOT removed.
- Save the `as_of` bookmark only after a run fully succeeds. `since=1` = full rebuild.
- No rate limit; 5-second upstream timeout → 503, retry with backoff.

## Data model (prisma/schema.prisma)

`Session` (Shopify, don't touch), `PremiumSettings`, `PremiumStyle`
(status PENDING / FETCHED / IMPORTED / FAILED / REMOVED, `@@unique([shop, style])`),
`PremiumVariant` (`@@unique([shop, sku])`), `PremiumWatermark`, `PremiumSyncLog`.
The unique keys are what stop duplicate imports — keep them.

## Shopify mapping

One Premium style → one product. Options **Colour** (colour description) × **Size**.
Variant SKU = Premium SKU exactly. Price = cost × (1 + markup) or cost ÷ (1 − margin),
default 40% markup, rounded to cents, ex GST. **Inventory at an EXISTING location** chosen
in Settings (default: the store's primary location). **Decided 27 Nov 2026: the app must
not create locations or need POS Pro or any extra subscription** — the live store gets
nothing it doesn't already have. The app has only `read_locations` (no `write_locations`)
and uses `PremiumSettings.locationId` if set, else Shopify's primary location
(`location` query without an id). Find existing products by unique metafield `premium.style`
and re-use variant IDs by SKU so a second import updates, never duplicates.
Title, handle, description and photos are set only on first import (staff own them after).

**`productSet` rule (important):** for list fields (variants, metafields, files, tags,
collections) Shopify deletes anything not in the list. So on update we send EVERY variant
(discontinued ones too) with its ID, and never send files, metafields, tags, title,
description or status. `inventorySetQuantities` / `inventoryActivate` need an
`@idempotent(key:)` directive from API 2026-04. Some Premium barcodes contain letters
(e.g. `10W8J2LSM0`): only label 8/12/13/14-digit barcodes as GTIN.

## Progress

Done:
- Template app created and running on the dev store.
- `scripts/premium-check.mjs` — tested `/v1/prices` and `/v1/stock` for 101CVC (30 SKUs).
- Premium database tables migrated.
- `app/lib/sheet-import.server.js` + `app/routes/app.upload.jsx` — sheet upload works
  (test-styles.csv: 4 codes, duplicates ignored). Menu link in `app/routes/app.jsx`.
- **Fetch from Premium** (`app/lib/premium.server.js` + button) — GET-only client with
  retry/backoff, 5-min catalogue cache, saves styles + SKUs, flags vanished SKUs as removed.
  Tested on dev store: 3 fetched, FAKE999 FAILED ("not found"), 101CVC=30, 102=65,
  1301=112 SKUs, no duplicates, sync log written.
- **Import to Shopify — tested on the dev store (27 Nov 2026):** first import 3 created
  (101CVC, 102, 1301 as DRAFT, 207 SKUs linked, supplier location created); after Fetch
  with the real token, second import 3 updated with the SAME product IDs (101CVC =
  10468145791041), cost $7.30 → price $10.22, no duplicates; a staff title edit was kept.
  Fix found in testing: `premium.style` must be metafield type **`id`** (Shopify rule for
  custom-ID lookups; `id` is unique automatically). Fetch now also refreshes IMPORTED
  styles (they stay IMPORTED; click Import to push changes). Parts:
  - `app/lib/premium-pricing.js` — markup/margin in whole cents (24.95 → 34.93 at 40%).
  - `app/lib/premium-product.js` — builds `productSet` input (DRAFT, tag, `premium.style`
    metafield, Colour × Size, exact SKUs, cost on inventory item, photos on create only).
  - `app/lib/premium-import.server.js` — picks an EXISTING stock location
    (`resolveStockLocation`), creates the `premium.style` (type `id`) definition, finds
    products with `productByIdentifier`, sends `productSet`, sets stock on update, saves
    Shopify IDs, status IMPORTED.
  - Import button + "Open in Shopify" link in `app.upload.jsx`.
  - Scopes: `write_products, write_inventory, read_locations` (+ template's metaobject
    scopes). API version 2026-10 in `shopify.server.js` and `.graphqlrc.js`.
  - Tests: `node --test app/lib/crypto.server.test.js app/lib/premium-pricing.test.js
    app/lib/premium-product.test.js` (18 tests).
- **Location change — tested on the dev store (27 Nov 2026):** the first version created
  a "Premium Apparel (supplier)" location (it showed POS Pro). Replaced by "use an existing
  location" and `write_locations` removed. Old test products and the supplier location
  were deleted (Farhan's OK); re-import gave 3 created (101CVC = 10468255760449, 102 =
  10468255957057, 1301 = 10468256284737), all 207 SKUs linked, stock on "Shop location",
  no location saved in settings (primary used). Committed as `538ae90`.
- `.gitignore` now ignores `*.sqlite` anywhere. `app/lib/crypto.server.js` (AES-256-GCM,
  key `ENCRYPTION_KEY` in `.env`) done with tests — Settings step 3a.
- **Settings screen (3b + 3c) — tested on the dev store, committed `d4168a9`:** `app/routes/app.settings.jsx`
  (menu link "Settings"): save token (tested read-only with Premium first, stored
  encrypted, never shown), Test connection, Remove saved token, markup % with live
  preview, existing-location dropdown, template name. Token order: Settings → `.env` →
  none (`app/lib/premium-token.server.js`); per-token catalogue cache. 23 tests.
  Tested 27 Nov 2026: token saved in Settings (stored as `v1:…`, the stored text does
  not contain the token, the app uses source "settings"), markup change + Import updated
  the 3 products (0 created · 3 updated). Markup is back at 40%. `.env` still has
  PREMIUM_TOKEN as a backup.
- **Stock/price sync — tested on the dev store (27 Nov 2026):**
  - `app/lib/premium-sync.js` (pure planner, tests) — only imported SKUs; missing from a
    `since` reply = unchanged; `removed` = stock 0 + flag, never delete; `resendAll`
    (Full check) re-sends every SKU; `repriceAll` ready for auto-reprice.
  - `app/lib/premium-sync.server.js` — `runPremiumSync(admin, shop, { full })`: bookmarks
    in `PremiumWatermark` ("stock", "prices"), `/v1/stock` + `/v1/prices?since=`, Shopify
    stock via `inventorySetQuantities`, price + cost via `productVariantsBulkUpdate`, DB,
    bookmarks saved ONLY after full success, `PremiumSyncLog` job "sync", per-shop lock.
  - Buttons on the styles page: **Sync now** (only Premium's changes) and **Full check**
    (overwrites hand edits in Shopify, reprices with the current markup) + "Last sync".
  - `app/routes/cron.premium.jsx` — `POST /cron/premium` with
    `Authorization: Bearer <CRON_SECRET>` (`.env`); GET → 405, wrong/no secret → 401;
    uses `unauthenticated.admin(shop)` for every shop with imported products.
  - Tests passed: first sync 207 checked; a hand edit in Shopify (stock 5) was ignored by
    Sync now and fixed by Full check (back to 113, prices back to $10.22); cron URL with
    the real secret → HTTP 200 "207 SKUs checked". Feed facts: full feed = 15,142 SKUs
    (~3 MB, <1 s); `since=<as_of>` right after returns 0. 34 tests.

Next:
1. Schedule `POST /cron/premium` every hour once the app is hosted (Hostinger cron or
   an external scheduler), with CRON_SECRET in the server's environment variables.
2. Later (Farhan, 27 Nov 2026 — not urgent): saving a new markup % in Settings should
   reprice ALL imported products in Shopify automatically (no extra Import click).
   Approach: after Save settings, call `runPremiumSync(admin, shop, { repriceAll: true })`
   (until then: click Full check).
3. Apparel product template on a duplicate theme (never the live theme).
4. Full test checklist, code review by an experienced Shopify dev, then go live in batches.

Go-live checks (don't forget):
- Set the real markup % in Settings (rule decided: cost + markup %), then Full check.
- Server needs the same `ENCRYPTION_KEY` and a `CRON_SECRET` (copies in password manager).
- **Still open:** confirm with Premium that the token is read-only.
- No new locations, POS Pro or paid add-ons on the live store; pick an existing location.
- Dev store test records (the 3 test products and the "Premium Apparel (supplier)"
  location) may be deleted — Farhan OK'd this on 27 Nov 2026. Keep the `premium.style`
  (type `id`) definition: the app needs it. Never delete anything on the live store.

## Reference docs (in Claude chat / claude.ai)

- Trends App Review & Build Plan: https://claude.ai/artifact/8QtnefrV2mpzkHqyuTWMAb
- Step-by-Step Build Guide: https://claude.ai/artifact/XBBMEWXqKqoaLDA5GUCc85
- Build Tracker sheet: https://claude.ai/artifact/9PdAPuhRnDY9QM15cNQ76H
