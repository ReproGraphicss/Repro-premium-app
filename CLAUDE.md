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
- Pricing decision open: cost × 1.40 gives $10.22 ex GST for 101CVC, well under RRP
  ($24.95 incl GST ≈ $21.70 ex GST). Repro must choose the markup/margin before go-live.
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
default 40% markup, rounded to cents, ex GST. Inventory at a separate location
"Premium Apparel (supplier)". Find existing products by unique metafield `premium.style`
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
  - `app/lib/premium-import.server.js` — creates the supplier location and the unique
    `premium.style` metafield definition, finds products with `productByIdentifier`,
    sends `productSet`, sets stock on update, saves Shopify IDs, status IMPORTED.
  - Import button + "Open in Shopify" link in `app.upload.jsx`.
  - Scopes added: `write_inventory, read_locations, write_locations`. API version is now
    2026-10 in `shopify.server.js` and `.graphqlrc.js`.
  - Checks passed: 12 unit tests (`node --test app/lib/premium-pricing.test.js
    app/lib/premium-product.test.js`), dry run on the 3 saved styles, all GraphQL
    operations valid against the 2026-10 schema, lint and build clean.
- Committed and pushed up to `f964565` (id-metafield fix). The Fetch change in
  `app.upload.jsx` and these notes still need committing (27 Nov 2026).

Next:
1. Add `*.sqlite` to `.gitignore` (safety rule 5; `/prisma/dev.sqlite` is already ignored).
2. Settings screen (token encrypted, pricing rule, location, template).
3. Hourly stock/price jobs (`app/routes/cron.premium.jsx`, protected by CRON_SECRET).
4. Apparel product template on a duplicate theme (never the live theme).
5. Full test checklist, code review by an experienced Shopify dev, then go live in batches.

Go-live checks (don't forget):
- Choose the real pricing rule (40% markup gives ~half of RRP).
- Confirm with Premium that the token is read-only.
- The app creates a location "Premium Apparel (supplier)" (NZ, fulfils online orders).
  On the dev store it shows POS Pro (free there); check whether the live store would be
  charged for POS Pro on a new location, and that this location fits Repro's shipping.
- Delete leftover test products/definitions only with Farhan's OK.

## Reference docs (in Claude chat / claude.ai)

- Trends App Review & Build Plan: https://claude.ai/artifact/8QtnefrV2mpzkHqyuTWMAb
- Step-by-Step Build Guide: https://claude.ai/artifact/XBBMEWXqKqoaLDA5GUCc85
- Build Tracker sheet: https://claude.ai/artifact/9PdAPuhRnDY9QM15cNQ76H
