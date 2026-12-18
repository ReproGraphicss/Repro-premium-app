// "Check issues" (14 Dec 2026): reads the data for buildPremiumAudit. READ-ONLY: it changes
// nothing in Shopify or the database. Repair is done by the styles page through the normal
// fetch + import (app.import-one.jsx).
import prisma from "../db.server";
import { gql } from "./premium-import.server";
import { VENDOR } from "./premium-naming.js";
import { buildPremiumAudit } from "./premium-audit.js";

const PRODUCT_FIELDS = `
  id
  title
  status
  premiumStyle: metafield(namespace: "premium", key: "style") { value }
  variantsCount { count }
`;

const shape = (p) => ({
  id: p.id,
  title: p.title,
  status: p.status,
  style: p.premiumStyle?.value ? String(p.premiumStyle.value).toUpperCase() : null,
  variantsCount: p.variantsCount?.count ?? 0,
});

export async function checkPremiumIssues(admin, shop) {
  const rows = await prisma.premiumStyle.findMany({
    where: { shop },
    select: { id: true, style: true, title: true, status: true, lastError: true, shopifyProductId: true },
  });

  const unfetched = (
    await prisma.premiumStyle.findMany({ where: { shop, rawJson: null }, select: { style: true } })
  ).map((r) => r.style);

  const variants = new Map();
  const grouped = await prisma.premiumVariant.groupBy({
    by: ["style"],
    where: { shop },
    _count: { _all: true, shopifyVariantId: true }, // counting a column = rows where it is not null
  });
  for (const g of grouped)
    variants.set(g.style, { total: g._count._all, linked: g._count.shopifyVariantId });

  // Every Premium Apparel product in Shopify, 100 per page
  const products = [];
  let after = null;
  do {
    const data = await gql(
      admin,
      `#graphql
        query PremiumAuditProducts($after: String, $query: String!) {
          products(first: 100, after: $after, query: $query) {
            nodes { ${PRODUCT_FIELDS} }
            pageInfo { hasNextPage endCursor }
          }
        }`,
      { after, query: `vendor:"${VENDOR}"` },
    );
    products.push(...data.products.nodes.map(shape));
    after = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  } while (after);

  // Saved links that the vendor search didn't return: look them up directly
  // (vendor changed by staff → still found; deleted → missing)
  const seen = new Set(products.map((p) => p.id));
  const others = [...new Set(rows.map((r) => r.shopifyProductId).filter((id) => id && !seen.has(id)))];
  const missingIds = [];
  for (let i = 0; i < others.length; i += 100) {
    const ids = others.slice(i, i + 100);
    const data = await gql(
      admin,
      `#graphql
        query PremiumAuditNodes($ids: [ID!]!) {
          nodes(ids: $ids) { ... on Product { ${PRODUCT_FIELDS} } }
        }`,
      { ids },
    );
    data.nodes.forEach((node, n) => {
      if (node?.id) products.push(shape(node));
      else missingIds.push(ids[n]);
    });
  }

  return buildPremiumAudit({ rows, variants, products, missingIds, unfetched });
}
