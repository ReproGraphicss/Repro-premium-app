// Imports saved Premium styles into Shopify as DRAFT products, and updates them on a
// second import (same product and variant IDs, never duplicates).
//
// Flow per style:
//   1. make sure the supplier location and the unique `premium.style` metafield exist (once)
//   2. look the product up in Shopify by `premium.style` (Shopify is the source of truth)
//   3. build the productSet input with premium-product.js, using Shopify's variant IDs by SKU
//   4. send productSet (create = DRAFT + stock; update = prices, cost, SKUs, barcodes)
//   5. on update, also set stock at the supplier location
//   6. save the Shopify IDs in our database
import { randomUUID } from "node:crypto";
import prisma from "../db.server";
import { buildProductSetInput, STYLE_METAFIELD, STYLE_METAFIELD_TYPE } from "./premium-product.js";

export const SUPPLIER_LOCATION_NAME = "Premium Apparel (supplier)";
const MAX_VARIANTS_PER_PAGE = 250;

// ---------- small GraphQL helpers ----------

// Runs an Admin GraphQL request and returns `data`. Throws a readable error on failure.
async function gql(admin, query, variables = {}) {
  let json;
  try {
    const response = await admin.graphql(query, { variables });
    json = await response.json();
  } catch (error) {
    // The Shopify library throws on GraphQL errors; its message is in error.body or error.message
    const details = error?.body?.errors?.graphQLErrors?.map((e) => e.message).join("; ");
    throw new Error(`Shopify request failed: ${details || error.message}`);
  }
  if (json.errors?.length) {
    throw new Error(`Shopify request failed: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  return json.data;
}

function throwUserErrors(what, userErrors) {
  if (userErrors?.length) {
    throw new Error(`${what}: ${userErrors.map((e) => `${(e.field || []).join(".")} ${e.message}`.trim()).join("; ")}`);
  }
}

// ---------- one-time setup ----------

// Finds (or creates) the "Premium Apparel (supplier)" location and saves its ID in PremiumSettings.
export async function ensureSupplierLocation(admin, shop) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumLocations {
      locations(first: 50, includeInactive: true) { nodes { id name isActive } }
    }`,
  );
  let location = data.locations.nodes.find((l) => l.name === SUPPLIER_LOCATION_NAME);
  if (location && !location.isActive) {
    throw new Error(`The location "${SUPPLIER_LOCATION_NAME}" is deactivated. Reactivate it in Settings → Locations.`);
  }

  if (!location) {
    const created = await gql(
      admin,
      `#graphql
      mutation PremiumLocationAdd($input: LocationAddInput!) {
        locationAdd(input: $input) {
          location { id name }
          userErrors { field message }
        }
      }`,
      { input: { name: SUPPLIER_LOCATION_NAME, fulfillsOnlineOrders: true, address: { countryCode: "NZ" } } },
    );
    throwUserErrors("Could not create the supplier location", created.locationAdd.userErrors);
    location = created.locationAdd.location;
  }

  await prisma.premiumSettings.upsert({
    where: { shop },
    create: { shop, locationId: location.id },
    update: { locationId: location.id },
  });
  return location.id;
}

// Makes sure `premium.style` is a product metafield definition of type `id`.
// Shopify only allows "find product by custom ID" (productByIdentifier / productSet
// identifier) on `id` metafields, and `id` values are automatically unique, so Shopify
// itself refuses two products with the same style code.
export async function ensureStyleMetafieldDefinition(admin) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumStyleDefinition($namespace: String!, $key: String!) {
      metafieldDefinitions(first: 1, ownerType: PRODUCT, namespace: $namespace, key: $key) {
        nodes { id name type { name } }
      }
    }`,
    STYLE_METAFIELD,
  );
  const existing = data.metafieldDefinitions.nodes[0];
  if (existing) {
    if (existing.type?.name !== STYLE_METAFIELD_TYPE) {
      // A definition's type can't be changed, and deleting Shopify records is the
      // merchant's call (CLAUDE.md rule 8), so we stop and explain instead.
      throw new Error(
        `The product metafield "premium.style" exists with type "${existing.type?.name}", ` +
          `but it must be type "${STYLE_METAFIELD_TYPE}". In Shopify admin go to Settings → ` +
          `Metafields and metaobjects → Products → "${existing.name}" → Delete definition, then import again.`,
      );
    }
    return existing.id;
  }

  const created = await gql(
    admin,
    `#graphql
    mutation PremiumStyleDefinitionCreate($definition: MetafieldDefinitionInput!) {
      metafieldDefinitionCreate(definition: $definition) {
        createdDefinition { id }
        userErrors { field message }
      }
    }`,
    {
      definition: {
        name: "Premium style",
        description: "Premium Apparel style code (set by the Repro Premium app – do not change)",
        ...STYLE_METAFIELD,
        type: STYLE_METAFIELD_TYPE, // `id` = unique automatically
        ownerType: "PRODUCT",
      },
    },
  );
  throwUserErrors("Could not create the premium.style metafield", created.metafieldDefinitionCreate.userErrors);
  return created.metafieldDefinitionCreate.createdDefinition.id;
}

// ---------- reading from Shopify ----------

// Returns { id, variants: [{ id, sku, inventoryItemId, available }] } or null if not in Shopify.
async function findProductByStyle(admin, style, locationId) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumFindProduct($identifier: ProductIdentifierInput!, $locationId: ID!, $first: Int!) {
      productByIdentifier(identifier: $identifier) {
        id
        variants(first: $first) {
          pageInfo { hasNextPage }
          nodes {
            id
            sku
            inventoryItem {
              id
              inventoryLevel(locationId: $locationId) {
                quantities(names: ["available"]) { quantity }
              }
            }
          }
        }
      }
    }`,
    {
      identifier: { customId: { ...STYLE_METAFIELD, value: style } },
      locationId,
      first: MAX_VARIANTS_PER_PAGE,
    },
  );
  const product = data.productByIdentifier;
  if (!product) return null;
  if (product.variants.pageInfo.hasNextPage) {
    throw new Error(`Style ${style} has more than ${MAX_VARIANTS_PER_PAGE} variants in Shopify – not supported yet`);
  }
  return {
    id: product.id,
    variants: product.variants.nodes.map((v) => ({
      id: v.id,
      sku: v.sku,
      inventoryItemId: v.inventoryItem?.id,
      // null = not stocked at the supplier location yet
      available: v.inventoryItem?.inventoryLevel ? (v.inventoryItem.inventoryLevel.quantities[0]?.quantity ?? 0) : null,
    })),
  };
}

// ---------- writing to Shopify ----------

async function productSet(admin, input, productId) {
  const data = await gql(
    admin,
    `#graphql
    mutation PremiumProductSet($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
      productSet(input: $input, identifier: $identifier, synchronous: true) {
        product {
          id
          variants(first: 250) { nodes { id sku inventoryItem { id } } }
        }
        userErrors { field message code }
      }
    }`,
    { input, identifier: productId ? { id: productId } : null },
  );
  throwUserErrors("Shopify refused the product", data.productSet.userErrors);
  return data.productSet.product;
}

// Supplier stock is the truth, so we overwrite (changeFromQuantity: null = no compare check).
async function setStock(admin, locationId, items) {
  for (let i = 0; i < items.length; i += 250) {
    const batch = items.slice(i, i + 250);
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumSetStock($input: InventorySetQuantitiesInput!, $key: String!) {
        inventorySetQuantities(input: $input) @idempotent(key: $key) {
          userErrors { field message }
        }
      }`,
      {
        key: randomUUID(),
        input: {
          name: "available",
          reason: "correction",
          quantities: batch.map((it) => ({
            inventoryItemId: it.inventoryItemId,
            locationId,
            quantity: it.quantity,
            changeFromQuantity: null,
          })),
        },
      },
    );
    throwUserErrors("Could not set stock", data.inventorySetQuantities.userErrors);
  }
}

// Starts tracking stock at the supplier location for a variant that isn't stocked there yet.
async function activateStock(admin, locationId, inventoryItemId, available) {
  const data = await gql(
    admin,
    `#graphql
    mutation PremiumActivateStock($inventoryItemId: ID!, $locationId: ID!, $available: Int, $key: String!) {
      inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId, available: $available)
        @idempotent(key: $key) {
        userErrors { field message }
      }
    }`,
    { inventoryItemId, locationId, available, key: randomUUID() },
  );
  throwUserErrors("Could not start tracking stock", data.inventoryActivate.userErrors);
}

// ---------- the main import ----------

// Imports one style. Returns "created" or "updated". Throws on failure.
async function importOneStyle(admin, shop, styleRow, { locationId, pricing, templateSuffix }) {
  const variants = await prisma.premiumVariant.findMany({ where: { shop, style: styleRow.style } });
  const existing = await findProductByStyle(admin, styleRow.style, locationId);

  // Trust Shopify, not our saved IDs: if staff deleted the product, we create it again.
  const variantIdsBySku = new Map((existing?.variants ?? []).filter((v) => v.sku).map((v) => [v.sku, v.id]));
  const { input, isCreate } = buildProductSetInput({
    style: { ...styleRow, shopifyProductId: existing?.id ?? null },
    variants: variants.map((v) => ({ ...v, shopifyVariantId: null })),
    pricing,
    locationId,
    variantIdsBySku,
    productId: existing?.id ?? null,
    templateSuffix,
  });

  const product = await productSet(admin, input, existing?.id ?? null);

  // On update, bring stock in line with Premium (create already set it in productSet).
  if (!isCreate) {
    const stockBySku = new Map(variants.map((v) => [v.sku, v.removed ? 0 : Math.max(0, v.stock || 0)]));
    const levelBySku = new Map(existing.variants.map((v) => [v.sku, v.available]));
    const toSet = [];
    for (const v of product.variants.nodes) {
      if (!stockBySku.has(v.sku) || !v.inventoryItem?.id) continue;
      const quantity = stockBySku.get(v.sku);
      const current = levelBySku.has(v.sku) ? levelBySku.get(v.sku) : null;
      if (current === null) {
        await activateStock(admin, locationId, v.inventoryItem.id, quantity); // new variant or not stocked there yet
      } else if (current !== quantity) {
        toSet.push({ inventoryItemId: v.inventoryItem.id, quantity });
      }
    }
    if (toSet.length) await setStock(admin, locationId, toSet);
  }

  // Save Shopify IDs so the hourly jobs can update stock/prices later.
  const bySku = new Map(product.variants.nodes.map((v) => [v.sku, v]));
  await prisma.$transaction([
    prisma.premiumStyle.update({
      where: { shop_style: { shop, style: styleRow.style } },
      data: { status: "IMPORTED", shopifyProductId: product.id, importedAt: new Date(), lastError: null },
    }),
    ...variants
      .filter((v) => bySku.has(v.sku))
      .map((v) =>
        prisma.premiumVariant.update({
          where: { shop_sku: { shop, sku: v.sku } },
          data: { shopifyVariantId: bySku.get(v.sku).id, inventoryItemId: bySku.get(v.sku).inventoryItem?.id ?? null },
        }),
      ),
  ]);

  return isCreate ? "created" : "updated";
}

// Imports every FETCHED or IMPORTED style for this shop (or only the given style codes).
// Returns { created, updated, failed, failedStyles }.
export async function importStylesToShopify(admin, shop, onlyStyles = null) {
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  const pricing = { rule: settings?.pricingRule, percent: settings?.pricingPercent };
  const templateSuffix = settings?.templateSuffix || null;

  // One-time setup (cheap to re-check each run)
  await ensureStyleMetafieldDefinition(admin);
  const locationId = await ensureSupplierLocation(admin, shop);

  const styles = await prisma.premiumStyle.findMany({
    where: {
      shop,
      status: { in: ["FETCHED", "IMPORTED"] },
      ...(onlyStyles ? { style: { in: onlyStyles } } : {}),
    },
    orderBy: { style: "asc" },
  });

  const result = { created: 0, updated: 0, failed: 0, failedStyles: [] };
  for (const styleRow of styles) {
    try {
      const outcome = await importOneStyle(admin, shop, styleRow, { locationId, pricing, templateSuffix });
      result[outcome]++;
    } catch (error) {
      // Keep the status (so it can be retried); show the reason in the Problem column.
      await prisma.premiumStyle.update({
        where: { shop_style: { shop, style: styleRow.style } },
        data: { lastError: `Import failed: ${error.message}`.slice(0, 1000) },
      });
      result.failed++;
      result.failedStyles.push(styleRow.style);
    }
  }
  return result;
}
