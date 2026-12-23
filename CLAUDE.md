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

## Decisions 1 Dec 2026 (Farhan): features follow the Trends app

For FEATURES and app behaviour, copy the Trends app (Repro Vendor Management) exactly or as
close as possible, even where older notes below say otherwise. The safety rules (live store
read-only, never touch Trends, no Premium orders, no secrets in code/chat, no `db push
--accept-data-loss`, ask before deleting) still apply. Never copy Trends' security holes
(public endpoint showing cost/markup, key falling back to SHOPIFY_API_SECRET, cron via GET).
- New products **ACTIVE** (Trends: active unless the supplier marks it inactive); a style
  Premium removes → DRAFT. This replaces the old "always DRAFT" rule.
- Daily **full refresh like Trends** (02:02): re-sends title, description, photos, tags,
  status — staff edits to those are overwritten, like Trends. Price & stock every **15 min**.
  Catalog job every 30 min (fetch + import the next 25 uploaded codes automatically).
- Vendor = **"Premium Apparel"** (like Trends uses "TRENDS"); keep the real brand from
  Premium's API (`PremiumStyle.brand`) stored for later use.
- **Variant SKU = style code** (e.g. `102`) like the live AS Colour product (theme shows
  "SKU: 5001" = variant SKU, tees-polos lines 58–66/466); Premium's SKU (`A1022AR-LS`) goes
  in a hidden admin-only variant field for syncing. Staff/users search and work by style code.
  Sizes shown like Premium's website (women's `LS LM LL LXL L2XL` → `S M L XL 2XL`).
- Tags like Trends: `Premium Apparel`, style code, category, extra sheet columns as
  `name: value`. Handle like Trends: `title-stylecode`.
- **Branding like AS Colour 5001** (live, read 1 Dec 2026): `custom.branding_options` →
  metaobject "Print" (Print / Embroidery); `custom.logo_placement` → 6 variants of product
  "Logo placement - print" (`logo-placement`); `custom.embroidery_logo_placement` → 3 of them.
  Premium products copy these links from the reference product.
- No quote/calculator work: the live store already has a "Get a Quote" page.
- Build plan F1 product data · F2 branding · F3 Trends jobs · F4 Settings · F5 styles page ·
  F6 Activity (with the Trends look, U5b–d), then H6–H7.
- **F1 DONE + tested on dev (1 Dec 2026):** `app/lib/premium-naming.js` (+tests: `sizeLabels`,
  `productHandle`, `productTags`, VENDOR, `PREMIUM_SKU_FIELD`). `buildProductSetInput`: variant
  + inventory item SKU = style code; sizes via `sizeLabels`; every import re-sends title,
  handle, description, vendor, productType, status ACTIVE, tags; create-only: files,
  premium.style metafield, template; returns `premiumSkuByOptions` ("Colour|Size" → Premium
  SKU). `importOneStyle`: `availableHandle` (adds -2… if taken), variants told apart by
  selectedOptions, hidden `premium.sku` set with `metafieldsSet` (never productSet — it would
  replace the variant's other metafields), stock/DB links by Premium SKU; `findProductByStyle`
  reads premium.sku (fallback: old products whose SKU was still Premium's). Theme fields map by
  premium.sku; Specifications sizes use labels. Sheet: extra columns → `tagsByCode`
  ("column: value", empty cells skipped), saved in new column `PremiumStyle.sheetTags`
  (migration `20261201000000_premium_sheet_tags`, SQLite + MySQL, applied with `migrate
  deploy`; latest upload wins, like Trends). Dev result: 4 styles 0 created · 4 updated, all
  ACTIVE, vendor Premium Apparel, SKU = style code, premium.sku 232/232, sizes S–2XL, sheet tags
  on products; Full check 232 SKUs, 0 failed. 66 tests. Photos re-sent and "style removed by
  Premium → Draft" come with F3.
- **How the live tees-polos template works (read 1 Dec 2026):** branding is central in the
  theme editor — fallback options "Print/Embroidery" with icons, `logo_placement_product` =
  `logo-placement` ("Logo placement - print", 6 variants) used when a product's own fields are
  empty; per-product fields override (`custom.branding_options`, `print_logo_placement`,
  `embroidery_logo_placement`, `logo_placement`). Care Instructions = fixed text in the template
  JSON (for all products). Shipping and Returns = `custom.shipping_and_returns`. Size Guide button
  = `custom.size_guide` IMAGE. Companion Styles = `custom.companion_styles`. Specifications rows:
  size, paper_stock ("Fabric"), minimum_order, credentials, turnaround. No duplicate template
  needed for Premium.
- **F2 DONE + tested on dev (1 Dec 2026):** `app/lib/premium-extras.js` (+tests):
  `parseSizeChart`, `sizeChartSvg` (dark header, sizes like the buttons via `chartSizeLabel`,
  zebra rows, no notes), `turnaroundText` (ships_from_au → Specifications "Turnaround"),
  `pickCompanions` (≤4, same category, same brand first), `DEFAULT_BRANDING_REFERENCE`
  (`ascolour-mens-staple-t-shirts`). `premium-extras.server.js`: `readBrandingReference` (once per
  run), `fillExtras` (copies branding_options, logo_placement, print/embroidery_logo_placement,
  shipping_and_returns EXACTLY from the reference; size guide SVG uploaded via staged upload,
  file name has a content hash so it is reused; companions) — every import, like Trends.
  Shopify accepts SVG as a MediaImage and serves it at any width (tested). Settings: "Branding
  copied from" (new column `PremiumSettings.brandingReference`, migration
  `20261201010000_premium_branding_reference`) + Branding tile; dev setup button also creates
  `setupDevBrandingReference` (DEV ONLY: Print metaobject, "Logo placement - print" 6 variants,
  draft reference product). Lesson: a `.server` file can't be imported by page code even for a
  constant — keep shared constants in the plain file. Dev result: 4 styles, branding identical
  to the reference, size guides, turnaround, companions (101CVC none: only Singlet). 71 tests.
  Theme preview of 102 checked: SKU 102, size guide, Print/Embroidery, Turnaround, Companion
  Styles (1301, 2004CVC), Shipping and Returns, Care Instructions.
- **F3 DONE + tested on dev (2 Dec 2026), Trends' jobs:** `/cron/premium?mode=` — `prices`
  (default, stock+price sync, cron `*/15`) and `catalog` (cron `7,37`, `runCatalogJob` in
  `premium-jobs.server.js`: `pickCatalogBatch` = PENDING → FETCHED → IMPORTED/DISCONTINUED not
  refreshed for 24 h, batch `CATALOG_BATCH` 10 (env, max 20); fetch → `setProductsDraft` for
  styles Premium removed → import; PremiumSyncLog job "catalog"; DB "already running" check).
  Daily full refresh is done in batches (Hostinger: 120 s per request, sleeps after 300 s) —
  each product refreshed ~daily. New status **DISCONTINUED** ("Removed by Premium"): an IMPORTED
  style missing from Premium's catalogue keeps its Shopify link, product → DRAFT; found again →
  FETCHED → next import ACTIVE. Refresh like Trends: gallery re-sent only when Premium's hero
  photos differ (`galleryChanged`, so no daily re-uploads; replaces staff-added gallery photos),
  short description + top line always (`fillThemeFields refresh`). `catalogShops()` = stores
  with any uploads + offline session. Activity/Overview labels and schedules updated (sync warning
  after 1 h). Dev test: 5 styles 0 created · 4 refreshed · 1 removed by Premium (fake ZZGONE on
  the draft reference product; row left FAILED) in 24.9 s; second run "Nothing to do"; galleries
  still 2 hero photos each. 73 tests. **Farhan to change hPanel cron: sync `*/15`, add catalog
  `7,37` (commands in README).**
- **F4 (2 Dec 2026), Settings like Trends:** F4a (tested on dev): sales-channel tick boxes
  (`PremiumSettings.publicationIds`, publish ticked / unpublish unticked on every import),
  shipping profile (`shippingProfileId`, `deliveryProfileUpdate`), template dropdown from the live
  theme, style-code connection test; migration `20261202000000_premium_channels_shipping`; new
  scopes `read_shipping, write_shipping, read_themes`. F4b (Claude alone, layout checked with sample
  data, not yet in the real admin): Trends Settings look — tabs General / Theme fields, hero,
  Setup status tiles, "Store configuration" topic cards (Connection, Pricing, Shopify destination,
  Availability) with plain inputs (`pa-input`, React onChange works), side rail Test connection +
  Sync guidance. Token field empties after a successful save. Loader/action unchanged.
- **F5 (2 Dec 2026), styles page like Trends Products:** `premium-products.js` (+tests:
  `parseStoreStatus`, `variantDetails`) and `premium-products.server.js`: `readProductStatuses`,
  `setStylesStatus` (Active/Draft), `publishStylesToOnlineStore`, `removeStylesFromList` (SAFE:
  product → DRAFT and kept, never deleted; DB rows removed; re-upload re-links by premium.style).
  Page: metric cards, Trends table (#, product + SKU = style code, Updated, Pricing, Sync state,
  Store status dropdown, Stock, Details pop-up per colour × size, Open / Remove), bulk bar (Fetch
  details, Sync to Shopify, Publish Online Store, Set status, Remove), confirm pop-ups. Dev test
  (runner): 102 Draft → Active, publish OK, throwaway ZZF5TEST removed with its SKUs. NOT built
  (need Farhan): Trends' "delete from Shopify" (deletes records, rule 8) and per-product markup
  (needs a DB column + pricing changes in import and sync).
- **F6 (2 Dec 2026), Activity like Trends Sync Activity:** new column `PremiumSyncLog.details`
  (JSON item list, max 500; migration `20261202010000_premium_log_details`, SQLite + MySQL
  LongText). `premium-activity.js` (+tests: encode/parse, `syncDetails` old → new per SKU,
  `styleDetails`), `saveLogDetails` never fails a run. Sync, fetch, import and catalog record items.
  Page: job tabs with schedules, Refresh, latest-run cards, run history (Started, Job, Status,
  Summary, Changes "View N items", Duration), search also finds SKUs/styles inside the item lists,
  pop-up via `?run=<id>`. Dev test: Full check recorded `101CVC · A101CVC2BL-L2XL` stock 25 → 24;
  import recorded 102 updated; SKU search finds the run. 82 tests.
  **Windows:** `prisma generate` needs `shopify app dev` stopped (EPERM); until then the old client
  skips the item lists (runs still logged) and the Activity search falls back to messages only.
- **Faster wake-up on Hostinger (2 Dec 2026), `server.mjs`:** Hostinger sleeps the app after 5 idle
  minutes. (1) Requests that arrive while it starts now WAIT (up to 25 s, `STARTUP_WAIT_MS`)
  instead of getting 503 "Application is starting" — no reload needed. (2) `prisma migrate deploy`
  (~3 s) runs only when needed: after success a marker `.applied-migrations` (list of migration
  folder names) is written next to the schema (`build/prisma-production/` on Hostinger, rebuilt
  on every deploy); same list on the next wake-up → "migrations already applied (skipped the
  check)". New deploy or new migration → check runs again. Marker is gitignored. Rehearsed
  locally with a fake MySQL URL: no marker → migrate runs (request waited, then 503 on DB error,
  no marker written); matching marker → skipped, 200; stale marker → runs. 82 tests.
- **Go-live checklist test run (2 Dec 2026, Claude in the built-in browser, hosted app, dev
  store):** sections 1, 3, 4 passed (20 boxes ticked in the checklist doc). 15-min sync timer
  works; **catalog timer never ran → Farhan to add the hPanel cron `7,37` `?mode=catalog`.**
  Browser notes: clicks only reach the app iframe at the pane's own size (no resize emulation);
  admin `…myshopify.com/admin/<resource>.json` URLs give read-only JSON (products, variants,
  inventory_items, metafields); the Shopify connector is signed in to the LIVE store — never
  use it for dev checks. Fixed after the run: `app/lib/use-result-notice.js` (result banner
  scrolled into view + App Bridge toast, used by styles + Settings pages); CSS: `.pa-shell`
  single `minmax(0,1fr)` column (long banners wrap, no page overflow), styles table min-width
  920px with sideways scroll inside its card, Store status dropdown fixed 88px.
- **Companion fix (2 Dec 2026):** Import showed "metafields.N.value references non-existent
  resource" on 102/1301 because 2004CVC had been deleted + re-created (new product ID) and the
  others still pointed at the old ID; `metafieldsSet` then failed the whole batch (branding and
  size guide too). Now `fillExtras` saves companions in their own call, only IDs that still
  exist (`nodes(ids:)`), and the import refreshes its candidate list after each style.
  101CVC has no companions by design (only singlet in its category). Colour photos: dev theme
  JS = live JS, and live AS Colour variants also have no featured media (only
  `custom.variant_images`), so the theme path is the same; Premium has 4 photos per colour
  (theme: 1 big + 3 small), AS Colour has 2 (both big).
- **Swatch colours (2 Dec 2026):** the theme colours swatches from Theme settings → Color options →
  "Color name and code map" (`settings.product_card_colour_map`, lines `Name:#hex`, exact name,
  any case; unknown → grey `#d9d9d9`). Live list has 532 names; of Premium's 465 colour names 100
  are in it. `docs/premium-colour-codes.docx` = paste block for the other 355 (codes measured
  from the middle of Premium's first photo per colour, check by eye) + 10 without a photo.
  Farhan adds them to the live theme himself (rule 1: Claude never writes live).
- **UI polish + loading (2 Dec 2026):** checked every page at 1200 / 768 / 390 px (static
  previews + headless Chrome; phone shots through a 390px iframe because headless Chrome has a
  minimum window width). `app.jsx` `PageLoading`: thin bar at the top + App Bridge
  `shopify.loading()` + old page faded while another page loads (before: no sign for seconds).
  Home and Settings loaders now run their reads with `Promise.all` (Settings had 6 Shopify
  calls one after another). CSS: no text under 11px; new upload box (`pa-file`) and action cards
  (`pa-pm__…`) on the styles page; s-badge is `display: contents`, so wrap it in
  `.pa-badge-keep` or it gets cut ("Cost + 4…"); 2 × 2 number cards on phones; Activity job tabs
  scroll on phones; Settings "Save settings" bar is sticky.
- **Pop-up fix (2 Dec 2026, found in the real admin):** `.pa-modal-backdrop` (styles page
  Details / Remove / Set status / Publish pop-ups) had NO base CSS since F5, so pop-ups opened
  at the bottom of the page. Added fixed backdrop like `.pa-log-modal-backdrop`; pop-up tables
  nowrap + sideways scroll on phones. Checked in admin after 65b4bc2: page switches < 1 s
  (Settings ~2 s), table columns fit with sideways scroll, badges not cut.
  Bulk bar now wraps (dropdown was squeezed to its arrow at ~800px), commit f3cf145.
  Checklist section 5 run in the admin (2 Dec): Details, Store status Draft↔Active, bulk Fetch /
  Sync / Publish / Set status, Activity View N items + style search all pass. Left: a real
  Remove of a throwaway style (needs a sheet upload). Hosted Settings markup is 59.91%.
- **GTIN check digit (3 Dec 2026):** 711 import failed "GTIN barcode checksum validation failed
  for '00821780033303'". 1,911 Premium barcodes (35 styles) are 8/12/13/14 digits with a WRONG
  check digit. `isValidGtin` (premium-product.js, tests) labels GTIN only when the check digit is
  right; others are sent without a type (like barcodes with letters). To verify after deploy:
  711 imports ("1 created"), then the real Remove test (Remove → re-upload → "0 created · 1 updated").
  **Verified 4 Dec 2026:** 711 imported (Active, 1 variant); Remove → re-upload → Import "0 created ·
  5 updated · 0 failed". Test connection OK with the read-only token. Markup back at 40%.
  Checklist section 5 complete.
- **Import all like Trends' Sync all (4 Dec 2026):** the styles page button "Import all (N)" loops
  in the browser, ONE style per request to `app/routes/app.import-one.jsx` (JSON route: `start` →
  codes + Activity run, `one` → `importStylesToShopify(admin, shop, [style])`, `finish`), progress
  bar + Stop, tab must stay open. No 20-per-click limit for staff any more (ticked "Import
  selected" still 20). Upload row limit 1,000 → 20,000 (5 MB file limit is the real cap, like
  Trends). Same day: duplicate Colour × Size SKUs in Premium's data (53 styles) get the product
  code in the colour name (`clashFreeColourLabels`); LABTEE/OODLI/SLEREM have no price (Remove);
  GBM0012 photo URLs have spaces (pending). Trends feature gap list given to Farhan 4 Dec 2026:
  pending Check issues/repair, per-product markup, quote-only products, default status setting,
  markets, corporate pack (?), delete from Shopify (needs OK).
- **Template decided by Farhan (10 Dec 2026): Premium products use `tees-polos` (shared with
  AS Colour), no copy for now.** Nothing changes on live. Shared means: edits to that template
  in the theme editor, or to its section/JS, change AS Colour AND Premium pages. A separate copy
  (`premium-apparel`, ~1 h, keep class/data names and add it to `header.liquid`'s sticky-header
  `when` list) only when Premium pages must behave differently (e.g. out of stock → Get A Quote).
  A trial copy was made on the dev theme and removed again the same day. Catalogue sheet:
  `docs/premium-apparel-catalogue.xlsx` (495 styles: 404 import, ACCTIEWOV partly ($0 SKU),
  90 not: 3 services with no price, 15 `_`/space codes (mostly PremSub), 72 with no SKUs).
- **Photo links fix (10 Dec 2026), `app/lib/premium-photos.js` (+tests):** Premium's file names
  can contain spaces; their feed splits hero links at the spaces (5000B, GBM0012), leaves spaces
  in colour links ("File URL is invalid") and lists bare `live2/` folder links (UFlex caps).
  `cleanPhotoUrls` joins split pieces with a space, drops folder links, writes spaces as `%20`
  (apostrophe stays: `%27` gives 404 on Premium's image server). `photoStem` = shared name
  compare for galleryChanged/matchFiles (Shopify renames spaces); `photoSearchPrefix` = safe
  Files search. Colour photos Premium's image server answers 404 for are skipped (HEAD check,
  image server only, never the API). Whole catalogue checked: 7 links changed, all 200 except
  GBM0012's white single (missing at Premium). $0-price fix NOT built (Farhan, 10 Dec 2026):
  the 91 non-importable styles are not garments; a $0 SKU fails safely and shows in red.
- **Variants over 250 + stray spaces (10 Dec 2026):** 5000 (317) and 1717 (358) are the only
  styles over 250 variants (Shopify allows 2,048). Variants are now read 250 per page everywhere
  (`findProductByStyle`, new `allVariants` after productSet, theme-fields photos); before, variants
  251+ never got premium.sku and were not synced. Colour/size names are tidied (`tidyName`: trim,
  single spaces) because Shopify trims option values (R482X " Safety Yellow / Black", UC25600
  "White / Black Mesh "). `linkVariantsByOptions` self-repairs variants without premium.sku by
  exact Colour + Size (one Premium SKU, not taken); hand-added variants still stop the import.
  To verify after deploy: import 5000, 1717, R482X, UC25600 → updated, no Problem; Full check
  SKU count up by ~185.
- **Verified 14 Dec 2026:** import of 5000, 1717, R482X, UC25600, RF494 → "0 created · 5 updated ·
  0 failed"; 5000 shows 317 variants with stock. Styles search now ranks by relevance
  (`sortBySearch` in premium-products.js: exact code, starts with, contains, title only; the chosen
  sort orders within each group). Catalog timer added in hPanel by Farhan as two jobs (`7 * * * *`
  and `37 * * * *`), both ran.
- **Check issues / Repair like Trends (14 Dec 2026):** styles page button "Check issues" (read-only):
  `premium-audit.server.js` reads every vendor "Premium Apparel" product (premium.style, variantsCount,
  100 per page) + saved links not found that way (`nodes(ids:)`); `buildPremiumAudit` (premium-audit.js,
  tests) lists: Premium details not saved (2001CVC), not linked / link to a different or deleted
  product, Shopify vs Premium variant count, SKUs not linked, last import failed → "Repair available";
  unmanaged variants, 2+ products per style, Premium Apparel products not in the list, fetch failures
  (FAKE999) → "Manual review" (can't be ticked). PENDING/REMOVED/DISCONTINUED are skipped. Repair =
  Import all loop with the ticked styles (`start` + `styles`, `one` + `fetch=1` → fetch from Premium,
  then import), Activity run "Repair: …", then checks again. Never deletes. First run on dev
  (14 Dec): 407 checked, 406 in Shopify, 400 correct; flagged AT, PANTS, SINGLET, JERSEY, S450,
  2001CVC only because Premium gives them NO title (account feed: 2001CVC = 1 colour, 6 SKUs, no
  title; the public feed has 37 colours). Fixed: "details not saved" = no rawJson (not no title);
  table shows the code for untitled styles; Repair result shown at the top of the re-opened pop-up.
- **Trends gaps built (18 Dec 2026, Farhan's choices), migration
  `20261218000000_premium_markup_status` (SQLite + MySQL):**
  1. Per-style markup: `PremiumStyle.markupPercent` (null = Settings). `percentFor` /
     `parseStyleMarkup` (premium-pricing.js, tests) used by import (per style), sync
     (`planSync` `percentByStyle`, test), Activity price items, table and Details. Pricing cell =
     button → "Pricing for X" pop-up (empty = Settings); saving runs `repriceStyle`
     (premium-sync.server.js: that product's prices only, 250 per call).
  2. Settings "New products start as" Active/Draft (`PremiumSettings.newProductStatus`, default
     ACTIVE). `buildProductSetInput` sends status ONLY when creating or when the style is not
     IMPORTED (back from DISCONTINUED / re-uploaded after Remove); after that staff own
     Active/Draft (before: every import re-sent ACTIVE, like Trends). Removed by Premium → Draft.
  3. Delete from Shopify (Farhan's OK for the feature): bulk "Delete from Shopify + list" (rows
     deleted) and "Delete from Shopify only" (row → REMOVED "Deleted in Shopify", links cleared,
     timers don't re-create; upload again for a new product). Pop-up needs DELETE typed. Only
     products whose premium.style = that style are deleted; logged in Activity (Import tab).
  4. Markets: nothing to build — Trends' "markets" = sales channel tick boxes (F4a).
  **Verified on dev by Farhan (21 Dec 2026):** markup, status and both delete buttons work.
  ACCTIEWOV and FAKE999 removed from the list.
- **Checklist 5b run by Claude in the browser (21 Dec 2026):** 12 of 16 pass (timers 147 runs/24 h
  0 problems, search, 5000 = 317 variants, Import selected, Import all + Stop, GBM0012, Check issues
  400/400 correct, Activity SKU search; markup + deletes by Farhan). Trends live settings (read-only):
  primary location automatic, shipping profile "Trends Products", Online Store + POS, markup 40%.
  Swatch paste file `docs/premium-colour-codes-paste.txt` (355 lines, not committed).
- **Full check + markup reprice in batches (21 Dec 2026):** a Full check of 400 products took 4 min
  17 s in one request; the page showed "401 Unauthorized" after ~90 s. Now like Import all: browser
  loop `app/lib/sync-batches.js` (`runSyncBatches`, +tests) → `app.import-one.jsx` intents
  `syncStart` / `syncBatch` / `syncFinish` → `startSyncBatches` / `runSyncBatch` / `finishSyncBatches`
  (premium-sync.server.js, `SYNC_BATCH` 20 products, Premium full feeds cached 10 min per shop, the
  open Activity run makes the timer and Sync now wait). Settings: markup change returns
  `reprice: true` and the page reprices with a progress bar (mode "reprice"). Bookmarks untouched.
  Phone CSS: action cards shrink (1 column under 480 px); pop-ups are flex columns with the buttons
  sticky at the bottom.
  **Re-test 22 Dec 2026 (hosted, dev):** Full check ran in batches with progress bar, no 401, but
  60 of 400 products failed with "Shopify request failed: undefined" (the library throws a bare
  Response on HTTP errors 429/5xx/401) and it took ~15 min (catalog job ran at the same time).
  Fixed: `gql` reports "HTTP <status>", each product's stock + prices are sent on their own with one
  retry after 3 s (`twice`), a failed product no longer fails its whole batch, failed products are
  listed in Activity and their DB rows are not saved (re-sent next time). Phone check (375 px) of
  every page: OK except Settings Setup status badges (squeezed "O.") → wrapped in `.pa-badge-keep`;
  the compact-pop-up sticky footer rule broke the wide Details footer → limited to `.pa-modal--compact`.
  **Verified 22 Dec 2026 after deploy:** Full check 14,449 SKUs, 0 failed, ~7 min (400 products,
  20 per batch); Details pop-up footer OK; Setup status badges show "OK" (names then wrapped
  mid-word → tile header now wraps the badge to its own line; deployed e70c545, seen OK at 375 px).
  **Second re-test 22 Dec 2026 (hosted, dev):** markup 40 → 41: prices sent for 13,803 SKUs, 0 failed
  (~5 min), 101CVC $7.30 → $10.29 in Shopify, then set back to 40. Every page at 768 px and the
  Details, Pricing, Delete and Check issues pop-ups at phone + tablet width fit. Fixed after it,
  deployed f7da229 and verified the same day (14,449 SKUs, 0 failed): Settings header badges wrapped ("Connect…" was cut at 768 px); reprice progress repeated in the
  sticky Save bar; Save stays disabled from the save until the reprice ends; an old reprice message no
  longer hides the next result; the second run showed 15,409 SKUs (one 960-SKU batch request reached the
  server twice, harmless) → the finish message now uses the browser's count. Browser note: with size emulation, clicks/scroll don't reach the app
  frame — open the pop-up at pane size, then resize. A hidden second tab doesn't load the app.
- **Decided by Farhan (22 Dec 2026): new products are always ACTIVE.** Settings "New products start as"
  stays on Active (dev and live); the Draft option is not used, so its checklist test is not needed.
- **Decided by Farhan (22 Dec 2026): ONE Shopify app, like Trends.** Go live with the existing app
  `repro-premium-app` (already on Hostinger); do NOT create a second "production app". This replaces
  H6 below and README step 7. Trends' two toml files have the same client_id = one app. Shopify docs:
  `shopify app dev` changes the URL only on the chosen dev store. Shopify rule: a custom app installed on
  a store OUTSIDE its organisation needs an IP allowlist (Dev Dashboard → app → Settings; apps
  created after 20 Nov 2026 now, every custom app from 1 Jan 2027).
- **Go-live checks (22 Dec 2026, read-only):** the live store is not listed in the app's organisation
  (only the dev store is), so the IP allowlist is needed before install. Hostinger's address towards
  Shopify = `2a02:4780:6:1863:0:dfc:89d4:1` (Shopify's 30-day test: all hosted requests use it; the only
  other address is a home connection, local runs). If Hostinger ever changes it, every sync fails with
  403 → update the list. **IP allowlist ON since 22 Dec 2026** (Farhan saved it with a passkey; that
  address only); after it: Sync now 14,449 SKUs and import of 101CVC, 0 failed. Distribution method not chosen yet (permanent choice). Live store: plan Basic,
  `myshopifyDomain` = `chydbh-g0.myshopify.com` (admin handle repro-graphics-4). Shopify warning
  "Market-driven shipping update required": live store has it OFF, and we use the General profile (app
  touches no shipping), so not a blocker; TODO copy Trends' `shipping-compatibility.server.js` check
  before 1 Jul 2027.
- **Go-live blocker (22 Dec 2026):** choosing Custom distribution needs Shopify's identity check of the
  PARTNER organisation (249442936): photo ID + selfie by owner/admin. **Farhan does not want to give
  documents: never push for it.** Trends is a custom app from the agency's account (Webskitters), so that
  check was on their side. Route without it (Shopify docs): an app created in the live store's OWN
  organisation (215377043) needs no distribution method and no IP allowlist, installed from its
  "Installs" card. That means a second registration of the same code; Hostinger holds one app's keys, so
  the dev store would then use `shopify app dev`. Farhan has not decided yet.
- **Farhan (22 Dec 2026) finds a second app confusing and wants the Trends way.** Public (App Store)
  distribution needs the SAME identity check, plus Shopify's review and a one-time US$19. Shopify's Partner Health also gates
  "releasing app versions" once enforced. Suggested: Repro's owner (owner/admin of 249442936) does the check;
  fallback = register in the live store's organisation.
- **At the end (after go-live), asked by Farhan:** update the "Premium App Code Guide"
  (https://claude.ai/artifact/HbLZC3mtLvgoQK47nM1EaA, from 28 Nov 2026) into the full story of the
  project, start to finish, explaining each part, so Farhan can check and learn the code. That page is currently PUBLIC.
- **Full check before go-live (23 Dec 2026), part 1 (no sign-in needed):** 113 tests, lint and build OK;
  hosted /health OK, cron GET 405 / no secret 401. `docs/premium-can-sell.xlsx` (INTERNAL, shows cost, never
  commit): 293 styles can be sold, 198 left out; 55 would be priced above Premium's RRP at 40%. Fields filled
  from Premium for those 293: sizes, turnaround, category, a main photo 293; full description 292; spec
  fabric 250; top line 228; short description 226; size guide 179; every colour with photos 272.
  Found (1 and 2 fixed in part 2 below): (1) Premium's feed has "2001CVC" (37 colours, 222 SKUs) AND "2001CVC<tab>" (1 colour,
  no title); `getCatalogue` trims the code, so the bad entry overwrites the good one: that is why 2001CVC
  looked broken. (2) Descriptions with Premium's own text: RRP heading (ACCENT28L, Powershuttle, Subterra216),
  link to premiumcatalogue.co.nz (72800L), "Case Packs" (28 styles). (3) Live swatch list now has 442 names
  (532 on 2 Dec); the paste file was not added; 45 of the 65 colours of the first 5 styles would be grey,
  incl. Royal, Maroon, Irish Green, Super Pink, White Grey, which are not in the paste file.
- **Full check part 2 (23 Dec 2026, signed in, dev):** jobs OK: 148 runs in 24 h, 1 failed (catalog 1:07 pm,
  Shopify 403 Forbidden; every other run before and after passed, so not a permanent IP change; cause unknown,
  watch for repeats). Product pages in tees-polos checked (101CVC, 1301, 5000 in detail; fields of 102, 790S,
  ACCENT28L, 72800L): colour photos, price, size guide, Print/Embroidery, Specifications, companions OK; no
  sideways scroll at 375 px. The template does not show the full description, but Google's description text uses
  it. 711 is not in the dev store (deleted in the 21 Dec delete test). Premium's own photo files C1/D1 of 101CVC
  Charcoal Heather show a green top (their mistake).
  **Fixed in code, NOT deployed yet:** new `premium-catalogue.js` (+tests), used by `getCatalogue`:
  `catalogueByStyle` keeps the fuller copy of a doubled style (2001CVC → 37 colours); `cleanSupplierText` /
  `cleanFeatures` take out RRP, case packs, clearance / discontinued / no-returns / old offer notes and links
  (59 descriptions). `descriptionFacts` also reads labels sharing one line and a missing fabric (790S). 121 tests.
  The daily refresh applies it to existing products. Verify after deploy: fetch + import 2001CVC, 1301 without
  "Case Packs", 72800L.
  **Swatches:** live lost 90 names since the dev copy (Royal, Maroon, Irish Green, shirt/collar/cuff colours;
  who/why unknown). `docs/premium-colour-codes-paste.txt` rebuilt (405 lines = those 90 + all missing colours of
  the 293 sellable styles). Farhan pastes it into the live theme.
- **Re-test after deploy 3d058aa (23 Dec 2026, dev):** 2001CVC has its title, photos and 222 real SKUs (+6 old ones
  discontinued, stock 0); 1301, 72800L, 790S have no supplier notes left; the catalog job runs on the new code; other
  products follow with the daily refresh. 5000 (317 variants): the theme loads colours past variant 250 with sizes and photos.
  **Bug found:** the first import of 2001CVC failed "Not allowed to set available quantity when the item is
  already active at the location" (new variants on an EXISTING product: Shopify stocks them itself); the second import
  passed. Fixed, NOT deployed yet: `allVariants` also reads the stock level after saving, `planStock`
  (premium-product.js, test) decides, `inventoryActivate` is sent without a quantity, then `setStock`. 122 tests.
- **Catalog "Nothing to do" runs are now logged** (Trends logs every timer run): a finished
  PremiumSyncLog row, job catalog, checked 0.

## Safety rules — never break these

1. Build and test only in the **dev store `repro-premium-apparel-dev.myshopify.com`**. The live
   store `repro-graphics-4.myshopify.com` / reprographics.co.nz may be **READ** (open pages in
   admin or the storefront, read settings, data and theme files) but **never written**: no
   saving, editing, creating, deleting, installing, publishing, syncing or clicking any button
   that changes something. (Updated by Farhan, 28 Nov 2026.)
2. The Trends app ("Repro Vendor Management") may be **viewed read-only** (its admin screens,
   to learn from its UI), but never changed: no clicking Sync/Fetch/Import/Save/Delete or any
   action, no touching its code, its server (integrations.reprographics.co.nz), its database
   or its `trends.*` metafields. (Updated by Farhan, 28 Nov 2026.)
3. Every product the app creates starts as **DRAFT** and is tagged `Premium Apparel`.
4. Never call `POST /v1/orders` or any write endpoint on Premium's API — orders there are real
   and immediate. Premium removed the token's write access on 4 Dec 2026 (now read-only), and
   every Premium call still goes through `premiumGet` (GET only) — never add another.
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
- GitHub: private repo `Farhannn1212/repro-premium-app`, branch `main` (remote `origin`,
  Farhan's own record). Since 30 Nov 2026 also Repro's copy
  `ReproGraphicss/Repro-premium-app` (remote `repro`): the Hostinger plan is linked to Repro's
  GitHub account (shared with Trends, never relink it), so Hostinger deploys from `repro`.
  Every change: commit once, then `git push origin main` and `git push repro main`
  (the second one deploys). All commits are authored by Farhan Shaikh.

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
  - Scopes: `write_products, write_inventory, read_locations, write_files,
    read_publications, write_publications` (+ template's metaobject scopes). API version 2026-10 in `shopify.server.js` and `.graphqlrc.js`.
    After changing scopes in `shopify.app.toml`, RESTART `shopify app dev` (it reads the
    toml only at start); on the dev store the new scope was granted silently.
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
   **Hosting decided (Build Guide + Trends review docs, confirmed 28 Nov 2026):** the SAME
   Hostinger account/plan that runs Trends as a Node 22 web app at
   integrations.reprographics.co.nz (so the plan supports Node.js web apps; Hostinger
   cron calls protected URLs). Premium gets its OWN sub-domain `premium.reprographics.co.nz`
   and its OWN MySQL database `repro_premium` — never reuse Trends' sub-domain or database.
   Hostinger limits: 120 s per request, no background workers (cron only), Node processes
   share the plan's process limit with Trends. Plan H1–H7:
   H1 Prisma → MySQL — **DONE as P1 (30 Nov 2026, commit 53df5b5)**: a separate
   `prisma/production/schema.prisma` (MySQL) like Trends, local stays SQLite; H2 Hostinger Node.js app from GitHub `main` (build
   `npm run build`, start `npm run setup && npm run start` = `prisma migrate deploy`, never
   `db push`); H3 env vars in hPanel: SHOPIFY_API_KEY, SHOPIFY_API_SECRET, SHOPIFY_APP_URL,
   SCOPES, DATABASE_URL, ENCRYPTION_KEY, CRON_SECRET, NODE_ENV (Premium token saved in
   Settings, not env); H4 test hosting with the dev app on the dev store; H5 one hourly
   Hostinger cron → `POST /cron/premium` (one route does stock + prices, unlike the Build
   Guide's older two-timer idea); H6 production app via `shopify app config link` → new app
   "Repro Premium Apparel", URL https://premium.reprographics.co.nz, `shopify app deploy`,
   custom distribution to repro-graphics-4 (separate app, because `shopify app dev`
   rewrites the dev app's URLs); H7 Farhan installs on live + Settings (rule 1).
   **Trends code review (30 Nov 2026, zip read-only in scratchpad, nothing run):** copy its
   hosting structure — `server.mjs` (Express, Hostinger stdin `open EEXIST` fix, 503 while
   starting), MySQL `schema.production.prisma`, `build:hostinger`/`start:hostinger`, `/health`,
   `shopify.app.production.toml` (`automatically_update_urls_on_dev = false`,
   `/auth/callback`), `hostinger.env.example`, README cron commands, cron = shops with an
   offline session + DB "already running" check. Do NOT copy: `db push --accept-data-loss`,
   encryption key falling back to SHOPIFY_API_SECRET, public CORS `*` storefront endpoints
   (cost/markup exposed), cron via GET, demo template config in the toml.
   Plan P1–P5 (then H2–H7):
   - **P1 DONE (30 Nov 2026):** `prisma/production/schema.prisma` (MySQL, same tables as
     `prisma/schema.prisma` + `@db` sizes: rawJson LongText, token/errors Text, IDs
     VarChar(255); extra `@@index([shop, startedAt])` on PremiumSyncLog) and its own
     `prisma/production/migrations/20261130000000_init` (made with `prisma migrate diff
     --from-empty`, lock = mysql). `app/lib/schema-match.test.js` fails if the two schemas
     drift (59 tests). Local SQLite unchanged. Never run `prisma generate` with the
     production schema locally.
   - **P2 DONE (30 Nov 2026):** `server.mjs` (Trends pattern: Express, stdin `open EEXIST`
     fix, compression, static caching, 503 "starting", morgan "tiny" = no headers in logs,
     no x-powered-by); `app/routes/health.jsx` (`/health` → `{ ok, service, database }`,
     also pings the DB, 503 if it fails, no error details); scripts `build:hostinger` =
     prisma generate + `migrate deploy` with the production schema + react-router build,
     `start:hostinger` = `node server.mjs`; express 4.22.3, compression 1.8.2, morgan 1.12.1,
     @react-router/express 7.18.2 pinned as direct deps (already installed via
     @react-router/serve). Local rehearsal (`node --env-file=.env server.mjs`, PORT 3123):
     /health 200 db ok, cron GET 405, POST without/wrong secret 401, gzip on, no
     x-powered-by, /app without Shopify login refused (410). Note for H2: npm 11 skips
     install scripts (prisma preinstall, esbuild postinstall) unless approved — check the
     Hostinger build log.
   - **P3 DONE (30 Nov 2026):** `hostinger.env.example` (names only; SCOPES = toml scopes;
     no PREMIUM_TOKEN on the server) and `README.md` rewritten like Trends' (what it does,
     env table, local dev, two schemas, Hostinger steps, cron command
     `curl -fsS --max-time 60 -X POST -H "Authorization: Bearer …" …/cron/premium`, hourly).
     `embedded` on AppProvider NOT added: our library v4 only takes `apiKey` (Trends is on
     v1). `shopify.app.production.toml` is made in H6 by `shopify app config link` (it needs
     the new app's client_id); its intended content is in the README.
   - **P4 DONE (30 Nov 2026):** `cronShops()` in premium-sync.server.js (like Trends'
     getConnectedShopSettings): the timer syncs stores with imported products AND an offline
     session; uninstalled stores are reported "Skipped: app not installed" (ok, not a
     failure). `syncRunningElsewhere()`: before a sync, PremiumSyncLog is checked — an
     unfinished sync < 30 min old (`STUCK_AFTER_MINUTES`) → "already running"; an older one
     is closed "Stopped: … did not finish", failed 1 (the in-memory Set stays for the same
     process). Tested with a fake store `p4-test.myshopify.com` on the dev DB (7/7 pass;
     its style left as FAILED, nothing deleted). Real dev-store sync not re-run: the saved
     dev session had expired — opening the app renews it.
   - **P5 DONE (30 Nov 2026), production rehearsal:** fresh clone from GitHub (no `.env`,
     no `.sqlite` in git) → `npm ci` (npm 11 skipped install scripts incl. Prisma engines;
     harmless: `prisma generate` downloads its engine) → MySQL client generated → build OK.
     `migrate deploy` without MySQL → `P1001: Can't reach database server` (expected).
     Started with no database: `/health` → 503 `database: error`, then Shopify's session
     storage start-up check exits the process (`MissingSessionTableError`, exit 1) — library
     behaviour, same as Trends; on Hostinger the build migrates before start. Local
     `server.mjs` + real CRON_SECRET → `/cron/premium` 200, dev store "232 SKUs checked"
     (1.5 s). Not testable locally (no MySQL/Docker): `migrate deploy` on a real MySQL — first
     run is H2. README has a Troubleshooting section for these.
   - **P1–P5 complete. Next: H2 on Hostinger (Farhan in hPanel, Claude guides).**
   - **H2 in progress (30 Nov 2026):** Hostinger Node.js web app on Cloud Enterprise plan,
     domain `premium.reprographics.co.nz`, Git = `ReproGraphicss/Repro-premium-app` `main`
     (Hostinger GitHub app on ReproGraphicss limited to that one repo), Node 22, build
     `npm run build:hostinger`, output `build`, entry file `server.mjs` (Hostinger runs the
     entry file directly, not `start:hostinger`). 8 env vars set (dev app keys for now).
     MySQL `u234654164_repro_premium` (user same), host `srv1763.hstgr.io`, created inside
     this website (Databases → Hostinger MySQL → Create; never "Assign from plan").
     Builds: 1st P1012 (no DATABASE_URL), 2nd P1001 (literal HOST), 3rd+ P1000 even after
     resetting the DB password → Hostinger's BUILD machine may not log in to MySQL. Fix:
     `build:hostinger` no longer migrates; `server.mjs` runs `prisma migrate deploy`
     (production schema, only for `mysql://` URLs) before loading the app; on failure → 503
     "Application failed to initialize" + Prisma error in the runtime log. Rehearsed
     locally (SQLite skips it; unreachable MySQL → 503, server stays up).
     DNS: `reprographics.co.nz` is at 1st Domains; Farhan added A `premium` → 88.223.89.76
     (same Hostinger server as Trends; root/www still Shopify). Runtime log then showed
     "Could not load --schema prisma/production/schema.prisma": Hostinger deploys only
     build/, node_modules, package.json, server.mjs — NOT prisma/. Fix:
     `scripts/copy-production-prisma.mjs` (last step of build:hostinger) copies it to
     `build/prisma-production`; server.mjs uses whichever schema path exists. Rehearsed in a
     folder with only those files: schema found, reaches the DB step. Hostinger's lsnode
     stops the app after 300 s idle and restarts it on the next request (normal).
     Then P1000 at runtime with host `srv1763.hstgr.io` (public host = external connection,
     DB allows none). **Fix: DATABASE_URL host = `localhost`.** Result (30 Nov 2026, 17:00 NZ):
     migration `20261130000000_init` applied, next restart "No pending migrations";
     `/health` → ok, database ok; cron GET 405, POST no/wrong secret 401; /app without
     login refused; no x-powered-by. **H2 DONE.** Open: HTTPS (SSL certificate) not issued
     yet — needed before H4 (Shopify requires https). Prisma's "update available" box is
     hidden with PRISMA_HIDE_UPDATE_MESSAGE in server.mjs.
   - **H4 DONE (1 Dec 2026):** `shopify.app.toml` application_url =
     https://premium.reprographics.co.nz, redirect `/auth/callback`; `shopify.cmd app deploy`
     released dev app version repro-premium-app-2. The dev store kept loading the old
     trycloudflare tunnel until **Dev Console → "Clean dev preview"** (do this whenever
     `shopify app dev` has run; while it runs the dev store uses the local app). Hosted app,
     own empty MySQL DB: token saved (encrypted with the server's ENCRYPTION_KEY), markup 40,
     template tees-polos; sheet `C:\Users\DELL\Downloads\premium-test-styles.csv` (101CVC, 102,
     1301, 2004CVC, 101cvc, FAKE999) → 5 styles; Fetch 4 + FAKE999 failed; Import **0 created ·
     4 updated · 0 failed** (no duplicates); Sync now 232 SKUs (first run). UI note for U5: the
     token field keeps its dots after Save token — clear it after a successful save.
   - **H5 (1 Dec 2026):** Hostinger cron (plan-wide list, shared with Trends — touch only ours)
     `0 * * * *`: `/usr/bin/curl -fsS --retry 6 --retry-delay 10 --max-time 60 -X POST -H
     "Authorization: Bearer …" https://premium.reprographics.co.nz/cron/premium`. The retry is
     needed: lsnode sleeps the app after 300 s idle and the first request gets 503 "Application
     is starting". First 401 = hPanel CRON_SECRET ≠ password manager → new CRON_SECRET set in
     both + redeploy + new cron job. Manual test from Windows: PowerShell 5.1 splits
     `curl.exe -H "Authorization: Bearer …"` ("Could not resolve host: Bearer") — use
     `Invoke-RestMethod -Method Post -Headers @{ Authorization = "Bearer …" }` instead.
     Manual test → ok, 232 SKUs checked. **H5 DONE:** first scheduled run 1 Dec 2026 08:00 UTC
     (21:00 NZ): View Output = two `curl: (22) … 503` (app waking) then `{"ok":true …
     "232 SKUs checked …"}` — the retry works; those 503 lines are normal every hour.
     Passed on to Farhan (rule 2, we never touch Trends): Trends' cron secret is word-based,
     not random — its owner should replace it. Never screenshot the shared cron list.
   - **Next: U5 (Trends look, dev store), then H6 (production app) + H7 (Farhan installs on
     live).**
   - (was: P3 production toml, env example,
     README, `embedded`; P4 cron shops by offline session + DB run lock; P5 local rehearsal.
2. **DONE + tested on dev (28 Nov 2026): auto-reprice on markup change.** In
   `app.settings.jsx`, Save settings compares the old and new markup; if it changed it runs
   `runPremiumSync(admin, shop, { repriceAll: true })` straight away (banner: "Prices
   updated for N SKUs at X% markup"); unchanged markup → nothing repriced; sync busy or
   failed → settings still saved, banner says to click Full check. `runPremiumSync` now
   returns `summary.repriced` / `summary.stockSent` and logs "(markup changed: prices
   re-sent for N SKUs)". Tested: 45% → 232 SKUs repriced, 101CVC $7.30 → $10.59; same
   value again → "left as they are"; back to 40% → $10.22.
3. Apparel product template on a duplicate theme (never the live theme).
   Decided 27 Nov 2026: Premium products must look EXACTLY like the live store's existing
   "tess" product template. Plan: Farhan downloads the live theme file and uploads it to
   the DEV store as an unpublished theme (the dev store itself only has Horizon). Then:
   read `product.tess.json` + its sections/snippets, list which metafields/tags it needs,
   make the app fill those for Premium products (storefront-safe data only, never cost),
   and set the template in Settings. Claude works on the dev store only; the build guide's
   "duplicate in the real store" step is NOT followed (safety rule 1).
   Findings (27 Nov 2026):
   - "tess" = live template `templates/product.tees-polos.json` (section
     `tees-polos-product`). The theme zip uploaded to the dev store ("theme-export-…-dawn-
     wts-27n", id 169937567809, unpublished) is MISSING that template (also product.leavers,
     business-cards, double-business-cards, blunt-umbrella); all 11 sections it uses ARE there.
   - One-time exception to rule 1, approved by Farhan in chat on 27 Nov 2026: a READ-ONLY
     look at the live theme "Dawn - WTS" (gid …/OnlineStoreTheme/153524306118) through the
     Shopify connector to read that one template. Nothing on live was changed. The rule
     still applies: no other live access without asking again.
   - The template's main section reads product metafields `custom.size_guide` (image),
     `custom.specifications` (metaobject: size, paper_stock shown as "Fabric",
     minimum_order, credentials), `custom.short_description`, `custom.paper_quality`,
     `custom.shipping_and_returns`, `custom.companion_styles` (products),
     `custom.branding_options` (metaobject) + logo placements, and variant metafield
     `custom.variant_images`. It also has 3 app blocks (Afterpay, DealEasy, Google Reviews)
     that aren't installed on the dev store.
   - Live definitions (read-only, Farhan OK'd 27 Nov 2026), the ones this template uses:
     | Metafield | Type | Filled by |
     |---|---|---|
     | product `custom.specifications` | `mixed_reference` → metaobject type `specifications` (fields: `size`, `paper_stock` (shown as "Fabric"), `minimum_order`, `turnaround` text; `credentials`, `logo` list.file_reference) | app (Premium fabric, size range) |
     | product `custom.short_description` | `rich_text_field` | app: Premium features list, first import only |
     | product `custom.size_guide` | `file_reference` (Image) | staff (Premium's chart is HTML) |
     | variant `custom.variant_images` | `list.file_reference` | app (colour photos) |
     | product `custom.companion_styles` | `list.product_reference` | staff |
     | product `custom.shipping_and_returns` | `rich_text_field` | staff |
     | product `custom.branding_options` | `mixed_reference` → metaobject `branding_options` | staff (template falls back to "Print / Embroidery") |
     | product `custom.logo_placement` / `embroidery_logo_placement` | `list.variant_reference` | staff (fallback: product handle `logo-placement`) |
     Option names must be "Colour"/"Color" and "Size" (ours are). Live also has a
     `trends.product_configuration` (json) definition written by the Trends app — never touch.
     On live these definitions already exist: the app must only fill VALUES there, never
     create/change definitions; creating them is a dev-store-only setup step.
   - Decided 27 Nov 2026: the app fills Specifications (Fabric + size range), Variant photos
     and Short description (features). Shipping & Returns, size guide, companion styles,
     branding and logo placement stay with staff.
   - Build plan: T1 add `product.tees-polos.json` to the dev theme copy (dev only);
     T2 create the matching definitions on the dev store; T3 app fills the 3 fields with
     `metafieldsSet` / `metaobjectUpsert` (never productSet metafields lists); T4 Settings
     template = `tees-polos`, import, preview on the dev theme copy.
   - **T1–T4 DONE on the dev store (27 Nov 2026, run by Claude; Farhan to review + commit):**
     - New `app/lib/premium-theme-fields.js` (pure, 7 tests): `specHandle`, `sizeRange`,
       `specificationFields` (size + paper_stock), `featuresRichText`, `variantImagesBySku`
       (matches Premium colour photos to Shopify media by file name).
     - New `app/lib/premium-theme-fields.server.js`: `setupDevThemeFields` (DEV STORE ONLY,
       refuses other shops; creates the live-identical definitions, skips existing ones),
       `themeFieldsStatus` (read-only), `fillThemeFields` (Specifications only if empty or our
       own `premium-<style>` entry, created ACTIVE; Short description + Variant photos only
       if empty). No DB import, so scripts can use it.
     - `premium-import.server.js`: checks `themeFieldsStatus` once per run, fills fields after
       each productSet (a failure is noted in the Problem column, import still counts), and
       sets the Settings template on products that have NO template yet (staff choice kept).
     - `app.settings.jsx`: section "5. Theme fields" (status) + dev-only button
       "Set up theme fields (dev store)"; template help text now says `tees-polos`.
     - Ran on dev: T2 created 2 metaobject types + 11 definitions (a 2nd run: all "already
       there"). T1 pushed `product.tees-polos.json` to dev theme copy 169937567809 — accepted;
       Shopify dropped the 4 app blocks (Afterpay, DealEasy, 2× Google Reviews: apps not on
       dev), everything else identical to live. T4: Settings template = `tees-polos`; import →
       3 updated, 0 failed; all 3 products: template tees-polos, Specifications ACTIVE with
       Fabric + size range, Short description = features, 207/207 variants have colour
       photos; a 2nd import changed nothing (still 3 spec entries, no duplicates).
     - How it was run without the browser: a scratch runner (not in the repo) using the
       app's saved offline session for the dev store only; `/cron/premium` renews the token.
   - **AS Colour benchmark — done + tested on dev (28 Nov 2026).** Compared the dev preview
     with live reprographics.co.nz/products/ascolour-mens-staple-t-shirts (visitor view).
     Decisions (Farhan): stock works like Trends promo products; photos and content like
     the live AS Colour products, filled from Premium's API data.
     - Stock: Trends = tracked, oversell DENIED, primary location (Trends review doc) —
       same as the app already does, no change. (Dev showed "sold out" only because the dev
       store's only location is in the US; live uses 10 Auburn Street.)
     - Photos like live: product gallery = Premium `hero` photos only (fallback: first
       colour photo); each colour's photos are uploaded as Shopify FILES (`fileCreate`,
       scope `write_files`), reused by file name (`files` query), and linked via
       `custom.variant_images` on the FIRST size of each colour only. No `variant.file`.
     - Content (premium-theme-fields.js): title without the style code
       (`productTitle`); top line `custom.paper_quality` = weight + fabric (weight/fit parsed
       from `html_description`; Premium HTML can leave `<p>` unclosed); short description =
       features as ONE paragraph; Specifications size = "sizes · fit", fabric = "weight,
       fabric · features". Size labels stay Premium's own codes (LS, LM…).
     - Dev clean-up of the 3 test products (Farhan OK'd): colour photos detached from the
       galleries with `fileUpdate referencesToRemove` (kept in Files, nothing deleted), old
       variant photos + bullet short description cleared, titles without code. Re-import:
       3 updated, 0 failed; galleries = 2 hero photos each; variant photos on 6/13/18
       first-size variants; 150 files, no duplicates. Preview (101CVC): gallery shows the 2
       hero photos; clicking "Charcoal Heather" → "Selected Colour: Charcoal Heather" and
       its 4 photos, same as live.
     - Not on dev (apps not installed): DealEasy bulk discounts, Google Reviews. Pickup text
       and "sold out" are dev-store settings. Size guide image = staff.
   - **Sales channels — done + tested on dev (28 Nov 2026).** Decided (Farhan): like Trends,
     automatic, no admin work: new products go to Online Store, Point of Sale and Shop.
     Shipping: Shopify's **General profile** (default) — the app does NOT touch shipping
     (no shipping scopes; "Trends Products" profile is left to Trends).
     - `app/lib/premium-channels.js` (pure, 5 tests): `pickTrendsChannels` matches the
       store's publications by channel app handle, falling back to the channel name (the
       dev store's Shop handle is `shop-72`). Other channels are never picked; a missing
       one is reported, not an error.
     - `premium-import.server.js`: `salesChannelsStatus` (read-only, once per run);
       `publishablePublish` only for products CREATED in that run — existing products are
       never re-published, so staff channel changes are kept. Products stay DRAFT.
       Problems go in the Problem column; the import still counts.
     - Settings shows a read-only "Sales channels (automatic, like Trends)" line.
     - Tested: new style 2004CVC (American Apparel CVC Unisex Henley) fetched + imported →
       created DRAFT on Online Store, Point of Sale and Shop; template tees-polos; gallery
       2 hero photos; Specifications, top line, colour photos (5 colours, first size) all
       filled on the first import.
4. Test checklist (https://claude.ai/artifact/279DNg5PBQb8RGtzpsvuP4), then go live in
   batches. **No outside developer (Farhan, 28 Nov 2026): this is Farhan's product.**
   - **In-house code + security review DONE (28 Nov 2026):** every app file read; fixed:
     1. No token → Fetch/Sync/Import refuse (`requirePremiumToken` in premium.server.js);
        otherwise RRP incl. GST would be used as cost. Note: Prisma auto-loads `.env`, so a
        `PREMIUM_TOKEN` there counts as a token.
     2. Template demo removed: home page (`app._index.jsx`, now a read-only overview),
        `app.additional.jsx`, `webhooks.products.update.jsx`, demo metafield/metaobject +
        `[events]` in `shopify.app.toml` (they would have been created on live).
     3. Sync checks which products still exist (`nodes(ids:)`); deleted ones are skipped and
        their style set to REMOVED ("not re-created; upload again to bring it back"). Upload
        turns REMOVED back into PENDING.
     4. Import refuses to update a product whose Shopify variants include SKUs the app
        doesn't manage (productSet would delete them).
     5. Import handles at most 20 styles per click (`MAX_STYLES_PER_RUN`): FETCHED first,
        then IMPORTED by oldest `importedAt`; banner "N left – click Import again".
     6. Sheet upload: codes must match `^[A-Z0-9][A-Z0-9-]{0,19}$`, max 1,000 rows; others
        are reported as skipped (sheet-import.server.js now returns `{ codes, skipped }`).
     Tests: 53 (new `sheet-import.server.test.js`). End-to-end on dev passed: cron
     405/401/200; no-token refusal; re-import 4 updated, 0 duplicates; hand-edited SKU →
     refused, restored → updated; simulated deleted product (102) → sync OK for others,
     102 REMOVED → re-upload → same product 10468255957057; Full check 232 SKUs; Shopify
     and app variant counts match (30/65/112/25, all linked).
     Open: `npm audit` shows 5 high / 2 moderate in build tools only (Prisma CLI config,
     route builder) — fix later with a Prisma 6 → 7 upgrade as its own step.
   - **Admin UI like the Trends app (28 Nov 2026), plan U1–U4.** Live Trends app viewed
     read-only for ideas. Shared helpers `app/lib/admin-format.js` (NZ dates, time ago, run
     state, status badges "Uploaded / Ready to import / In Shopify / Failed / Deleted in
     Shopify", style photo) + tests (57 tests total).
     - U1 DONE: Home = read-only Overview (`app._index.jsx`): token + markup badges, 4 number
       cards, status bars, sync health + last runs, recently updated styles with photos.
     - U2 DONE + tested on dev: Premium styles page (`app.upload.jsx`): number cards,
       "Product management" card (upload + Fetch / Import / Sync now / Full check), filters
       in the URL (`q`, `status` incl. ATTENTION, `sort`, `page`, 25 per page), table with
       photo, variants, status badge, price range ex GST, stock, updated, Open in Shopify;
       tick boxes + "Fetch selected" / "Import selected" (max 100, codes checked on the
       server). Tested: `?q=1301` → 1 row; tick 1301 + Fetch selected → "1 fetched";
       `?status=ATTENTION` → FAKE999 only. Paging not seen yet (only 5 styles).
     - U3 DONE + tested on dev: Activity page (`app.activity.jsx`, menu "Activity", Overview
       "View activity"), read-only: warning if no successful sync for 2 h (always shows until
       the hourly cron is hosted), 24-hour number cards, one card per job (schedule, last run,
       last completed, runs in 24 h), run history (search messages, job, result, 25 per page,
       duration). Tested: `?state=ATTENTION` 11, `?job=sync&q=full` 2, page 2 of 2 → Previous.
       Fix found: a run counts as failed only when `failed > 0` (`runState`); matching the
       word "fail" wrongly flagged "0 failed". Fetch/Import error paths now save failed ≥ 1.
       A run with no finish time after 30 min shows "stopped (never finished)".
     - U4 DONE + tested on dev: Settings (`app.settings.jsx`) — the action (POST handler) is
       unchanged; new screen: "Setup status" grid (Connection, Pricing, Inventory, Product
       page, Theme fields, Sales channels, each OK/Check), then cards with a status badge:
       Connection (password field, Save/Test/Remove), Pricing (markup + live preview),
       Inventory, Product page (template), one Save settings button, Theme fields (dev-only
       setup button), Sales channels (read-only badges). Polaris fields throughout.
       Tested: preview $7.31 → $10.23, Save with no change → "left as they are" (DB still 40%,
       primary location, tees-polos), Test connection → 30 prices for 101CVC.
       Polaris lessons (apply everywhere): `s-section` has NO `primary-action` slot (only
       `s-page`) — put heading + badge in an inline `s-stack`; React 18 doesn't fire
       `onChange` on web components — use `addEventListener` (`useFieldValue`); an `s-option`
       with `value=""` sends its TEXT instead — use a real value (`primary` = primary location).
       Prettier (template's formatter) re-wrapped app.settings.jsx and app._index.jsx.
     - Admin UI U1–U4 complete.

Go-live checks (don't forget):
- Set the real markup % in Settings (rule decided: cost + markup %), then Full check.
- Server needs the same `ENCRYPTION_KEY` and a `CRON_SECRET` (copies in password manager).
- **Premium answered 3 Dec 2026: the token is NOT read-only** — it can place orders, read live
  stock and the catalogue. Our code only ever sends GET (`premiumGet` hard-codes GET and throws
  on anything else; all Premium calls go through it). **Decided by Farhan 3 Dec 2026: accept
  the risk** — no read-only key; protection = GET-only guard (locked by
  `app/lib/premium-readonly.test.js`) + token encrypted in Settings, never shown. Treat the
  token like a payment card: master copy only in the password manager.
  **Update 4 Dec 2026: Premium removed the token's write access — it is now read-only.** The
  GET-only guard and its test stay as a second lock. `PREMIUM_TOKEN` removed from local `.env`
  (the app uses the token saved in Settings).
- No new locations, POS Pro or paid add-ons on the live store; pick an existing location.
- Template: live already has `product.tees-polos.json` and all the field definitions, so
  nothing is uploaded or created on live — just set Settings → template `tees-polos`.
  The dev-only "Set up theme fields" button never appears or runs on live.
- Staff fill per product (as today): Size guide image, Shipping & Returns, Companion
  styles, Branding options, Logo placement.
- Dev store test records (the 3 test products and the "Premium Apparel (supplier)"
  location) may be deleted — Farhan OK'd this on 27 Nov 2026. Keep the `premium.style`
  (type `id`) definition: the app needs it. Never delete anything on the live store.

## Reference docs (in Claude chat / claude.ai)

- Trends App Review & Build Plan: https://claude.ai/artifact/8QtnefrV2mpzkHqyuTWMAb
- Step-by-Step Build Guide: https://claude.ai/artifact/XBBMEWXqKqoaLDA5GUCc85
- Build Tracker sheet: https://claude.ai/artifact/9PdAPuhRnDY9QM15cNQ76H
- Go-Live Test Checklist (28 Nov 2026; tick it before go-live): https://claude.ai/artifact/279DNg5PBQb8RGtzpsvuP4
