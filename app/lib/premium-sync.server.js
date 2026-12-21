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
import { syncDetails } from "./premium-activity.js";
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
