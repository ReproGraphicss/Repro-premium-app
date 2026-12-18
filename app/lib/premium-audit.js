// "Check issues" like Trends (14 Dec 2026): compares the app's list of styles with the
// Premium Apparel products in Shopify and lists what needs attention. Pure code (no Shopify,
// no database) so it can be tested; premium-audit.server.js reads the data.
//
// Repair = fetch the style again from Premium + import it (same as Import all, one at a time).
// It never deletes anything. Problems a re-import can't fix safely are "Manual review".

// The import refuses products that have variants it doesn't manage (productSet would delete them).
const UNMANAGED = /doesn't manage/i;

// rows:      PremiumStyle rows { id, style, title, status, lastError, shopifyProductId }
// variants:  Map style → { total, linked } from PremiumVariant (linked = has shopifyVariantId)
// products:  Shopify products { id, title, status, style (premium.style value or null), variantsCount }
//            = every product with vendor "Premium Apparel" + any saved product IDs looked up directly
// missingIds: saved shopifyProductIds Shopify no longer has
// unfetched: styles with no saved Premium data (rawJson). A missing TITLE is not a problem:
//            Premium has styles without a name (AT, PANTS, S450…); Shopify then uses the code.
export function buildPremiumAudit({ rows, variants, products, missingIds = [], unfetched = [] }) {
  const noData = new Set(unfetched);
  const byId = new Map(products.map((p) => [p.id, p]));
  const byStyle = new Map();
  for (const p of products) {
    if (!p.style) continue;
    if (!byStyle.has(p.style)) byStyle.set(p.style, []);
    byStyle.get(p.style).push(p);
  }
  const missing = new Set(missingIds);
  const listed = new Set(rows.map((r) => r.style));
  const linkedIds = new Set(rows.map((r) => r.shopifyProductId).filter(Boolean));

  const issues = [];
  let checked = 0;
  let healthy = 0;

  for (const row of rows) {
    // Uploaded but not fetched yet = normal (the catalog timer does it); deleted in Shopify by
    // staff (REMOVED) and removed by Premium (DISCONTINUED) are shown as such in the table.
    if (["PENDING", "REMOVED", "DISCONTINUED"].includes(row.status)) continue;
    checked++;
    const reasons = [];
    let manual = false;

    if (row.status === "FAILED") {
      issues.push(issue(row, [row.lastError || "Fetch from Premium failed"], "manual", "Not at Premium – Remove it"));
      continue;
    }

    const counts = variants.get(row.style) ?? { total: 0, linked: 0 };
    if (noData.has(row.style) || counts.total === 0) reasons.push("Premium details not saved");

    if (row.status === "IMPORTED") {
      const found = byStyle.get(row.style) ?? [];
      const saved = row.shopifyProductId ? byId.get(row.shopifyProductId) : null;
      if (found.length > 1) {
        reasons.push(`${found.length} Shopify products have this style`);
        manual = true;
      }
      if (!row.shopifyProductId) reasons.push("Not linked to a Shopify product");
      else if (found.length === 1 && found[0].id !== row.shopifyProductId)
        reasons.push("Saved link points to a different Shopify product");
      else if (missing.has(row.shopifyProductId)) reasons.push("Shopify product not found (deleted?)");
      else if (saved && saved.style && saved.style !== row.style)
        reasons.push(`Shopify product belongs to style ${saved.style}`);

      const product = saved ?? (found.length === 1 ? found[0] : null);
      if (product && counts.total && product.variantsCount !== counts.total)
        reasons.push(`Shopify has ${product.variantsCount} variants, Premium has ${counts.total}`);
      if (counts.total && counts.linked < counts.total)
        reasons.push(`${counts.total - counts.linked} of ${counts.total} SKUs not linked`);
    }

    if (row.lastError) {
      reasons.push(`Last import failed: ${row.lastError}`);
      if (UNMANAGED.test(row.lastError)) manual = true;
    }

    if (!reasons.length) {
      healthy++;
      continue;
    }
    issues.push(issue(row, reasons, manual ? "manual" : "repair"));
  }

  // Premium Apparel products in Shopify the app doesn't know (or that point to an unlisted style)
  for (const p of products) {
    if (linkedIds.has(p.id)) continue;
    if (p.style && listed.has(p.style)) continue; // covered above ("saved link points to…")
    issues.push({
      key: `product:${p.id}`,
      style: p.style || "—",
      title: p.title,
      productId: p.id,
      reasons: [
        p.style
          ? `Style ${p.style} is not in the app's list – upload it to link this product`
          : "Premium Apparel product without a style code – not made by this app",
      ],
      action: "manual",
      label: "Manual review",
    });
  }

  const repairable = issues.filter((i) => i.action === "repair").length;
  return {
    checked,
    healthy,
    inShopify: products.length,
    issues,
    repairable,
    message: issues.length
      ? `${issues.length} need attention · ${repairable} can be repaired`
      : `All ${checked} styles are correctly linked in Shopify`,
  };
}

function issue(row, reasons, action, label) {
  return {
    key: `style:${row.style}`,
    style: row.style,
    title: row.title || row.style,
    productId: row.shopifyProductId || null,
    reasons,
    action,
    label: label || (action === "repair" ? "Repair available" : "Manual review"),
  };
}
