import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { readStyleSheet } from "../lib/sheet-import.server";
import { fetchStylesFromPremium } from "../lib/premium.server";
import { importStylesToShopify } from "../lib/premium-import.server";
import { runPremiumSync } from "../lib/premium-sync.server";

// Styles the "Fetch from Premium" button looks up. IMPORTED ones are refreshed too
// (they stay IMPORTED; click Import afterwards to push new prices/stock to Shopify).
// REMOVED ones are skipped.
const FETCHABLE = ["PENDING", "FAILED", "FETCHED", "IMPORTED"];
// Styles the "Import to Shopify" button sends (IMPORTED = update the existing product).
const IMPORTABLE = ["FETCHED", "IMPORTED"];

// LOADER = runs on the server when the page opens (like app.get in Express)
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const styles = await prisma.premiumStyle.findMany({
    where: { shop: session.shop },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  // Last stock/price sync (button or hourly timer), shown in section 4
  const lastSync = await prisma.premiumSyncLog.findFirst({
    where: { shop: session.shop, job: "sync" },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true, finishedAt: true, message: true },
  });
  return { styles, lastSync };
};

// ACTION = runs on the server when the form is submitted (like app.post in Express)
export const action = async ({ request }) => {
  // `admin` = the logged-in Shopify API client (like an authenticated axios instance)
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();

  // Several forms post here. All except the sheet upload send a hidden field "intent".
  if (form.get("intent") === "fetch") {
    return fetchAction(session.shop);
  }
  if (form.get("intent") === "import") {
    return importAction(admin, session.shop);
  }
  if (form.get("intent") === "sync") {
    return runPremiumSync(admin, session.shop); // only what Premium changed
  }
  if (form.get("intent") === "fullSync") {
    return runPremiumSync(admin, session.shop, { full: true }); // re-send everything
  }

  const file = form.get("sheet");

  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, message: "Choose a sheet first" };
  }
  if (file.size > 5_000_000) {
    return { ok: false, message: "The sheet must be smaller than 5 MB" };
  }

  try {
    const codes = await readStyleSheet(file);
    let added = 0;
    for (const style of codes) {
      const existing = await prisma.premiumStyle.findUnique({
        where: { shop_style: { shop: session.shop, style } },
      });
      if (!existing) {
        await prisma.premiumStyle.create({ data: { shop: session.shop, style } });
        added++;
      }
    }
    return {
      ok: true,
      message: `${codes.length} codes read · ${added} new · ${codes.length - added} already in the list`,
    };
  } catch (error) {
    return { ok: false, message: error.message };
  }
};

// "Fetch from Premium": look up the listed styles and save colours, sizes, SKUs,
// prices and stock. Writes a PremiumSyncLog row so we can see each run later.
async function fetchAction(shop) {
  const rows = await prisma.premiumStyle.findMany({
    where: { shop, status: { in: FETCHABLE } },
    select: { style: true },
  });
  if (!rows.length) {
    return { ok: false, message: "No styles to fetch. Upload a sheet first." };
  }

  const log = await prisma.premiumSyncLog.create({
    data: { shop, job: "fetch", checked: rows.length },
  });

  try {
    const result = await fetchStylesFromPremium(shop, rows.map((r) => r.style));
    const message =
      `${result.fetched} fetched · ${result.failed} failed` +
      (result.failedStyles.length ? ` (${result.failedStyles.join(", ")})` : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), updated: result.fetched, failed: result.failed, message },
    });
    return { ok: result.failed === 0, message };
  } catch (error) {
    // e.g. Premium could not be reached after all retries
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), failed: rows.length, message: error.message },
    });
    return { ok: false, message: error.message };
  }
}

// "Import to Shopify": create DRAFT products for FETCHED styles and update IMPORTED ones
// (same product and variant IDs). Writes a PremiumSyncLog row like the fetch does.
async function importAction(admin, shop) {
  const count = await prisma.premiumStyle.count({ where: { shop, status: { in: IMPORTABLE } } });
  if (!count) {
    return { ok: false, message: "Nothing to import. Fetch from Premium first." };
  }

  const log = await prisma.premiumSyncLog.create({
    data: { shop, job: "import", checked: count },
  });

  try {
    const result = await importStylesToShopify(admin, shop);
    const message =
      `${result.created} created · ${result.updated} updated · ${result.failed} failed` +
      (result.failedStyles.length ? ` (${result.failedStyles.join(", ")} – see Problem column)` : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), updated: result.created + result.updated, failed: result.failed, message },
    });
    return { ok: result.failed === 0, message };
  } catch (error) {
    // e.g. missing permission, or the chosen stock location is gone
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: { finishedAt: new Date(), failed: count, message: error.message },
    });
    return { ok: false, message: error.message };
  }
}

// "gid://shopify/Product/123" → link that opens the product in Shopify admin
const adminProductUrl = (gid) => `shopify://admin/products/${gid.split("/").pop()}`;

// The React component = what the admin sees
export default function UploadPage() {
  const { styles, lastSync } = useLoaderData();
  const result = useActionData();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  // Which button is working? The fetch and import forms send an "intent" field.
  const intent = busy ? navigation.formData?.get("intent") : null;
  const fetching = intent === "fetch";
  const importing = intent === "import";
  const syncing = intent === "sync" || intent === "fullSync";
  const uploading = busy && !fetching && !importing && !syncing;
  const importedCount = styles.filter((s) => s.status === "IMPORTED").length;
  const importableCount = styles.filter((s) => IMPORTABLE.includes(s.status)).length;

  return (
    <s-page heading="Premium styles">
      <s-section heading="1. Upload a sheet">
        <s-paragraph>
          Upload an Excel (.xlsx) or CSV file with a column called &quot;style&quot;, for example 101CVC.
        </s-paragraph>
        <Form method="post" encType="multipart/form-data">
          <input type="file" name="sheet" accept=".xlsx,.csv,.txt" required />{" "}
          <button type="submit" disabled={busy}>
            {uploading ? "Uploading…" : "Upload sheet"}
          </button>
        </Form>
        {result && (
          <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>
        )}
      </s-section>

      <s-section heading="2. Fetch from Premium">
        <s-paragraph>
          Looks up every listed style (including imported ones) in Premium&apos;s catalogue and saves
          its colours, sizes, SKUs, prices and stock. This only reads from Premium and does not
          change Shopify. Click Import afterwards to update the Shopify products.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="fetch" />
          <button type="submit" disabled={busy}>
            {fetching ? "Fetching from Premium…" : "Fetch from Premium"}
          </button>
        </Form>
      </s-section>

      <s-section heading="3. Import to Shopify">
        <s-paragraph>
          Creates one DRAFT product per Fetched style (tagged Premium Apparel), and updates
          prices, SKUs and stock of styles already imported. Title, description and photos are
          only set the first time.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="import" />
          <button type="submit" disabled={busy || importableCount === 0}>
            {importing ? "Importing to Shopify… (can take a minute)" : `Import to Shopify (${importableCount})`}
          </button>
        </Form>
      </s-section>

      <s-section heading="4. Keep stock and prices up to date">
        <s-paragraph>
          <strong>Sync now</strong> sends only what Premium changed since the last sync (the hourly
          job does the same). <strong>Full check</strong> re-sends stock and price for every imported
          product — use it after changing the markup, or if something was edited in Shopify by hand.
        </s-paragraph>
        <div style={{ display: "flex", gap: 8 }}>
          <Form method="post">
            <input type="hidden" name="intent" value="sync" />
            <button type="submit" disabled={busy || importedCount === 0}>
              {intent === "sync" ? "Syncing…" : "Sync now"}
            </button>
          </Form>
          <Form method="post">
            <input type="hidden" name="intent" value="fullSync" />
            <button type="submit" disabled={busy || importedCount === 0}>
              {intent === "fullSync" ? "Checking everything…" : "Full check"}
            </button>
          </Form>
        </div>
        <s-paragraph>
          Last sync:{" "}
          {lastSync
            ? `${new Date(lastSync.startedAt).toLocaleString()} — ${lastSync.message ?? "still running…"}`
            : "never"}
        </s-paragraph>
      </s-section>

      <s-section heading={`5. Styles in the list (${styles.length})`}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th>Style</th>
              <th>Title</th>
              <th>Status</th>
              <th>Problem</th>
              <th>Shopify</th>
              <th>Added</th>
            </tr>
          </thead>
          <tbody>
            {styles.map((s) => (
              <tr key={s.id} style={{ borderTop: "1px solid #ddd" }}>
                <td>{s.style}</td>
                <td>{s.title || "—"}</td>
                <td>{s.status}</td>
                <td>{s.lastError || "—"}</td>
                <td>
                  {s.shopifyProductId ? (
                    <a href={adminProductUrl(s.shopifyProductId)} target="_top">
                      Open
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
                <td>{new Date(s.createdAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </s-section>
    </s-page>
  );
}