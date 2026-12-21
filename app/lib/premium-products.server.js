// F5: the row actions of the Premium styles page, like the Trends Products page:
//   Store status (Active / Draft), Publish to Online Store, Remove from the list.
// SAFETY: only deleteStylesFromShopify (below, Farhan's OK 18 Dec 2026, like Trends) deletes
// Shopify products, and only after staff confirm it. "Remove from list" never deletes: it sets
// the product to DRAFT (hidden from customers) and then forgets the style in our database.
import prisma from "../db.server";
import {
  gql,
  salesChannelsStatus,
  setProductsDraft,
  throwUserErrors,
} from "./premium-import.server.js";
import { pickTrendsChannels } from "./premium-channels.js";
import { encodeDetails } from "./premium-activity.js";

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

// Delete from Shopify (18 Dec 2026, Farhan's OK, like Trends' two delete buttons):
//   keepInList = false → "Delete from Shopify + list": product deleted, style and SKUs forgotten.
//   keepInList = true  → "Delete from Shopify only": product deleted, style stays as REMOVED
//                        ("Deleted in Shopify"), so no timer re-creates it; upload the code
//                        again to bring it back.
// SAFETY: a product is deleted ONLY if its hidden premium.style field is this style (= made by
// this app). Anything else is skipped and reported. Every run is written to Activity.
export async function deleteStylesFromShopify(admin, shop, styles, { keepInList = false } = {}) {
  const rows = await prisma.premiumStyle.findMany({
    where: { shop, style: { in: styles } },
    select: { style: true, shopifyProductId: true },
  });
  if (!rows.length) return { ok: false, message: "None of these styles is in the list." };

  // Read-only check first: does each product exist, and is it really ours for this style?
  const owner = new Map();
  const ids = rows.map((r) => r.shopifyProductId).filter(Boolean);
  for (let i = 0; i < ids.length; i += 100) {
    const data = await gql(
      admin,
      `#graphql
      query PremiumDeleteCheck($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Product { id premiumStyle: metafield(namespace: "premium", key: "style") { value } }
        }
      }`,
      { ids: ids.slice(i, i + 100) },
    );
    for (const n of data.nodes ?? [])
      if (n?.id) owner.set(n.id, String(n.premiumStyle?.value ?? "").toUpperCase());
  }

  const done = []; // product deleted (or already gone)
  const skipped = []; // { style, message }
  const label = keepInList ? "Delete from Shopify only" : "Delete from Shopify + list";
  for (const row of rows) {
    const id = row.shopifyProductId;
    if (!id || !owner.has(id)) {
      done.push(row.style); // nothing in Shopify (never imported, or already deleted)
      continue;
    }
    if (owner.get(id) !== row.style) {
      skipped.push({
        style: row.style,
        message: "Not deleted: the Shopify product is not marked as this app's product for this style",
      });
      continue;
    }
    try {
      const data = await gql(
        admin,
        `#graphql
        mutation PremiumDeleteProduct($input: ProductDeleteInput!) {
          productDelete(input: $input) { deletedProductId userErrors { field message } }
        }`,
        { input: { id } },
      );
      const errors = data.productDelete?.userErrors ?? [];
      if (errors.length && !errors.every((e) => /does not exist|not found/i.test(e.message)))
        throw new Error(errors.map((e) => e.message).join("; "));
      done.push(row.style);
    } catch (error) {
      skipped.push({ style: row.style, message: `Not deleted: ${error.message}` });
    }
  }

  if (done.length) {
    if (keepInList) {
      await prisma.$transaction([
        prisma.premiumVariant.updateMany({
          where: { shop, style: { in: done } },
          data: { shopifyVariantId: null, inventoryItemId: null },
        }),
        prisma.premiumStyle.updateMany({
          where: { shop, style: { in: done } },
          data: {
            status: "REMOVED",
            shopifyProductId: null,
            lastError: "Deleted from Shopify by staff – upload the code again to bring it back",
          },
        }),
      ]);
    } else {
      await prisma.$transaction([
        prisma.premiumVariant.deleteMany({ where: { shop, style: { in: done } } }),
        prisma.premiumStyle.deleteMany({ where: { shop, style: { in: done } } }),
      ]);
    }
  }

  const message =
    `${label}: ${done.length} deleted` +
    (done.length ? ` (${done.slice(0, 15).join(", ")}${done.length > 15 ? ", …" : ""})` : "") +
    (skipped.length ? ` · ${skipped.length} not deleted (${skipped.map((x) => x.style).join(", ")})` : "") +
    (done.length && keepInList ? ". They stay in the list as Deleted in Shopify." : ".");
  // Activity record (never fails the delete)
  await prisma.premiumSyncLog
    .create({
      data: {
        shop,
        job: "import",
        finishedAt: new Date(),
        checked: rows.length,
        updated: done.length,
        failed: skipped.length,
        message,
        details: encodeDetails([
          ...done.map((code) => ({ code, action: "deleted_from_shopify", status: "ok", message: label })),
          ...skipped.map((x) => ({ code: x.style, action: "failed", status: "failed", message: x.message })),
        ]),
      },
    })
    .catch(() => {});
  return { ok: skipped.length === 0, message };
}
