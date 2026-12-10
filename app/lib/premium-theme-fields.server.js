// Shopify side of the "tees-polos" theme fields.
//
//  • setupDevThemeFields(admin, shop) — creates the field definitions the live tees-polos
//    template needs, with the SAME types as the live store (read 27 Nov 2026, see CLAUDE.md).
//    DEV STORE ONLY: it refuses to run anywhere else. On the live store these definitions
//    already exist and must never be created or changed by this app.
//  • themeFieldsStatus(admin) — read-only: which of the fields the app fills exist here.
//  • fillThemeFields(admin, { productId, raw, status }) — fills, like the live AS Colour
//    products, without overwriting staff edits:
//      - Specifications: only if empty, or if it points at the app's own premium-<style> entry
//      - Top line (paper_quality) and Short description: only if empty
//      - Variant photos: each colour's photos on the FIRST size of that colour, only if empty.
//        The photos are uploaded as Files (not product gallery media) and reused by file
//        name, so a second import never uploads them again. Needs the write_files scope.
//    Uses metaobjectUpsert + metafieldsSet (they never remove other fields).
//
// No database import here on purpose, so a maintenance script can use this file too.
import {
  FIELD,
  SPEC_TYPE,
  SPEC_HANDLE_PREFIX,
  specHandle,
  specificationFields,
  featuresRichText,
  paperQualityText,
  colourPhotos,
  matchFiles,
} from "./premium-theme-fields.js";
import { photoSearchPrefix } from "./premium-photos.js";

export const DEV_SHOP = "repro-premium-apparel-dev.myshopify.com";
const BRANDING_TYPE = "branding_options";

async function gql(admin, query, variables = {}) {
  let json;
  try {
    const response = await admin.graphql(query, { variables });
    json = await response.json();
  } catch (error) {
    const details = error?.body?.errors?.graphQLErrors?.map((e) => e.message).join("; ");
    throw new Error(`Shopify request failed: ${details || error.message}`);
  }
  if (json.errors?.length) throw new Error(`Shopify request failed: ${json.errors.map((e) => e.message).join("; ")}`);
  return json.data;
}

function throwUserErrors(what, userErrors) {
  if (userErrors?.length) {
    throw new Error(`${what}: ${userErrors.map((e) => `${(e.field || []).join(".")} ${e.message}`.trim()).join("; ")}`);
  }
}

// ---------- dev-store setup (T2) ----------

// Live "Specifications" and "Branding options" metaobject types (fields, publishable, translatable).
const METAOBJECT_TYPES = [
  {
    type: SPEC_TYPE,
    name: "Specifications",
    displayNameKey: "size",
    fieldDefinitions: [
      { key: "size", name: "Size", type: "single_line_text_field" },
      { key: "paper_stock", name: "Paper Stock", type: "single_line_text_field" },
      { key: "minimum_order", name: "Minimum Order", type: "single_line_text_field" },
      { key: "credentials", name: "Credentials", type: "list.file_reference" },
      { key: "logo", name: "Logo", type: "list.file_reference" },
      { key: "turnaround", name: "Turnaround", type: "single_line_text_field" },
    ],
  },
  {
    type: BRANDING_TYPE,
    name: "Branding options",
    displayNameKey: "first_option_label",
    fieldDefinitions: [
      { key: "first_option_label", name: "First option Label", type: "single_line_text_field" },
      { key: "first_option_icon", name: "First option Icon", type: "file_reference", validations: [{ name: "file_type_options", value: '["Image"]' }] },
      { key: "second_option_label", name: "Second option Label", type: "single_line_text_field" },
      { key: "second_option_icon", name: "Second option Icon", type: "file_reference", validations: [{ name: "file_type_options", value: '["Image"]' }] },
    ],
  },
];

// Live product / variant metafield definitions used by the tees-polos template.
// `refType` = the metaobject type a mixed_reference points at (its id is filled in at runtime).
const METAFIELD_DEFINITIONS = [
  { ownerType: "PRODUCT", key: "specifications", name: "Specifications", type: "mixed_reference", refType: SPEC_TYPE },
  { ownerType: "PRODUCT", key: "short_description", name: "Short Description", type: "rich_text_field" },
  { ownerType: "PRODUCT", key: "paper_quality", name: "Paper quality", type: "single_line_text_field" },
  { ownerType: "PRODUCT", key: "size_guide", name: "Size Guide", type: "file_reference", validations: [{ name: "file_type_options", value: '["Image"]' }] },
  { ownerType: "PRODUCT", key: "companion_styles", name: "Companion Styles", type: "list.product_reference" },
  { ownerType: "PRODUCT", key: "shipping_and_returns", name: "Shipping and Returns", type: "rich_text_field" },
  { ownerType: "PRODUCT", key: "branding_options", name: "Branding options", type: "mixed_reference", refType: BRANDING_TYPE },
  { ownerType: "PRODUCT", key: "logo_placement", name: "Logo placement", type: "list.variant_reference" },
  { ownerType: "PRODUCT", key: "embroidery_logo_placement", name: "Embroidery logo placement", type: "list.variant_reference", storefront: "NONE" },
  { ownerType: "PRODUCTVARIANT", key: "variant_images", name: "Variant Media", type: "list.file_reference" },
  { ownerType: "PRODUCTVARIANT", key: "short_description", name: "Short Description", type: "single_line_text_field" },
];

async function metaobjectDefinitionByType(admin, type) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumMetaobjectDef($type: String!) {
      metaobjectDefinitionByType(type: $type) { id type capabilities { publishable { enabled } } }
    }`,
    { type },
  );
  return data.metaobjectDefinitionByType;
}

async function metafieldDefinition(admin, ownerType, namespace, key) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumFieldDef($ownerType: MetafieldOwnerType!, $namespace: String!, $key: String!) {
      metafieldDefinitions(first: 1, ownerType: $ownerType, namespace: $namespace, key: $key) {
        nodes { id type { name } }
      }
    }`,
    { ownerType, namespace, key },
  );
  return data.metafieldDefinitions.nodes[0] ?? null;
}

/**
 * Creates the missing definitions on the DEV store. Returns a report:
 * [{ name, status: "created" | "already there" | "DIFFERENT TYPE (left alone)" }]
 */
export async function setupDevThemeFields(admin, shop) {
  if (shop !== DEV_SHOP) {
    throw new Error(`Theme field setup only runs on the dev store (${DEV_SHOP}). It never changes the live store.`);
  }
  const report = [];
  const metaobjectIds = {};

  for (const def of METAOBJECT_TYPES) {
    const existing = await metaobjectDefinitionByType(admin, def.type);
    if (existing) {
      metaobjectIds[def.type] = existing.id;
      report.push({ name: `metaobject type "${def.type}"`, status: "already there" });
      continue;
    }
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumCreateMetaobjectDef($definition: MetaobjectDefinitionCreateInput!) {
        metaobjectDefinitionCreate(definition: $definition) {
          metaobjectDefinition { id }
          userErrors { field message }
        }
      }`,
      {
        definition: {
          ...def,
          access: { storefront: "PUBLIC_READ" },
          capabilities: { publishable: { enabled: true }, translatable: { enabled: true } },
        },
      },
    );
    throwUserErrors(`Could not create metaobject type ${def.type}`, data.metaobjectDefinitionCreate.userErrors);
    metaobjectIds[def.type] = data.metaobjectDefinitionCreate.metaobjectDefinition.id;
    report.push({ name: `metaobject type "${def.type}"`, status: "created" });
  }

  for (const def of METAFIELD_DEFINITIONS) {
    const label = `${def.ownerType === "PRODUCT" ? "product" : "variant"} custom.${def.key}`;
    const existing = await metafieldDefinition(admin, def.ownerType, "custom", def.key);
    if (existing) {
      report.push({ name: label, status: existing.type?.name === def.type ? "already there" : `DIFFERENT TYPE ${existing.type?.name} (left alone)` });
      continue;
    }
    const validations = [...(def.validations ?? [])];
    if (def.refType) validations.push({ name: "metaobject_definition_ids", value: JSON.stringify([metaobjectIds[def.refType]]) });
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumCreateFieldDef($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition { id }
          userErrors { field message }
        }
      }`,
      {
        definition: {
          name: def.name,
          namespace: "custom",
          key: def.key,
          type: def.type,
          ownerType: def.ownerType,
          access: { storefront: def.storefront ?? "PUBLIC_READ" },
          ...(validations.length ? { validations } : {}),
        },
      },
    );
    throwUserErrors(`Could not create ${label}`, data.metafieldDefinitionCreate.userErrors);
    report.push({ name: label, status: "created" });
  }
  return report;
}

// ---------- filling values (T3) ----------

/**
 * Read-only: can this store take the fields the app fills? Call once per import run.
 * Returns { ready, missing: [...], specPublishable }.
 */
export async function themeFieldsStatus(admin) {
  const missing = [];
  const spec = await metaobjectDefinitionByType(admin, SPEC_TYPE);
  if (!spec) missing.push(`metaobject type ${SPEC_TYPE}`);
  for (const [owner, field] of [
    ["PRODUCT", FIELD.specifications],
    ["PRODUCT", FIELD.shortDescription],
    ["PRODUCT", FIELD.paperQuality],
    ["PRODUCTVARIANT", FIELD.variantImages],
  ]) {
    const def = await metafieldDefinition(admin, owner, field.namespace, field.key);
    if (!def || def.type?.name !== field.type) missing.push(`${field.namespace}.${field.key} (${field.type})`);
  }
  return { ready: missing.length === 0, missing, specPublishable: Boolean(spec?.capabilities?.publishable?.enabled) };
}

async function setMetafields(admin, metafields) {
  for (let i = 0; i < metafields.length; i += 25) {
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumSetFields($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      { metafields: metafields.slice(i, i + 25) },
    );
    throwUserErrors("Could not save theme fields", data.metafieldsSet.userErrors);
  }
}

// Finds Shopify Files already uploaded for these Premium photo URLs (by file name).
async function findFiles(admin, urls) {
  const found = new Map();
  // Search by the safe start of each name (names with spaces are matched exactly afterwards)
  const names = [...new Set(urls.map(photoSearchPrefix).filter(Boolean))];
  for (let i = 0; i < names.length; i += 20) {
    // "_*" also finds names Shopify made unique, e.g. 101CVC_101CVCBL_A1_3f2a.jpg
    const query = names
      .slice(i, i + 20)
      .map((n) => `filename:${n}* `)
      .join(" OR ");
    const data = await gql(
      admin,
      `#graphql
      query PremiumFindFiles($query: String!) {
        files(first: 250, query: $query) { nodes { ... on MediaImage { id image { url } } } }
      }`,
      { query: `media_type:IMAGE AND (${query})` },
    );
    const files = data.files.nodes.filter((f) => f?.id).map((f) => ({ id: f.id, url: f.image?.url ?? null }));
    for (const [url, id] of matchFiles(urls, files)) found.set(url, id);
  }
  return found;
}

// Does Premium's image server have this photo? Only a clear "not found" (404/410) counts as
// missing; a slow or failed check lets Shopify try anyway. HEAD = ask without downloading.
// (Premium's image server, not Premium's API: no token, nothing written.)
async function photoExists(url) {
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10000) });
    return res.status !== 404 && res.status !== 410;
  } catch {
    return true;
  }
}

// Uploads Premium photos to Shopify Files (NOT to the product gallery). Returns url → file id.
async function createFiles(admin, items) {
  const created = new Map();
  for (let i = 0; i < items.length; i += 100) {
    const batch = items.slice(i, i + 100);
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumCreateFiles($files: [FileCreateInput!]!) {
        fileCreate(files: $files) {
          files { id }
          userErrors { field message }
        }
      }`,
      { files: batch.map((it) => ({ originalSource: it.url, contentType: "IMAGE", alt: it.alt })) },
    );
    throwUserErrors("Could not upload colour photos", data.fileCreate.userErrors);
    // fileCreate returns the files in the same order as the input
    data.fileCreate.files.forEach((f, n) => f?.id && created.set(batch[n].url, f.id));
  }
  return created;
}

/**
 * Fills the app-owned theme fields for one product (AS Colour benchmark).
 * @returns {Promise<{ specifications: string, paperQuality: string, shortDescription: string, variantImages: number, filesUploaded: number }>}
 */
export async function fillThemeFields(admin, { productId, raw, status, refresh = false }) {
  if (!status?.ready) {
    return { specifications: "skipped", paperQuality: "skipped", shortDescription: "skipped", variantImages: 0, filesUploaded: 0 };
  }

  const data = await gql(
    admin,
    `#graphql
    query PremiumThemeFieldState($id: ID!) {
      product(id: $id) {
        title
        specifications: metafield(namespace: "custom", key: "specifications") {
          reference { ... on Metaobject { id handle type } }
        }
        shortDescription: metafield(namespace: "custom", key: "short_description") { value }
        paperQuality: metafield(namespace: "custom", key: "paper_quality") { value }
        variants(first: 250) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            sku
            premiumSku: metafield(namespace: "premium", key: "sku") { value }
            variantImages: metafield(namespace: "custom", key: "variant_images") { value }
          }
        }
      }
    }`,
    { id: productId },
  );
  const product = data.product;
  if (!product) throw new Error(`Product ${productId} not found for theme fields`);
  // More than 250 variants (5000, 1717): read the rest, 250 per page
  let page = product.variants.pageInfo;
  while (page.hasNextPage) {
    const more = await gql(
      admin,
      `#graphql
      query PremiumThemeFieldVariants($id: ID!, $after: String) {
        product(id: $id) {
          variants(first: 250, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              sku
              premiumSku: metafield(namespace: "premium", key: "sku") { value }
              variantImages: metafield(namespace: "custom", key: "variant_images") { value }
            }
          }
        }
      }`,
      { id: productId, after: page.endCursor },
    );
    product.variants.nodes.push(...more.product.variants.nodes);
    page = more.product.variants.pageInfo;
  }

  const result = { specifications: "kept (set by staff)", paperQuality: "kept", shortDescription: "kept", variantImages: 0, filesUploaded: 0 };
  const metafields = [];

  // 1. Specifications (our own premium-<style> entry; never touch an entry staff chose)
  const ref = product.specifications?.reference;
  const ours = !ref || (ref.type === SPEC_TYPE && ref.handle?.startsWith(SPEC_HANDLE_PREFIX));
  const fields = specificationFields(raw);
  if (ours && fields.length) {
    const upsert = await gql(
      admin,
      `#graphql
      mutation PremiumSpecUpsert($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
        metaobjectUpsert(handle: $handle, metaobject: $metaobject) {
          metaobject { id }
          userErrors { field message }
        }
      }`,
      {
        handle: { type: SPEC_TYPE, handle: specHandle(raw.style) },
        metaobject: {
          fields,
          ...(status.specPublishable ? { capabilities: { publishable: { status: "ACTIVE" } } } : {}),
        },
      },
    );
    throwUserErrors("Could not save Specifications", upsert.metaobjectUpsert.userErrors);
    const metaobjectId = upsert.metaobjectUpsert.metaobject.id;
    if (!ref || ref.id !== metaobjectId) {
      metafields.push({ ownerId: productId, ...FIELD.specifications, value: metaobjectId });
      result.specifications = "created";
    } else {
      result.specifications = "updated";
    }
  }

  // 2. Short description (when empty; with refresh = like Trends, always from Premium)
  if (refresh || !product.shortDescription?.value) {
    const richText = featuresRichText(raw);
    if (richText) {
      metafields.push({ ownerId: productId, ...FIELD.shortDescription, value: richText });
      result.shortDescription = "set";
    } else {
      result.shortDescription = "none from Premium";
    }
  }

  // 3. Top line, like AS Colour's "180gsm, 100% combed cotton." (only if empty)
  if (refresh || !product.paperQuality?.value) {
    const text = paperQualityText(raw);
    if (text) {
      metafields.push({ ownerId: productId, ...FIELD.paperQuality, value: text });
      result.paperQuality = "set";
    } else {
      result.paperQuality = "none from Premium";
    }
  }

  // 4. Variant photos: each colour's photos on the FIRST size of that colour (like live),
  //    only where that variant has none yet. Photos are Files, never product gallery media.
  // Since F1 every variant's SKU is the style code; Premium's SKU is in the hidden premium.sku
  // field (older products still have Premium's SKU as their SKU, hence the fallback).
  const variantBySku = new Map(product.variants.nodes.map((v) => [v.premiumSku?.value || v.sku, v]));
  const todo = colourPhotos(raw).filter((c) => {
    const v = variantBySku.get(c.firstSku);
    return v && !v.variantImages?.value;
  });
  if (todo.length) {
    const allUrls = todo.flatMap((c) => c.urls);
    const fileIds = await findFiles(admin, allUrls);
    const missing = [];
    for (const c of todo) {
      for (const url of c.urls) {
        if (!fileIds.has(url)) missing.push({ url, alt: `${product.title} – ${c.colour}` });
      }
    }
    // Photos Premium lists but its image server doesn't have (e.g. GBM0012's white single)
    // are left out instead of becoming broken files in Shopify.
    const exists = await Promise.all(missing.map((m) => photoExists(m.url)));
    const upload = missing.filter((_, n) => exists[n]);
    result.photosMissingAtPremium = missing.length - upload.length;
    if (upload.length) {
      for (const [url, id] of await createFiles(admin, upload)) fileIds.set(url, id);
      result.filesUploaded = upload.length;
    }
    for (const c of todo) {
      const ids = c.urls.map((u) => fileIds.get(u)).filter(Boolean);
      if (!ids.length) continue;
      metafields.push({ ownerId: variantBySku.get(c.firstSku).id, ...FIELD.variantImages, value: JSON.stringify(ids) });
      result.variantImages++;
    }
  }

  if (metafields.length) await setMetafields(admin, metafields);
  return result;
}
