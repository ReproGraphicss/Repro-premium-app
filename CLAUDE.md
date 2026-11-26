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
- Auth: `Authorization: Bearer <token>`. **No token yet** — without it, prices are RRP
  incl. GST. With token: account price **ex GST**, one price per SKU, no quantity breaks.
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

## Progress

Done:
- Template app created and running on the dev store.
- `scripts/premium-check.mjs` — tested `/v1/prices` and `/v1/stock` for 101CVC (30 SKUs).
- Premium database tables migrated.
- `app/lib/sheet-import.server.js` + `app/routes/app.upload.jsx` — sheet upload works
  (test-styles.csv: 4 codes, duplicates ignored). Menu link in `app/routes/app.jsx`.

Next:
1. **Fetch from Premium** button: `app/lib/premium.server.js` + fetch action in
   `app.upload.jsx` (FAKE999 should become FAILED).
2. Import to Shopify as draft: `premium-pricing.js`, `premium-product.js`,
   `premium-import.server.js`; test that a second import keeps the same IDs.
3. Settings screen (token encrypted, pricing rule, location, template).
4. Hourly stock/price jobs (`app/routes/cron.premium.jsx`, protected by CRON_SECRET).
5. Apparel product template on a duplicate theme (never the live theme).
6. Full test checklist, code review by an experienced Shopify dev, then go live in batches.

## Reference docs (in Claude chat / claude.ai)

- Trends App Review & Build Plan: https://claude.ai/artifact/8QtnefrV2mpzkHqyuTWMAb
- Step-by-Step Build Guide: https://claude.ai/artifact/XBBMEWXqKqoaLDA5GUCc85
- Build Tracker sheet: https://claude.ai/artifact/9PdAPuhRnDY9QM15cNQ76H
