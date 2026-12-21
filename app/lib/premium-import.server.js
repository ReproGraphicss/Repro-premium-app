// Imports saved Premium styles into Shopify as DRAFT products, and updates them on a
// second import (same product and variant IDs, never duplicates).
//
// Flow per style:
//   1. pick the stock location (an EXISTING one) and make sure the `premium.style` metafield exists
//   2. look the product up in Shopify by `premium.style` (Shopify is the source of truth)
//   3. build the productSet input with premium-product.js, using Shopify's variant IDs by SKU
//   4. send productSet (create = DRAFT + stock; update = prices, cost, SKUs, barcodes)
//   5. on update, also set stock at that location
//   6. save the Shopify IDs in our database
//
// The app never creates or changes locations (decided 27 Nov 2026: no new locations,
// POS Pro or extra subscriptions on the live store). It only has read_locations.
import { percentFor } from "./premium-pricing.js";
import { randomUUID } from "node:crypto";
import prisma from "../db.server";
import {
  buildProductSetInput,
  imageFiles,
  productTitle,
  STYLE_METAFIELD,
  STYLE_METAFIELD_TYPE,
  linkVariantsByOptions,
} from "./premium-product.js";
import { galleryChanged } from "./premium-jobs.js";
import { PREMIUM_SKU_FIELD, productHandle } from "./premium-naming.js";
import {
  themeFieldsStatus,
  fillThemeFields,
} from "./premium-theme-fields.server.js";
import { channelPlan, pickTrendsChannels } from "./premium-channels.js";
import { requirePremiumToken } from "./premium.server.js";
import { pickCompanions } from "./premium-extras.js";
import {
  DEFAULT_BRANDING_REFERENCE,
  fillExtras,
  readBrandingReference,
} from "./premium-extras.server.js";

const MAX_VARIANTS_PER_PAGE = 250;
export const MAX_STYLES_PER_RUN = 20; // per Import click (keeps each request short)

// ---------- small GraphQL helpers ----------

// Runs an Admin GraphQL request and returns `data`. Throws a readable error on failure.
export async function gql(admin, query, variables = {}) {
  let json;
  try {
    const response = await admin.graphql(query, { variables });
    json = await response.json();
  } catch (error) {
    // The Shopify library throws on GraphQL errors; its message is in error.body or error.message.
    // On an HTTP error (busy 429, timeout 5xx, 401) it throws a plain Response instead, which has
    // no message (Full check 21 Dec 2026 showed "Shopify request failed: undefined").
    if (error instanceof Response) {
      let body = "";
      try {
        body = (await error.text()).slice(0, 200);
      } catch {
        body = "";
      }
      const e = new Error(
        `Shopify request failed: HTTP ${error.status}${body ? ` ${body}` : ""}`,
      );
      e.status = error.status;
      throw e;
    }
    const details = error?.body?.errors?.graphQLErrors
      ?.map((e) => e.message)
      .join("; ");
    throw new Error(`Shopify request failed: ${details || error?.message || String(error)}`);
  }
  if (json.errors?.length) {
    throw new Error(
      `Shopify request failed: ${json.errors.map((e) => e.message).join("; ")}`,
    );
  }
  return json.data;
}

export function throwUserErrors(what, userErrors) {
  if (userErrors?.length) {
    throw new Error(
      `${what}: ${userErrors.map((e) => `${(e.field || []).join(".")} ${e.message}`.trim()).join("; ")}`,
    );
  }
}

// ---------- one-time setup ----------

// F3, like Trends ("inactive at the supplier → Draft"): sets products to DRAFT. Never deletes.
// Used for styles Premium removed from its catalogue.
export async function setProductsDraft(admin, productIds) {
  for (const id of [...new Set((productIds ?? []).filter(Boolean))]) {
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumSetDraft($product: ProductUpdateInput!) {
        productUpdate(product: $product) { product { id status } userErrors { field message } }
      }`,
      { product: { id, status: "DRAFT" } },
    );
    throwUserErrors(
      "Could not set the product to Draft",
      data.productUpdate.userErrors,
    );
  }
}

// Read-only list of the store's active locations, for the Settings dropdown.
// Returns { primary: { id, name }, locations: [{ id, name }] }.
export async function listStockLocations(admin) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumLocationList {
      primary: location { id name }
      locations(first: 50) { nodes { id name isActive } }
    }`,
  );
  return {
    primary: data.primary,
    locations: data.locations.nodes
      .filter((l) => l.isActive)
      .map(({ id, name }) => ({ id, name })),
  };
}

// Returns the EXISTING location that holds Premium stock: the one chosen in Settings,
// or (if none is chosen) the store's primary location. Never creates a location.
// If the chosen one was deleted or deactivated we stop, instead of silently using another.
export async function resolveStockLocation(admin, chosenLocationId = null) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumStockLocation($id: ID) {
      location(id: $id) { id name isActive }
    }`,
    { id: chosenLocationId }, // no id = Shopify returns the primary location
  );
  const location = data.location;
  if (!location) {
    throw new Error(
      chosenLocationId
        ? "The stock location chosen in Premium settings no longer exists. Choose another one in Settings."
        : "Could not find the store's primary location.",
    );
  }
  if (!location.isActive) {
    throw new Error(
      `The stock location "${location.name}" is deactivated. Choose an active one in Settings.`,
    );
  }
  return location;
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
        description:
          "Premium Apparel style code (set by the Repro Premium app – do not change)",
        ...STYLE_METAFIELD,
        type: STYLE_METAFIELD_TYPE, // `id` = unique automatically
        ownerType: "PRODUCT",
      },
    },
  );
  throwUserErrors(
    "Could not create the premium.style metafield",
    created.metafieldDefinitionCreate.userErrors,
  );
  return created.metafieldDefinitionCreate.createdDefinition.id;
}

// ---------- reading from Shopify ----------

// Returns { id, variants: [{ id, sku, inventoryItemId, available }] } or null if not in Shopify.
// `sku` here is PREMIUM's SKU: from the hidden premium.sku field, or (products imported before
// F1, 1 Dec 2026) from the variant's SKU, which then still held Premium's SKU.
// Variants are read 250 at a time (Shopify's page size) until all are read: Shopify allows up to
// 2,048 per product and Premium has styles with more than 250 (5000: 317, 1717: 358).
async function findProductByStyle(admin, style, locationId) {
  let product = null;
  const variantNodes = [];
  let after = null;
  do {
    const data = await gql(
      admin,
      `#graphql
      query PremiumFindProduct($identifier: ProductIdentifierInput!, $locationId: ID!, $first: Int!, $after: String) {
        productByIdentifier(identifier: $identifier) {
          id
          templateSuffix
          media(first: 30) { nodes { ... on MediaImage { image { url } } } }
          variants(first: $first, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              sku
              selectedOptions { name value }
              premiumSku: metafield(namespace: "premium", key: "sku") { value }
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
        after,
      },
    );
    if (!data.productByIdentifier) return null;
    product = data.productByIdentifier;
    variantNodes.push(...product.variants.nodes);
    after = product.variants.pageInfo.hasNextPage ? product.variants.pageInfo.endCursor : null;
  } while (after);
  return {
    id: product.id,
    templateSuffix: product.templateSuffix || null,
    galleryUrls: product.media.nodes.map((m) => m?.image?.url).filter(Boolean), // product photos now
    variants: variantNodes.map((v) => ({
      id: v.id,
      hasPremiumSku: Boolean(v.premiumSku?.value),
      selectedOptions: v.selectedOptions ?? [],
      sku: v.premiumSku?.value || v.sku,
      inventoryItemId: v.inventoryItem?.id,
      // null = not stocked at the stock location yet
      available: v.inventoryItem?.inventoryLevel
        ? (v.inventoryItem.inventoryLevel.quantities[0]?.quantity ?? 0)
        : null,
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
        product { id }
        userErrors { field message code }
      }
    }`,
    { input, identifier: productId ? { id: productId } : null },
  );
  throwUserErrors("Shopify refused the product", data.productSet.userErrors);
  return data.productSet.product;
}

// Every variant of a product, 250 per page (before 10 Dec 2026 only the first 250 were read
// after saving, so variants 251+ of 5000/1717 never got their premium.sku and were not synced).
async function allVariants(admin, productId) {
  const nodes = [];
  let after = null;
  do {
    const data = await gql(
      admin,
      `#graphql
      query PremiumProductVariants($id: ID!, $first: Int!, $after: String) {
        product(id: $id) {
          variants(first: $first, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes { id sku selectedOptions { name value } inventoryItem { id } }
          }
        }
      }`,
      { id: productId, first: MAX_VARIANTS_PER_PAGE, after },
    );
    const page = data.product?.variants;
    if (!page) break;
    nodes.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

// Supplier stock is the truth, so we overwrite (changeFromQuantity: null = no compare check).
export async function setStock(admin, locationId, items) {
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
    throwUserErrors(
      "Could not set stock",
      data.inventorySetQuantities.userErrors,
    );
  }
}

// Starts tracking stock at the stock location for a variant that isn't stocked there yet.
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
  throwUserErrors(
    "Could not start tracking stock",
    data.inventoryActivate.userErrors,
  );
}

// ---------- the main import ----------

// Imports one style. Returns "created" or "updated". Throws on failure.
// ---------- sales channels (like Trends: Online Store, Point of Sale, Shop) ----------

// Read-only: the store's sales channels, matched to the Trends set. Call once per run.
export async function salesChannelsStatus(admin) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumPublications {
      publications(first: 50) {
        nodes { id catalog { title } channels(first: 5) { nodes { name handle app { handle } } } }
      }
    }`,
  );
  const publications = data.publications.nodes.map((p) => ({
    id: p.id,
    title: p.catalog?.title ?? null,
    channels: (p.channels?.nodes ?? []).map((c) => ({
      name: c.name,
      handle: c.handle,
      appHandle: c.app?.handle,
    })),
  }));
  return { ...pickTrendsChannels(publications), publications };
}

// F4, like Trends: publish to the ticked channels, unpublish from the unticked ones.
// plan = channelPlan(publications, savedIds) from premium-channels.js
async function applyChannels(admin, productId, plan) {
  for (const [mutation, ids] of [
    ["publishablePublish", plan.publish],
    ["publishableUnpublish", plan.unpublish],
  ]) {
    if (!ids.length) continue;
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumChannels($id: ID!, $input: [PublicationInput!]!) {
        ${mutation}(id: $id, input: $input) { userErrors { field message } }
      }`,
      { id: productId, input: ids.map((publicationId) => ({ publicationId })) },
    );
    throwUserErrors(
      "Could not update the product's sales channels",
      data[mutation].userErrors,
    );
  }
}

// F4: the store's shipping profiles, for the Settings dropdown (scope read_shipping)
export async function listShippingProfiles(admin) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumShippingProfiles {
      deliveryProfiles(first: 50) { nodes { id name default } }
    }`,
  );
  return data.deliveryProfiles.nodes.map((p) => ({
    id: p.id,
    name: p.name,
    isDefault: p.default,
  }));
}

// F4, like Trends' assignProductsToShippingProfile: moves these variants into the profile
// (scope write_shipping). 250 per call, Shopify's limit.
async function assignShippingProfile(admin, profileId, variantIds) {
  for (let i = 0; i < variantIds.length; i += 250) {
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumShippingProfile($id: ID!, $profile: DeliveryProfileInput!) {
        deliveryProfileUpdate(id: $id, profile: $profile) { profile { id } userErrors { field message } }
      }`,
      {
        id: profileId,
        profile: { variantsToAssociate: variantIds.slice(i, i + 250) },
      },
    );
    throwUserErrors(
      "Could not move the product to its shipping profile",
      data.deliveryProfileUpdate.userErrors,
    );
  }
}

// F4, like Trends' getProductTemplates: the product templates of the LIVE (main) theme, for the
// Settings dropdown (scope read_themes). Returns { themeName, templates: ["", "tees-polos", …] }.
export async function listProductTemplates(admin) {
  const themes = await gql(
    admin,
    `#graphql
    query PremiumMainTheme { themes(first: 1, roles: [MAIN]) { nodes { id name } } }`,
  );
  const theme = themes.themes.nodes[0];
  if (!theme) return { themeName: "", templates: [""] };
  const names = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const data = await gql(
      admin,
      `#graphql
      query PremiumTemplates($id: ID!, $after: String) {
        theme(id: $id) {
          files(first: 50, after: $after, filenames: ["templates/product*"]) {
            nodes { filename }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: theme.id, after },
    );
    const files = data.theme.files;
    names.push(...files.nodes.map((f) => f.filename));
    if (!files.pageInfo.hasNextPage) break;
    after = files.pageInfo.endCursor;
  }
  const templates = [
    ...new Set(
      names
        .map(
          (f) =>
            f.match(
              /^templates\/product(?:\.([^/]+))?\.(?:json|liquid)$/i,
            )?.[1] ?? null,
        )
        .filter((s) => s !== null),
    ),
  ].sort((a, b) => a.localeCompare(b));
  if (!templates.includes("")) templates.unshift("");
  return { themeName: theme.name, templates };
}

async function importOneStyle(
  admin,
  shop,
  styleRow,
  {
    locationId,
    pricing,
    templateSuffix,
    themeFields,
    channelsPlan,
    shippingProfileId,
    reference,
    candidates,
    newStatus,
  },
) {
  const variants = await prisma.premiumVariant.findMany({
    where: { shop, style: styleRow.style },
  });
  const existing = await findProductByStyle(admin, styleRow.style, locationId);

  // Self-repair: variants whose premium.sku was never saved are linked by Colour + Size
  // (see linkVariantsByOptions). buildProductSetInput is pure, so calling it here only reads.
  if (existing) {
    const { premiumSkuByOptions: byOptions } = buildProductSetInput({
      style: { ...styleRow, shopifyProductId: existing.id },
      variants: variants.map((v) => ({ ...v, shopifyVariantId: null })),
      pricing,
      locationId,
      productId: existing.id,
    });
    existing.variants = linkVariantsByOptions(existing.variants, byOptions).variants;
  }

  // productSet deletes any variant missing from the list we send. If Shopify has variants
  // we don't manage (added by hand), stop instead of deleting them.
  // (existing.variants[].sku is Premium's SKU: see findProductByStyle)
  if (existing) {
    const ours = new Set(variants.map((v) => v.sku));
    const unknown = existing.variants.filter((v) => !v.sku || !ours.has(v.sku));
    if (unknown.length) {
      const list = unknown
        .slice(0, 5)
        .map((v) => v.sku || "(no SKU)")
        .join(", ");
      throw new Error(
        `Shopify has ${unknown.length} variant(s) this app doesn't manage (${list}${unknown.length > 5 ? ", …" : ""}). ` +
          "Not updated, so nothing gets deleted. Remove those variants in Shopify, then import again.",
      );
    }
  }

  // Extra sheet columns become tags, like Trends ("season: Winter")
  let sheetTags = [];
  try {
    sheetTags = styleRow.sheetTags ? JSON.parse(styleRow.sheetTags) : [];
  } catch {
    sheetTags = [];
  }

  // Trust Shopify, not our saved IDs: if staff deleted the product, we create it again.
  const variantIdsBySku = new Map(
    (existing?.variants ?? []).filter((v) => v.sku).map((v) => [v.sku, v.id]),
  );
  const raw = styleRow.rawJson ? JSON.parse(styleRow.rawJson) : {};
  const handle = await availableHandle(
    admin,
    productHandle(productTitle(styleRow, raw), styleRow.style),
    existing?.id,
  );
  const { input, isCreate, premiumSkuByOptions } = buildProductSetInput({
    style: { ...styleRow, shopifyProductId: existing?.id ?? null },
    variants: variants.map((v) => ({ ...v, shopifyVariantId: null })),
    pricing,
    locationId,
    variantIdsBySku,
    productId: existing?.id ?? null,
    templateSuffix,
    sheetTags,
    handle,
    newStatus,
  });
  // A product imported before a template was chosen gets it once; a template staff picked stays.
  // F4, like Trends: the Settings template is applied on every import (staff changes are replaced)
  if (!isCreate && templateSuffix) input.templateSuffix = templateSuffix;
  // F3, like Trends' full refresh: the gallery follows Premium's photos. Sent ONLY when Premium's
  // photos differ from the product's gallery (otherwise Shopify would re-upload them every day).
  // productSet replaces the whole gallery, so a photo staff added by hand is replaced too.
  if (!isCreate) {
    const premiumPhotos = imageFiles(raw, styleRow);
    if (
      premiumPhotos.length &&
      galleryChanged(
        premiumPhotos.map((f) => f.originalSource),
        existing.galleryUrls,
      )
    ) {
      input.files = premiumPhotos;
    }
  }

  const product = await productSet(admin, input, existing?.id ?? null);
  const shopifyVariants = await allVariants(admin, product.id);

  // Every variant's SKU is the style code, so tell them apart by Colour + Size, then store
  // Premium's SKU in the hidden premium.sku field (the hourly sync and the next import use it).
  const premiumSkuOf = (v) => {
    const option = (name) =>
      v.selectedOptions?.find((o) => o.name === name)?.value ?? "";
    return (
      premiumSkuByOptions.get(`${option("Colour")}|${option("Size")}`) ?? null
    );
  };
  const shopifyBySku = new Map();
  for (const v of shopifyVariants) {
    const sku = premiumSkuOf(v);
    if (sku) shopifyBySku.set(sku, v);
  }
  await setPremiumSkus(
    admin,
    [...shopifyBySku].map(([sku, v]) => ({ variantId: v.id, sku })),
  );

  // On update, bring stock in line with Premium (create already set it in productSet).
  if (!isCreate) {
    const levelBySku = new Map(
      existing.variants.map((v) => [v.sku, v.available]),
    );
    const toSet = [];
    for (const v of variants) {
      const shopifyVariant = shopifyBySku.get(v.sku);
      if (!shopifyVariant?.inventoryItem?.id) continue;
      const quantity = v.removed ? 0 : Math.max(0, v.stock || 0);
      const current = levelBySku.has(v.sku) ? levelBySku.get(v.sku) : null;
      if (current === null) {
        await activateStock(
          admin,
          locationId,
          shopifyVariant.inventoryItem.id,
          quantity,
        ); // new variant or not stocked there yet
      } else if (current !== quantity) {
        toSet.push({
          inventoryItemId: shopifyVariant.inventoryItem.id,
          quantity,
        });
      }
    }
    if (toSet.length) await setStock(admin, locationId, toSet);
  }

  // Theme fields for the tees-polos template (Specifications, Short description, Variant photos).
  // Problems here or with channels don't undo the import: they are shown in the Problem column.
  const notes = [];
  if (themeFields?.ready) {
    try {
      // refresh: like Trends, short description and top line always follow Premium's data
      await fillThemeFields(admin, {
        productId: product.id,
        raw: { ...raw, style: styleRow.style },
        status: themeFields,
        refresh: true,
      });
    } catch (error) {
      notes.push(`theme fields failed: ${error.message}`);
    }
  }

  // F2: branding like AS Colour 5001 (copied from the reference product), size guide drawn from
  // Premium's size chart, companion styles from the same category. Set on every import.
  try {
    const companionIds = pickCompanions(
      {
        style: styleRow.style,
        category: styleRow.category,
        brand: styleRow.brand,
      },
      candidates ?? [],
    );
    const extras = await fillExtras(admin, {
      productId: product.id,
      style: styleRow.style,
      title: productTitle(styleRow, raw),
      raw,
      reference,
      companionIds,
    });
    if (extras.branding.startsWith("not copied"))
      notes.push(`branding ${extras.branding}`);
    if (typeof extras.companions === "string")
      notes.push(`companion styles ${extras.companions}`);
  } catch (error) {
    notes.push(`branding/size guide failed: ${error.message}`);
  }

  // F4, like Trends: on every import, publish to the ticked channels and unpublish from the
  // unticked ones (default until Settings are saved: Online Store, Point of Sale, Shop).
  try {
    await applyChannels(admin, product.id, channelsPlan);
  } catch (error) {
    notes.push(error.message);
  }
  // F4, like Trends: move every variant into the chosen shipping profile (none = leave as is)
  if (shippingProfileId) {
    try {
      await assignShippingProfile(
        admin,
        shippingProfileId,
        shopifyVariants.map((v) => v.id),
      );
    } catch (error) {
      notes.push(error.message);
    }
  }
  const themeNote = notes.length
    ? `Imported, but ${notes.join("; ")}`.slice(0, 1000)
    : null;

  // Save Shopify IDs so the hourly jobs can update stock/prices later.
  await prisma.$transaction([
    prisma.premiumStyle.update({
      where: { shop_style: { shop, style: styleRow.style } },
      data: {
        status: "IMPORTED",
        shopifyProductId: product.id,
        importedAt: new Date(),
        lastError: themeNote,
      },
    }),
    ...variants
      .filter((v) => shopifyBySku.has(v.sku))
      .map((v) =>
        prisma.premiumVariant.update({
          where: { shop_sku: { shop, sku: v.sku } },
          data: {
            shopifyVariantId: shopifyBySku.get(v.sku).id,
            inventoryItemId: shopifyBySku.get(v.sku).inventoryItem?.id ?? null,
          },
        }),
      ),
  ]);

  return isCreate ? "created" : "updated";
}

// Web address like Trends ("title-stylecode"). If another product already uses it, add "-2", "-3"…
async function availableHandle(admin, wanted, ownProductId) {
  for (let n = 1; n <= 20; n++) {
    const handle = n === 1 ? wanted : `${wanted}-${n}`;
    const data = await gql(
      admin,
      `#graphql
      query PremiumHandleFree($identifier: ProductIdentifierInput!) {
        productByIdentifier(identifier: $identifier) { id }
      }`,
      { identifier: { handle } },
    );
    const owner = data.productByIdentifier?.id;
    if (!owner || owner === ownProductId) return handle;
  }
  throw new Error(`No free web address found for ${wanted}`);
}

// Hidden, admin-only premium.sku field on each variant (25 per call, Shopify's limit).
// Set with metafieldsSet, never with productSet, so the variant's other fields stay.
async function setPremiumSkus(admin, items) {
  for (let i = 0; i < items.length; i += 25) {
    const batch = items.slice(i, i + 25);
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumSetSkus($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      {
        metafields: batch.map((it) => ({
          ownerId: it.variantId,
          ...PREMIUM_SKU_FIELD,
          value: it.sku,
        })),
      },
    );
    throwUserErrors(
      "Could not save the Premium SKUs",
      data.metafieldsSet.userErrors,
    );
  }
}

// Imports every FETCHED or IMPORTED style for this shop (or only the given style codes).
// Returns { created, updated, failed, failedStyles, remaining } (remaining = left for the next click).
export async function importStylesToShopify(admin, shop, onlyStyles = null) {
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  const pricing = {
    rule: settings?.pricingRule,
    percent: settings?.pricingPercent,
  };
  const templateSuffix = settings?.templateSuffix || null;

  // Checks before importing (cheap to re-check each run)
  await requirePremiumToken(shop); // no token = costs may be RRP incl. GST → don't touch Shopify
  await ensureStyleMetafieldDefinition(admin);
  const { id: locationId } = await resolveStockLocation(
    admin,
    settings?.locationId || null,
  );
  // Read-only: does this store have the theme field definitions? (Live: yes. Dev: after setup.)
  const themeFields = await themeFieldsStatus(admin);
  // Read-only: the Trends channels (Online Store, Point of Sale, Shop) on this store
  const channels = await salesChannelsStatus(admin);
  // F4: the ticked channels from Settings (null = not saved yet → the Trends three)
  let savedChannelIds = null;
  try {
    savedChannelIds = settings?.publicationIds
      ? JSON.parse(settings.publicationIds)
      : null;
  } catch {
    savedChannelIds = null;
  }
  const channelsPlan = channelPlan(channels.publications, savedChannelIds);
  const shippingProfileId = settings?.shippingProfileId || null;
  // Read-only: the product whose branding Premium products copy (default: AS Colour 5001)
  let reference;
  try {
    reference = await readBrandingReference(
      admin,
      settings?.brandingReference || DEFAULT_BRANDING_REFERENCE,
    );
  } catch (error) {
    reference = {
      found: false,
      fields: [],
      summary: `could not read the branding reference: ${error.message}`,
    };
  }
  // Premium products already in Shopify, for companion styles (same category)
  const candidates = (
    await prisma.premiumStyle.findMany({
      where: { shop, status: "IMPORTED", shopifyProductId: { not: null } },
      select: {
        style: true,
        category: true,
        brand: true,
        shopifyProductId: true,
      },
    })
  ).map((c) => ({ ...c, productId: c.shopifyProductId }));

  // At most MAX_STYLES_PER_RUN per click, so one request never runs for many minutes:
  // new (FETCHED) styles first, then imported ones whose last import is oldest.
  const only = onlyStyles ? { style: { in: onlyStyles } } : {};
  const fresh = await prisma.premiumStyle.findMany({
    where: { shop, status: "FETCHED", ...only },
    orderBy: { createdAt: "asc" },
  });
  const again = await prisma.premiumStyle.findMany({
    where: { shop, status: "IMPORTED", ...only },
    orderBy: { importedAt: "asc" },
  });
  const queue = [...fresh, ...again];
  const styles = queue.slice(0, MAX_STYLES_PER_RUN);

  const result = {
    created: 0,
    updated: 0,
    failed: 0,
    failedStyles: [],
    remaining: queue.length - styles.length,
    items: [], // F6: [{ style, title, outcome }] for Activity
    failedItems: [], // F6: [{ style, message }]
  };
  for (const styleRow of styles) {
    try {
      const outcome = await importOneStyle(admin, shop, styleRow, {
        locationId,
        // Per-style markup (like Trends' individual markup); none = Settings markup
        pricing: { ...pricing, percent: percentFor(styleRow.markupPercent, pricing.percent) },
        templateSuffix,
        themeFields,
        channelsPlan,
        shippingProfileId,
        reference,
        candidates,
        newStatus: settings?.newProductStatus, // Settings: "New products start as"
      });
      result[outcome]++;
      // Keep the companion list current: a style created (or re-created after being deleted in
      // Shopify) in this run is offered to the next styles with its NEW product ID.
      const saved = await prisma.premiumStyle.findUnique({
        where: { shop_style: { shop, style: styleRow.style } },
        select: {
          style: true,
          category: true,
          brand: true,
          shopifyProductId: true,
        },
      });
      if (saved?.shopifyProductId) {
        const i = candidates.findIndex((c) => c.style === saved.style);
        const entry = { ...saved, productId: saved.shopifyProductId };
        if (i >= 0) candidates[i] = entry;
        else candidates.push(entry);
      }
      result.items.push({
        style: styleRow.style,
        title: styleRow.title ? productTitle(styleRow) : undefined,
        outcome,
      });
    } catch (error) {
      // Keep the status (so it can be retried); show the reason in the Problem column.
      await prisma.premiumStyle.update({
        where: { shop_style: { shop, style: styleRow.style } },
        data: { lastError: `Import failed: ${error.message}`.slice(0, 1000) },
      });
      result.failed++;
      result.failedStyles.push(styleRow.style);
      result.failedItems.push({
        style: styleRow.style,
        message: String(error.message).slice(0, 300),
      });
    }
  }
  return result;
}
