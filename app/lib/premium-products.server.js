// F5: the row actions of the Premium styles page, like the Trends Products page:
//   Store status (Active / Draft), Publish to Online Store, Remove from the list.
// SAFETY: nothing here deletes a Shopify product. "Remove from list" first sets the product
// to DRAFT (so it is hidden from customers) and then forgets the style in our database.
import prisma from "../db.server";
import {
  gql,
  salesChannelsStatus,
  setProductsDraft,
  throwUserErrors,
} from "./premium-import.server.js";
import { pickTrendsChannels } from "./premium-channels.js";

// Shopify's status of each product: Map(productId → "ACTIVE" | "DRAFT" | "ARCHIVED").
// A product that no longer exists is missing from the Map. Read-only.
export async function readProductStatuses(admin, productIds) {
  const ids = [...new Set((productIds ?? []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const data = await gql(
      admin,
      `#graphql
      query PremiumProductStatuses($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Product { id status } }
      }`,
      { ids: ids.slice(i, i + 100) },
    );
    for (const n of data.nodes ?? []) if (n?.id) out.set(n.id, n.status);
  }
  return out;
}

// The Shopify products of these styles (only styles of this shop that have one).
async function productsOf(shop, styles) {
  const rows = await prisma.premiumStyle.findMany({
    where: { shop, style: { in: styles }, shopifyProductId: { not: null } },
    select: { style: true, shopifyProductId: true },
  });
  return rows;
}

// Like Trends' "Store status" dropdown: set Active or Draft in Shopify.
// Note (like Trends): the daily refresh sets it back to Active while Premium still sells the
// style, and to Draft when Premium removes it.
export async function setStylesStatus(admin, shop, styles, status) {
  const rows = await productsOf(shop, styles);
  if (!rows.length)
    return {
      ok: false,
      message: "None of these styles is in Shopify yet. Import them first.",
    };
  let updated = 0;
  const failed = [];
  for (const r of rows) {
    try {
      const data = await gql(
        admin,
        `#graphql
        mutation PremiumSetStatus($product: ProductUpdateInput!) {
          productUpdate(product: $product) { product { id status } userErrors { field message } }
        }`,
        { product: { id: r.shopifyProductId, status } },
      );
      throwUserErrors(
        "Could not change the status",
        data.productUpdate.userErrors,
      );
      updated++;
    } catch (error) {
      failed.push(r.style);
      await prisma.premiumStyle.updateMany({
        where: { shop, style: r.style },
        data: {
          lastError: `Store status: ${String(error.message).slice(0, 500)}`,
        },
      });
    }
  }
  const word = status === "ACTIVE" ? "Active" : "Draft";
  return {
    ok: failed.length === 0,
    message:
      `${updated} product(s) set to ${word}` +
      (failed.length
        ? ` · ${failed.length} failed (${failed.join(", ")})`
        : "") +
      (status === "DRAFT"
        ? ". Like Trends, the daily refresh makes them Active again while Premium sells them."
        : "."),
  };
}

// Like Trends' "Publish Online Store": publishes the products to the Online Store channel.
export async function publishStylesToOnlineStore(admin, shop, styles) {
  const rows = await productsOf(shop, styles);
  if (!rows.length)
    return {
      ok: false,
      message: "None of these styles is in Shopify yet. Import them first.",
    };
  const { publications } = await salesChannelsStatus(admin);
  const online = pickTrendsChannels(publications).found.find(
    (f) => f.label === "Online Store",
  );
  if (!online)
    return {
      ok: false,
      message: "This store has no Online Store sales channel.",
    };
  let published = 0;
  const failed = [];
  for (const r of rows) {
    try {
      const data = await gql(
        admin,
        `#graphql
        mutation PremiumPublishOnline($id: ID!, $input: [PublicationInput!]!) {
          publishablePublish(id: $id, input: $input) { userErrors { field message } }
        }`,
        {
          id: r.shopifyProductId,
          input: [{ publicationId: online.publicationId }],
        },
      );
      throwUserErrors(
        "Could not publish to the Online Store",
        data.publishablePublish.userErrors,
      );
      published++;
    } catch (error) {
      failed.push(r.style);
      await prisma.premiumStyle.updateMany({
        where: { shop, style: r.style },
        data: {
          lastError: `Online Store publishing: ${String(error.message).slice(0, 500)}`,
        },
      });
    }
  }
  return {
    ok: failed.length === 0,
    message:
      `${published} product(s) published to the Online Store` +
      (failed.length
        ? ` · ${failed.length} failed (${failed.join(", ")})`
        : "") +
      ". Draft products stay hidden until they are Active.",
  };
}

// Like Trends' "Delete … from the list", but SAFE: the Shopify product is set to DRAFT and kept
// (never deleted); the style and its SKUs are removed from the app, so jobs stop updating it.
// Uploading the code again brings it back and re-links the same product (found by premium.style).
export async function removeStylesFromList(admin, shop, styles) {
  const rows = await prisma.premiumStyle.findMany({
    where: { shop, style: { in: styles } },
    select: { style: true, shopifyProductId: true },
  });
  if (!rows.length)
    return { ok: false, message: "None of these styles is in the list." };
  const productIds = rows.map((r) => r.shopifyProductId).filter(Boolean);
  try {
    // Only products that still exist (a product deleted in Shopify can't be updated)
    const existing = await readProductStatuses(admin, productIds);
    await setProductsDraft(
      admin,
      productIds.filter((id) => existing.has(id)),
    );
  } catch (error) {
    return {
      ok: false,
      message: `Nothing removed: could not set the Shopify product(s) to Draft (${error.message}).`,
    };
  }
  const list = rows.map((r) => r.style);
  await prisma.$transaction([
    prisma.premiumVariant.deleteMany({ where: { shop, style: { in: list } } }),
    prisma.premiumStyle.deleteMany({ where: { shop, style: { in: list } } }),
  ]);
  return {
    ok: true,
    message:
      `${list.length} style(s) removed from the list (${list.join(", ")})` +
      (productIds.length
        ? ` · ${productIds.length} Shopify product(s) set to Draft and kept`
        : "") +
      ". Upload the code again to bring it back.",
  };
}
