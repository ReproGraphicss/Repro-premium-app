// F3 (1 Dec 2026): the catalog job, like the Trends app's catalog + daily full refresh.
// Called by the timer: POST /cron/premium?mode=catalog (every 30 minutes).
//
// Each run handles one small batch (pickCatalogBatch): newly uploaded codes first, then styles
// ready to import, then products not refreshed for 24 h. For that batch it
//   1. fetches from Premium (read-only); a style Premium removed → its product goes to DRAFT
//   2. imports to Shopify (create, or update + refresh like Trends: title, description, tags,
//      status, handle, photos when changed, short description, top line, branding, size guide…)
//   3. writes a PremiumSyncLog row (job "catalog") for the Activity page
// Small batches because Hostinger stops a request after 120 s and sleeps the app after 5 min.
import prisma from "../db.server";
import { fetchStylesFromPremium } from "./premium.server.js";
import {
  importStylesToShopify,
  setProductsDraft,
} from "./premium-import.server.js";
import { CATALOG_BATCH, pickCatalogBatch } from "./premium-jobs.js";
import { STUCK_AFTER_MINUTES } from "./admin-format.js";
import { saveLogDetails } from "./premium-activity.server.js";
import { styleDetails } from "./premium-activity.js";

const running = new Set(); // shops with a catalog run in this server process

// Stores for the catalog job: any store with uploaded styles where the app is still installed
// (an offline session). Unlike the sync, a store with only new uploads counts too.
export async function catalogShops() {
  const withStyles = (
    await prisma.premiumStyle.findMany({
      distinct: ["shop"],
      select: { shop: true },
    })
  ).map((r) => r.shop);
  if (!withStyles.length) return { shops: [], skipped: [] };
  const installed = new Set(
    (
      await prisma.session.findMany({
        where: { isOnline: false, shop: { in: withStyles } },
        distinct: ["shop"],
        select: { shop: true },
      })
    ).map((r) => r.shop),
  );
  return {
    shops: withStyles.filter((s) => installed.has(s)),
    skipped: withStyles.filter((s) => !installed.has(s)),
  };
}

export async function runCatalogJob(
  admin,
  shop,
  { limit = CATALOG_BATCH } = {},
) {
  const busy = {
    ok: true,
    skipped: true,
    message: "A catalog run is already in progress for this store.",
  };
  if (running.has(shop)) return busy;
  // Another process, or a run from before a restart? (same rule as the sync)
  const cutoff = new Date(Date.now() - STUCK_AFTER_MINUTES * 60 * 1000);
  await prisma.premiumSyncLog.updateMany({
    where: {
      shop,
      job: "catalog",
      finishedAt: null,
      startedAt: { lt: cutoff },
    },
    data: {
      finishedAt: new Date(),
      failed: 1,
      message:
        "Stopped: this catalog run did not finish (the server probably restarted).",
    },
  });
  if (
    await prisma.premiumSyncLog.findFirst({
      where: {
        shop,
        job: "catalog",
        finishedAt: null,
        startedAt: { gte: cutoff },
      },
    })
  ) {
    return busy;
  }

  const styles = await prisma.premiumStyle.findMany({
    where: {
      shop,
      status: { in: ["PENDING", "FETCHED", "IMPORTED", "DISCONTINUED"] },
    },
    select: { style: true, status: true, createdAt: true, importedAt: true },
  });
  const batch = pickCatalogBatch(styles, new Date(), limit);
  if (!batch.length) {
    const message =
      "Nothing to do: no new uploads and every product was refreshed in the last 24 h.";
    // Logged like Trends does (it logs every timer run), so Activity → Catalog shows the timer
    // is alive even when there is no work.
    const now = new Date();
    await prisma.premiumSyncLog.create({
      data: {
        shop,
        job: "catalog",
        startedAt: now,
        finishedAt: now,
        checked: 0,
        message,
      },
    });
    return { ok: true, message };
  }

  running.add(shop);
  const log = await prisma.premiumSyncLog.create({
    data: { shop, job: "catalog", checked: batch.length },
  });
  try {
    const fetched = await fetchStylesFromPremium(shop, batch);
    await setProductsDraft(
      admin,
      fetched.discontinued.map((d) => d.productId),
    );
    const imported = await importStylesToShopify(admin, shop, batch);
    const failed = fetched.failed + imported.failed;
    const message =
      `${batch.length} styles: ${imported.created} created · ${imported.updated} refreshed · ${failed} failed` +
      (fetched.discontinued.length
        ? ` · ${fetched.discontinued.length} removed by Premium, set to Draft (${fetched.discontinued.map((d) => d.style).join(", ")})`
        : "") +
      ([...fetched.failedStyles, ...imported.failedStyles].length
        ? ` (problems: ${[...new Set([...fetched.failedStyles, ...imported.failedStyles])].join(", ")})`
        : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        updated: imported.created + imported.updated,
        failed,
        message,
      },
    });
    await saveLogDetails(
      log.id,
      styleDetails({
        fetched: fetched.fetchedStyles,
        discontinued: fetched.discontinued.map((d) => d.style),
        imported: imported.items,
        failed: [...fetched.failedStyles, ...imported.failedItems],
      }),
    );
    return { ok: failed === 0, message, summary: { batch, fetched, imported } };
  } catch (error) {
    await prisma.premiumSyncLog
      .update({
        where: { id: log.id },
        data: {
          finishedAt: new Date(),
          failed: Math.max(1, batch.length),
          message: `Catalog run failed: ${error.message}`,
        },
      })
      .catch(() => {});
    return { ok: false, message: `Catalog run failed: ${error.message}` };
  } finally {
    running.delete(shop);
  }
}
