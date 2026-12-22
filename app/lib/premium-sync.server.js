// Hourly sync: brings stock, cost and price of IMPORTED Premium products up to date.
//
//   1. token (Settings → .env) and bookmarks (PremiumWatermark: "stock", "prices")
//   2. ask Premium what changed since the bookmarks (read-only GETs)
//   3. plan the changes with premium-sync.js (only our imported SKUs)
//   4. update Shopify: stock (inventorySetQuantities), price + cost (productVariantsBulkUpdate)
//   5. update our database
//   6. save the new bookmarks ONLY if everything succeeded (otherwise the next run repeats
//      the same changes, which is safe: setting stock to 12 twice still gives 12)
//   7. write a PremiumSyncLog row
import prisma from "../db.server";
import { saveLogDetails } from "./premium-activity.server.js";
import { syncDetails, encodeDetails, parseDetails } from "./premium-activity.js";
import { requirePremiumToken, premiumGet } from "./premium.server";
import {
  gql,
  throwUserErrors,
  setStock,
  resolveStockLocation,
} from "./premium-import.server";
import { planSync } from "./premium-sync.js";
import { calculatePrice, percentFor } from "./premium-pricing.js";
import { STUCK_AFTER_MINUTES } from "./admin-format.js";

const FEEDS = ["stock", "prices"];
const running = new Set(); // shops currently syncing (stops the button and the timer overlapping)

// Updates price and cost for the variants of one product in one call.
async function updatePrices(admin, productId, items) {
  const data = await gql(
    admin,
    `#graphql
    mutation PremiumUpdatePrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants, allowPartialUpdates: false) {
        userErrors { field message }
      }
    }`,
    {
      productId,
      variants: items.map((p) => ({
        id: p.variantId,
        price: p.price,
        inventoryItem: { cost: p.cost },
      })),
    },
  );
  throwUserErrors(
    "Could not update prices",
    data.productVariantsBulkUpdate.userErrors,
  );
}

// Read-only: which of these Shopify product IDs no longer exist (deleted by staff)?
async function deletedInShopify(admin, productIds) {
  const gone = new Set();
  for (let i = 0; i < productIds.length; i += 250) {
    const ids = productIds.slice(i, i + 250);
    const data = await gql(
      admin,
      `#graphql
      query PremiumProductsExist($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Product { id } }
      }`,
      { ids },
    );
    const found = new Set(
      (data.nodes ?? []).filter((n) => n?.id).map((n) => n.id),
    );
    for (const id of ids) if (!found.has(id)) gone.add(id);
  }
  return gone;
}

async function markDeletedInShopify(shop, styles) {
  const note = `Deleted in Shopify on ${new Date().toISOString().slice(0, 10)}: not re-created. Upload the style again to bring it back.`;
  await prisma.$transaction([
    prisma.premiumStyle.updateMany({
      where: { shop, style: { in: styles } },
      data: { status: "REMOVED", shopifyProductId: null, lastError: note },
    }),
    prisma.premiumVariant.updateMany({
      where: { shop, style: { in: styles } },
      data: { shopifyVariantId: null, inventoryItemId: null },
    }),
  ]);
}

async function readBookmarks(shop) {
  const rows = await prisma.premiumWatermark.findMany({
    where: { shop, feed: { in: FEEDS } },
  });
  return Object.fromEntries(
    FEEDS.map((feed) => [
      feed,
      rows.find((r) => r.feed === feed)?.asOf || null,
    ]),
  );
}

async function saveBookmarks(shop, asOfByFeed, error = null) {
  for (const feed of FEEDS) {
    const data = error
      ? { lastError: String(error).slice(0, 1000) }
      : { asOf: asOfByFeed[feed], lastSuccessAt: new Date(), lastError: null };
    await prisma.premiumWatermark.upsert({
      where: { shop_feed: { shop, feed } },
      create: { shop, feed, ...data },
      update: data,
    });
  }
}

// Which stores the hourly timer syncs (like the Trends app's getConnectedShopSettings):
// stores with imported products AND the app still installed (a saved offline session).
// Uninstalling deletes the session (webhooks.app.uninstalled.jsx), so those stores are
// listed as skipped instead of failing every hour.
// Returns { shops: [...], skipped: [...] }.
export async function cronShops() {
  const withProducts = (
    await prisma.premiumStyle.findMany({
      where: { status: "IMPORTED", shopifyProductId: { not: null } },
      distinct: ["shop"],
      select: { shop: true },
    })
  ).map((r) => r.shop);
  if (!withProducts.length) return { shops: [], skipped: [] };
  const installed = new Set(
    (
      await prisma.session.findMany({
        where: { isOnline: false, shop: { in: withProducts } },
        distinct: ["shop"],
        select: { shop: true },
      })
    ).map((r) => r.shop),
  );
  return {
    shops: withProducts.filter((shop) => installed.has(shop)),
    skipped: withProducts.filter((shop) => !installed.has(shop)),
  };
}

// Database "already running" check (like the Trends app's cronSyncLog check). The `running`
// Set above only knows about THIS server process and is forgotten on a restart; the
// PremiumSyncLog table survives both.
//   • a sync started less than STUCK_AFTER_MINUTES ago and not finished → still running
//   • an older one that never finished (server died mid-run) → closed as "Stopped", failed = 1,
//     so the Activity page shows it in red instead of "running" forever. Safe: the bookmarks
//     were not saved, so the next sync repeats its changes.
async function syncRunningElsewhere(shop) {
  const cutoff = new Date(Date.now() - STUCK_AFTER_MINUTES * 60 * 1000);
  await prisma.premiumSyncLog.updateMany({
    where: { shop, job: "sync", finishedAt: null, startedAt: { lt: cutoff } },
    data: {
      finishedAt: new Date(),
      failed: 1,
      message:
        "Stopped: this sync did not finish (the server probably restarted). The next sync repeats its changes.",
    },
  });
  const active = await prisma.premiumSyncLog.findFirst({
    where: { shop, job: "sync", finishedAt: null, startedAt: { gte: cutoff } },
    select: { id: true },
  });
  return Boolean(active);
}

/**
 * Runs one sync for a shop.
 * @param {object} admin  Shopify Admin API client (from authenticate.admin or unauthenticated.admin)
 * @param {string} shop   e.g. "repro-premium-apparel-dev.myshopify.com"
 * @param {object} [options]
 * @param {boolean} [options.full]       ignore the bookmarks and check everything (since=1)
 * @param {boolean} [options.repriceAll] also resend every imported price (markup changed)
 * @returns {Promise<{ ok: boolean, message: string, summary?: object }>}
 */
export async function runPremiumSync(
  admin,
  shop,
  { full = false, repriceAll = false } = {},
) {
  const busy = {
    ok: false,
    message: "A sync is already running for this store. Try again in a minute.",
  };
  if (running.has(shop)) return busy; // same server process
  running.add(shop);

  let log;
  try {
    // Another server process, or a run from before a restart? (checked in the database)
    if (await syncRunningElsewhere(shop)) {
      running.delete(shop);
      return busy;
    }
    log = await prisma.premiumSyncLog.create({ data: { shop, job: "sync" } });
  } catch (error) {
    running.delete(shop);
    throw error;
  }
  try {
    // Only imported styles have Shopify products to update
    const imported = await prisma.premiumStyle.findMany({
      where: { shop, status: "IMPORTED", shopifyProductId: { not: null } },
      select: { style: true, shopifyProductId: true, markupPercent: true },
    });
    // Per-style markup (like Trends' individual markup); missing = Settings markup
    const percentByStyle = new Map(
      imported.filter((s) => s.markupPercent != null).map((s) => [s.style, s.markupPercent]),
    );
    // Products deleted in Shopify would make every later sync fail, so skip them and mark
    // their style REMOVED (not re-created by Import; re-upload the style to bring it back).
    const gone = await deletedInShopify(
      admin,
      imported.map((s) => s.shopifyProductId),
    );
    const removedStyles = imported
      .filter((s) => gone.has(s.shopifyProductId))
      .map((s) => s.style);
    if (removedStyles.length) await markDeletedInShopify(shop, removedStyles);
    const styles = imported.filter((s) => !gone.has(s.shopifyProductId));
    if (!styles.length) {
      const message =
        "Nothing to sync: no imported products in Shopify." +
        (removedStyles.length
          ? ` Deleted in Shopify, now skipped: ${removedStyles.join(", ")}.`
          : "");
      await prisma.premiumSyncLog.update({
        where: { id: log.id },
        data: { finishedAt: new Date(), message },
      });
      return { ok: true, message };
    }

    const productByStyle = new Map(
      styles.map((s) => [s.style, s.shopifyProductId]),
    );
    const variants = (
      await prisma.premiumVariant.findMany({
        where: { shop, style: { in: [...productByStyle.keys()] } },
      })
    ).map((v) => ({ ...v, shopifyProductId: productByStyle.get(v.style) }));

    // 1–2. Ask Premium what changed (read-only)
    const settings = await prisma.premiumSettings.findUnique({
      where: { shop },
    });
    const { token } = await requirePremiumToken(shop); // never sync RRP prices as cost
    const bookmarks = await readBookmarks(shop);
    const sinceFor = (feed) =>
      encodeURIComponent(full || !bookmarks[feed] ? "1" : bookmarks[feed]);
    const [stockFeed, priceFeed] = await Promise.all([
      premiumGet(`/v1/stock?since=${sinceFor("stock")}`, { token }),
      premiumGet(`/v1/prices?since=${sinceFor("prices")}`, { token }),
    ]);
    if (!stockFeed?.as_of || !priceFeed?.as_of)
      throw new Error("Premium's reply had no as_of bookmark");

    // 3. Plan
    const plan = planSync({
      variants,
      stockItems: stockFeed.items ?? [],
      priceItems: priceFeed.items ?? [],
      removed: [...(stockFeed.removed ?? []), ...(priceFeed.removed ?? [])],
      pricing: {
        rule: settings?.pricingRule,
        percent: settings?.pricingPercent,
      },
      percentByStyle,
      repriceAll,
      resendAll: full, // Full check: overwrite Shopify with Premium's numbers for every SKU
    });

    // 4. Shopify
    if (plan.stock.length) {
      const { id: locationId } = await resolveStockLocation(
        admin,
        settings?.locationId || null,
      );
      await setStock(admin, locationId, plan.stock);
    }
    const pricesByProduct = new Map();
    for (const p of plan.prices) {
      if (!p.productId) continue;
      if (!pricesByProduct.has(p.productId))
        pricesByProduct.set(p.productId, []);
      pricesByProduct.get(p.productId).push(p);
    }
    for (const [productId, items] of pricesByProduct)
      await updatePrices(admin, productId, items);

    // 5. Our database (only after Shopify accepted everything)
    if (plan.db.length) {
      await prisma.$transaction(
        plan.db.map(({ sku, data }) =>
          prisma.premiumVariant.update({
            where: { shop_sku: { shop, sku } },
            data,
          }),
        ),
      );
    }

    // 6. Bookmarks — only now, after full success
    await saveBookmarks(shop, {
      stock: stockFeed.as_of,
      prices: priceFeed.as_of,
    });

    // 7. Log
    const s = plan.summary;
    const message =
      `${s.checked} SKUs checked · ${s.stockChanged} stock changes · ${s.pricesChanged} price changes · ` +
      `${s.discontinued} discontinued` +
      (s.skipped ? ` · ${s.skipped} skipped (bad price from Premium)` : "") +
      (removedStyles.length
        ? ` · deleted in Shopify, now skipped: ${removedStyles.join(", ")}`
        : "") +
      (full
        ? ` (full check: stock re-sent for ${plan.stock.length} SKUs, prices for ${plan.prices.length})`
        : repriceAll
          ? ` (markup changed: prices re-sent for ${plan.prices.length} SKUs)`
          : !bookmarks.stock
            ? " (first run: checked everything)"
            : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        checked: s.checked,
        updated: plan.stock.length + plan.prices.length,
        failed: s.skipped,
        message,
      },
    });
    // F6: what changed per SKU (old → new), for Activity's "View items" (never fails the run)
    const oldBySku = new Map(variants.map((v) => [v.sku, v]));
    const priceOf = (cost, style) => {
      try {
        return calculatePrice(
          cost,
          settings?.pricingRule ?? undefined,
          percentFor(percentByStyle.get(style), settings?.pricingPercent ?? undefined),
        );
      } catch {
        return null;
      }
    };
    await saveLogDetails(log.id, [
      ...removedStyles.map((code) => ({
        code,
        action: "deleted_in_shopify",
        status: "ok",
        message:
          "Product deleted in Shopify: no longer synced (upload the code again to bring it back)",
      })),
      ...syncDetails(plan.db, oldBySku, priceOf),
    ]);
    // repriced / stockSent = how many prices and stock levels were actually sent to Shopify
    return {
      ok: true,
      message,
      summary: {
        ...s,
        repriced: plan.prices.length,
        stockSent: plan.stock.length,
      },
    };
  } catch (error) {
    // Bookmarks stay where they were, so the next run retries the same changes.
    await saveBookmarks(shop, null, error.message).catch(() => {});
    await prisma.premiumSyncLog
      .update({
        where: { id: log.id },
        data: {
          finishedAt: new Date(),
          failed: 1,
          message: `Sync failed: ${error.message}`,
        },
      })
      .catch(() => {});
    return { ok: false, message: `Sync failed: ${error.message}` };
  } finally {
    running.delete(shop);
  }
}

// Per-style markup (18 Dec 2026, like Trends saving an individual markup): re-sends the prices
// of ONE imported style straight away with its own markup (or the Settings markup when cleared).
// Only prices; stock is left to the normal sync. Returns { sent, skipped }.
export async function repriceStyle(admin, shop, style) {
  const row = await prisma.premiumStyle.findUnique({
    where: { shop_style: { shop, style } },
    select: { status: true, shopifyProductId: true, markupPercent: true },
  });
  if (!row?.shopifyProductId || row.status !== "IMPORTED") return { sent: 0, skipped: 0 };
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  const percent = percentFor(row.markupPercent, settings?.pricingPercent ?? undefined);
  const variants = await prisma.premiumVariant.findMany({
    where: { shop, style, removed: false, shopifyVariantId: { not: null } },
    select: { shopifyVariantId: true, cost: true },
  });
  const items = [];
  let skipped = 0;
  for (const v of variants) {
    try {
      items.push({
        variantId: v.shopifyVariantId,
        cost: v.cost,
        price: calculatePrice(v.cost, settings?.pricingRule ?? undefined, percent),
      });
    } catch {
      skipped++; // bad cost: never send a $0 price
    }
  }
  for (let i = 0; i < items.length; i += 250)
    await updatePrices(admin, row.shopifyProductId, items.slice(i, i + 250));
  return { sent: items.length, skipped };
}

// ---------- Full check and markup reprice in batches (21 Dec 2026) ----------
// With 400 products a Full check took 4 min 17 s in ONE request; the page gave up after about
// 90 s ("401 Unauthorized") and Hostinger allows 120 s per request. Now it works like Import all:
// the browser asks for SYNC_BATCH products per request and shows a progress bar.
//   startSyncBatches  → skips products deleted in Shopify, opens an Activity run (job "sync",
//                       not finished, so the 15-min timer and "Sync now" wait for it)
//   runSyncBatch      → stock + prices of a few products, adds them to that run
//   finishSyncBatches → closes the run with the totals
// Premium's full stock and price feeds are read once per run and kept 10 minutes in memory.
export const SYNC_BATCH = 20;
const FEED_CACHE_MS = 10 * 60 * 1000;
const feedCache = new Map(); // shop → { at, stock, prices }

async function fullFeeds(shop, token, fresh = false) {
  const hit = feedCache.get(shop);
  if (!fresh && hit && Date.now() - hit.at < FEED_CACHE_MS) return hit;
  const [stock, prices] = await Promise.all([
    premiumGet(`/v1/stock?since=1`, { token }),
    premiumGet(`/v1/prices?since=1`, { token }),
  ]);
  if (!stock?.as_of || !prices?.as_of)
    throw new Error("Premium's reply had no as_of bookmark");
  const feeds = { at: Date.now(), stock, prices };
  feedCache.set(shop, feeds);
  return feeds;
}

const batchLabel = (repriceAll) => (repriceAll ? "Markup reprice" : "Full check");

export async function startSyncBatches(admin, shop, { repriceAll = false } = {}) {
  const busy = {
    ok: false,
    message: "A sync is already running for this store. Try again in a few minutes.",
  };
  if (running.has(shop) || (await syncRunningElsewhere(shop))) return busy;
  const { token } = await requirePremiumToken(shop); // never sync RRP prices as cost
  const imported = await prisma.premiumStyle.findMany({
    where: { shop, status: "IMPORTED", shopifyProductId: { not: null } },
    orderBy: { style: "asc" },
    select: { style: true, shopifyProductId: true },
  });
  const gone = await deletedInShopify(admin, imported.map((s) => s.shopifyProductId));
  const removedStyles = imported.filter((s) => gone.has(s.shopifyProductId)).map((s) => s.style);
  if (removedStyles.length) await markDeletedInShopify(shop, removedStyles);
  const styles = imported.filter((s) => !gone.has(s.shopifyProductId)).map((s) => s.style);
  if (!styles.length)
    return { ok: false, message: "Nothing to check: no imported products in Shopify." };
  await fullFeeds(shop, token, true); // fresh numbers from Premium for this run
  const label = batchLabel(repriceAll);
  const log = await prisma.premiumSyncLog.create({
    data: {
      shop,
      job: "sync",
      message: `${label}: started (${styles.length} products)`,
      details: encodeDetails(
        removedStyles.map((code) => ({
          code,
          action: "deleted_in_shopify",
          status: "ok",
          message: "Product deleted in Shopify: no longer synced (upload the code again to bring it back)",
        })),
      ),
    },
  });
  return { ok: true, logId: log.id, styles, batch: SYNC_BATCH, label, removed: removedStyles };
}

export async function runSyncBatch(admin, shop, styles, { logId, repriceAll = false } = {}) {
  const log = await prisma.premiumSyncLog.findFirst({
    where: { id: logId, shop, job: "sync", finishedAt: null },
  });
  if (!log) return { ok: false, stop: true, message: "This check was closed (over 30 minutes?). Start it again." };
  try {
    const rows = await prisma.premiumStyle.findMany({
      where: { shop, style: { in: styles }, status: "IMPORTED", shopifyProductId: { not: null } },
      select: { style: true, shopifyProductId: true, markupPercent: true },
    });
    const productByStyle = new Map(rows.map((s) => [s.style, s.shopifyProductId]));
    const percentByStyle = new Map(
      rows.filter((s) => s.markupPercent != null).map((s) => [s.style, s.markupPercent]),
    );
    const variants = (
      await prisma.premiumVariant.findMany({
        where: { shop, style: { in: [...productByStyle.keys()] } },
      })
    ).map((v) => ({ ...v, shopifyProductId: productByStyle.get(v.style) }));
    const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
    const { token } = await requirePremiumToken(shop);
    const feeds = await fullFeeds(shop, token);
    const plan = planSync({
      variants,
      stockItems: feeds.stock.items ?? [],
      priceItems: feeds.prices.items ?? [],
      removed: [...(feeds.stock.removed ?? []), ...(feeds.prices.removed ?? [])],
      pricing: { rule: settings?.pricingRule, percent: settings?.pricingPercent },
      percentByStyle,
      repriceAll,
      resendAll: !repriceAll, // Full check: every SKU; reprice: every price + real stock changes
    });
    // One product at a time, so one Shopify hiccup doesn't fail the other products of the
    // batch; each Shopify call is tried twice (busy / timeout answers usually pass the 2nd time).
    const styleByProduct = new Map([...productByStyle].map(([st, id]) => [id, st]));
    const stockByProduct = new Map();
    for (const item of plan.stock) {
      const productId = variants.find((v) => v.sku === item.sku)?.shopifyProductId;
      if (!stockByProduct.has(productId)) stockByProduct.set(productId, []);
      stockByProduct.get(productId).push(item);
    }
    const pricesByProduct = new Map();
    for (const p of plan.prices) {
      if (!p.productId) continue;
      if (!pricesByProduct.has(p.productId)) pricesByProduct.set(p.productId, []);
      pricesByProduct.get(p.productId).push(p);
    }
    const locationId = plan.stock.length
      ? (await resolveStockLocation(admin, settings?.locationId || null)).id
      : null;
    const failedProducts = new Map(); // productId → message
    for (const productId of new Set([...stockByProduct.keys(), ...pricesByProduct.keys()])) {
      try {
        await twice(async () => {
          const stock = stockByProduct.get(productId) ?? [];
          if (stock.length) await setStock(admin, locationId, stock);
        });
        const items = pricesByProduct.get(productId) ?? [];
        for (let i = 0; i < items.length; i += 250)
          await twice(() => updatePrices(admin, productId, items.slice(i, i + 250)));
      } catch (error) {
        failedProducts.set(productId, error.message);
      }
    }
    // Save only what reached Shopify (a failed product is re-sent by the next check)
    const failedSkus = new Set(
      variants.filter((v) => failedProducts.has(v.shopifyProductId)).map((v) => v.sku),
    );
    const dbRows = plan.db.filter((r) => !failedSkus.has(r.sku));
    if (dbRows.length) {
      await prisma.$transaction(
        dbRows.map(({ sku, data }) =>
          prisma.premiumVariant.update({ where: { shop_sku: { shop, sku } }, data }),
        ),
      );
    }
    // Add to the Activity run (never fails the batch)
    const oldBySku = new Map(variants.map((v) => [v.sku, v]));
    const priceOf = (cost, style) => {
      try {
        return calculatePrice(
          cost,
          settings?.pricingRule ?? undefined,
          percentFor(percentByStyle.get(style), settings?.pricingPercent ?? undefined),
        );
      } catch {
        return null;
      }
    };
    const s = plan.summary;
    const failedItems = [...failedProducts].map(([productId, message]) => ({
      code: styleByProduct.get(productId) ?? productId,
      action: "failed",
      status: "failed",
      message,
    }));
    await addToSyncRun(log.id, {
      checked: s.checked,
      updated:
        plan.stock.filter((x) => !failedSkus.has(x.sku)).length +
        plan.prices.filter((x) => !failedSkus.has(x.sku)).length,
      failed: s.skipped + failedProducts.size,
      items: [...failedItems, ...syncDetails(dbRows, oldBySku, priceOf)],
    });
    return {
      ok: failedProducts.size === 0,
      failedProducts: failedProducts.size,
      checked: s.checked,
      stockSent: plan.stock.length,
      pricesSent: plan.prices.length,
      stockChanged: s.stockChanged,
      pricesChanged: s.pricesChanged,
      skipped: s.skipped,
    };
  } catch (error) {
    await addToSyncRun(log.id, {
      checked: 0,
      updated: 0,
      failed: styles.length,
      items: styles.map((code) => ({ code, action: "failed", status: "failed", message: error.message })),
    });
    return { ok: false, message: error.message };
  }
}

// Try a Shopify call again once after a short pause (busy 429 / timeout 5xx answers)
async function twice(fn) {
  try {
    return await fn();
  } catch (error) {
    await new Promise((r) => setTimeout(r, 3000));
    return fn();
  }
}

async function addToSyncRun(logId, { checked, updated, failed, items }) {
  try {
    const log = await prisma.premiumSyncLog.findUnique({ where: { id: logId } });
    if (!log) return;
    const { items: before } = parseDetails(log.details);
    await prisma.premiumSyncLog.update({
      where: { id: logId },
      data: {
        checked: { increment: checked },
        updated: { increment: updated },
        failed: { increment: failed },
        details: encodeDetails([...before, ...items]),
      },
    });
  } catch (error) {
    console.warn(`Full check: Activity not updated: ${String(error.message).split("\n")[0]}`);
  }
}

export async function finishSyncBatches(shop, logId, { stopped = false, totals = {} } = {}) {
  const log = await prisma.premiumSyncLog.findFirst({ where: { id: logId, shop, job: "sync" } });
  if (!log) return { ok: false, message: "Run not found." };
  const label = log.message?.startsWith("Markup reprice") ? "Markup reprice" : "Full check";
  const n = (v) => Number(v) || 0;
  // The browser counts each batch once. The run's own counter can count a batch twice when the
  // network re-sends a request (seen 22 Dec 2026: 15,409 instead of 14,449 SKUs).
  const checked = totals.checked == null ? log.checked : n(totals.checked);
  const updated = totals.checked == null ? log.updated : n(totals.stockSent) + n(totals.pricesSent);
  const message =
    `${label}${stopped ? " (stopped)" : ""}: ${checked} SKUs checked · ` +
    `stock re-sent for ${n(totals.stockSent)} · prices for ${n(totals.pricesSent)} · ` +
    `${n(totals.stockChanged)} stock changes · ${n(totals.pricesChanged)} price changes · ${log.failed} failed`;
  if (!log.finishedAt)
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), message, checked, updated },
    });
  feedCache.delete(shop);
  return { ok: log.failed === 0 && !stopped, message };
}
