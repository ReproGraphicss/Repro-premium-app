// "Import all" like Trends' "Sync all" (4 Dec 2026): the styles page sends ONE style per request
// to this route and shows a progress bar, so no request gets near Hostinger's 120-second limit
// and there is no 20-per-click limit any more.
// MERN comparison: this file is only an Express POST route that answers JSON (no page).
//   intent=start  → list of style codes to import + a new Activity run (logId)
//   intent=one    → imports one style, adds it to that Activity run
//   intent=finish → closes the Activity run with the totals
//   intent=audit  → "Check issues" (read-only list of problems, premium-audit.server.js)
//   intent=syncStart / syncBatch / syncFinish → Full check, and the markup reprice after a
//     Settings change, in batches of a few products (21 Dec 2026; one request took 4+ minutes)
// Repair (14 Dec 2026) = start with a list of styles + one with fetch=1: each style is fetched
// from Premium again, then imported. Nothing is ever deleted.
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { importStylesToShopify } from "../lib/premium-import.server";
import { fetchStylesFromPremium } from "../lib/premium.server";
import { checkPremiumIssues } from "../lib/premium-audit.server";
import {
  startSyncBatches,
  runSyncBatch,
  finishSyncBatches,
} from "../lib/premium-sync.server";
import {
  encodeDetails,
  parseDetails,
  styleDetails,
} from "../lib/premium-activity.js";

const STYLE_CODE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;
const reply = (body, status = 200) => Response.json(body, { status });

export const loader = () => reply({ ok: false, message: "Use POST." }, 405);

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  const logId = String(form.get("logId") || "");

  if (intent === "audit") {
    try {
      const audit = await checkPremiumIssues(admin, shop);
      return reply({ ok: true, audit, message: audit.message });
    } catch (error) {
      return reply({ ok: false, message: `Check issues failed: ${error.message}` });
    }
  }

  if (intent === "syncStart" || intent === "syncBatch" || intent === "syncFinish") {
    const repriceAll = form.get("mode") === "reprice";
    try {
      if (intent === "syncStart") return reply(await startSyncBatches(admin, shop, { repriceAll }));
      if (!logId) return reply({ ok: false, stop: true, message: "No run id." }, 400);
      if (intent === "syncBatch") {
        const styles = String(form.get("styles") || "")
          .split(",")
          .map((x) => x.trim().toUpperCase())
          .filter((x) => STYLE_CODE.test(x))
          .slice(0, 50);
        if (!styles.length) return reply({ ok: false, message: "No styles." }, 400);
        return reply(await runSyncBatch(admin, shop, styles, { logId, repriceAll }));
      }
      let totals = {};
      try {
        totals = JSON.parse(String(form.get("totals") || "{}"));
      } catch {
        totals = {};
      }
      return reply(
        await finishSyncBatches(shop, logId, { stopped: form.get("stopped") === "1", totals }),
      );
    } catch (error) {
      return reply({ ok: false, stop: true, message: error.message });
    }
  }

  if (intent === "start" && form.get("styles")) {
    // Repair: only the ticked styles that are in this store's list
    const wanted = String(form.get("styles"))
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter((s) => STYLE_CODE.test(s));
    const known = await prisma.premiumStyle.findMany({
      where: { shop, style: { in: wanted } },
      select: { style: true },
    });
    const styles = known.map((s) => s.style);
    if (!styles.length) return reply({ ok: false, message: "Nothing to repair." });
    const log = await prisma.premiumSyncLog.create({
      data: {
        shop,
        job: "import",
        checked: styles.length,
        message: `Repair: started (${styles.length} styles)`,
      },
    });
    return reply({ ok: true, logId: log.id, styles, label: "Repair" });
  }

  if (intent === "start") {
    // Same order as the Import button: new (FETCHED) styles first, then the oldest imports
    const fresh = await prisma.premiumStyle.findMany({
      where: { shop, status: "FETCHED" },
      orderBy: { createdAt: "asc" },
      select: { style: true },
    });
    const again = await prisma.premiumStyle.findMany({
      where: { shop, status: "IMPORTED" },
      orderBy: { importedAt: "asc" },
      select: { style: true },
    });
    const styles = [...fresh, ...again].map((s) => s.style);
    if (!styles.length)
      return reply({ ok: false, message: "Nothing to import. Fetch from Premium first." });
    const log = await prisma.premiumSyncLog.create({
      data: {
        shop,
        job: "import",
        checked: styles.length,
        message: `Import all: started (${styles.length} styles)`,
      },
    });
    return reply({ ok: true, logId: log.id, styles, fresh: fresh.length });
  }

  if (intent === "one") {
    const style = String(form.get("style") || "").toUpperCase();
    if (!STYLE_CODE.test(style)) return reply({ ok: false, message: "Not a style code." }, 400);
    let result;
    try {
      if (form.get("fetch") === "1") {
        // Repair: fresh details from Premium first (fills a style whose details were never saved)
        const fetched = await fetchStylesFromPremium(shop, [style]);
        if (!fetched.fetched) {
          const message = "Fetch from Premium failed – see the Problem text in the table";
          const failed = { created: 0, updated: 0, failed: 1, items: [], failedItems: [{ style, message }] };
          if (logId) await addToRun(shop, logId, failed);
          return reply({ ok: false, style, outcome: "failed", message });
        }
      }
      result = await importStylesToShopify(admin, shop, [style]);
    } catch (error) {
      // A problem before the style itself (e.g. no token): stop the whole run
      return reply({ ok: false, stop: true, message: error.message });
    }
    const outcome = result.created ? "created" : result.updated ? "updated" : result.failed ? "failed" : "skipped";
    if (logId) await addToRun(shop, logId, result);
    return reply({
      ok: outcome !== "failed",
      style,
      outcome,
      message: result.failedItems[0]?.message || "",
    });
  }

  if (intent === "finish") {
    const log = logId
      ? await prisma.premiumSyncLog.findFirst({ where: { id: logId, shop } })
      : null;
    if (!log) return reply({ ok: false, message: "Run not found." }, 404);
    const stopped = form.get("stopped") === "1";
    const { items, more } = parseDetails(log.details);
    const count = (a) => items.filter((i) => i.action === a).length;
    const failedCodes = items.filter((i) => i.status === "failed").map((i) => i.code);
    // The item list keeps 500 items at most; the run's counters are always complete.
    const done = more
      ? `${log.updated} created or updated`
      : `${count("created")} created · ${count("updated")} updated`;
    const label = log.message?.startsWith("Repair") ? "Repair" : "Import all";
    const message =
      `${label}${stopped ? " (stopped)" : ""}: ${done} · ${log.failed} failed` +
      (failedCodes.length
        ? ` (${failedCodes.slice(0, 15).join(", ")}${failedCodes.length > 15 ? "…" : ""} – see the Problem text in the table)`
        : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), message },
    });
    return reply({ ok: log.failed === 0, message });
  }

  return reply({ ok: false, message: "Unknown action." }, 400);
};

// Adds one style's result to the Activity run. finishedAt is set every time, so a run whose
// browser tab was closed half-way still shows as finished with what it did.
async function addToRun(shop, logId, result) {
  try {
    const log = await prisma.premiumSyncLog.findFirst({ where: { id: logId, shop } });
    if (!log) return;
    const { items } = parseDetails(log.details);
    const added = styleDetails({ imported: result.items, failed: result.failedItems });
    const done = log.updated + log.failed + result.created + result.updated + result.failed;
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        updated: { increment: result.created + result.updated },
        failed: { increment: result.failed },
        message: `${log.message?.startsWith("Repair") ? "Repair" : "Import all"}: ${done} of ${log.checked} done`,
        details: encodeDetails([...items, ...added]),
      },
    });
  } catch (error) {
    console.warn(`Import all: Activity not updated: ${String(error.message).split("\n")[0]}`);
  }
}
