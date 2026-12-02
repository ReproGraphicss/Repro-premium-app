// F2 (1 Dec 2026): Shopify side of the extra product-page content.
//
//  • Branding like AS Colour 5001: Premium products point to EXACTLY the same items as the
//    reference product (default: the live AS Colour Mens Staple T-Shirts) — the "Print"
//    branding options, its print/embroidery logo placement variants (on the shared
//    "Logo placement - print" product) and its Shipping & Returns text. Staff keep managing
//    branding in one place: change a placement price once and every product follows.
//  • Size guide: Premium's size chart drawn as an SVG (premium-extras.js), uploaded once per
//    chart version (the file name has a short hash of the content) and reused after that.
//  • Companion styles: up to 4 other Premium styles from the same category.
//
// Like Trends (decision A1) these are set again on every import, so products follow the
// reference product and Premium's data. Only VALUES are written — never field definitions
// (on the live store those already exist). No database import here (scripts can use it).
import { createHash } from "node:crypto";
import { DEFAULT_BRANDING_REFERENCE, parseSizeChart, sizeChartSvg } from "./premium-extras.js";

export { DEFAULT_BRANDING_REFERENCE }; // AS Colour 5001 on live
// Fields copied from the reference product, exactly as they are (same type, same value)
export const REFERENCE_FIELDS = [
  "branding_options",
  "logo_placement",
  "print_logo_placement",
  "embroidery_logo_placement",
  "shipping_and_returns",
];

async function gql(admin, query, variables = {}) {
  let json;
  try {
    json = await (await admin.graphql(query, { variables })).json();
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

// Read-only: the reference product's branding fields. Call once per import run.
// Returns { found, title, handle, fields: [{ key, type, value }], summary }.
export async function readBrandingReference(admin, handle = DEFAULT_BRANDING_REFERENCE) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumBrandingReference($identifier: ProductIdentifierInput!) {
      productByIdentifier(identifier: $identifier) {
        title
        handle
        metafields(first: 50, namespace: "custom") { nodes { key type value } }
      }
    }`,
    { identifier: { handle } },
  );
  const product = data.productByIdentifier;
  if (!product) return { found: false, handle, fields: [], summary: `Product "${handle}" not found in this store` };
  const fields = product.metafields.nodes.filter((m) => REFERENCE_FIELDS.includes(m.key) && m.value);
  const count = (key) => {
    const f = fields.find((x) => x.key === key);
    try {
      return f ? JSON.parse(f.value).length : 0;
    } catch {
      return 0;
    }
  };
  const parts = [];
  if (fields.some((f) => f.key === "branding_options")) parts.push("branding options");
  const print = count("print_logo_placement") || count("logo_placement");
  if (print) parts.push(`${print} print positions`);
  if (count("embroidery_logo_placement")) parts.push(`${count("embroidery_logo_placement")} embroidery positions`);
  if (fields.some((f) => f.key === "shipping_and_returns")) parts.push("Shipping & Returns");
  return {
    found: true,
    title: product.title,
    handle: product.handle,
    fields,
    summary: parts.length ? parts.join(" · ") : "found, but it has no branding fields filled in",
  };
}

async function setMetafields(admin, metafields) {
  for (let i = 0; i < metafields.length; i += 25) {
    const data = await gql(
      admin,
      `#graphql
      mutation PremiumSetExtras($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      { metafields: metafields.slice(i, i + 25) },
    );
    throwUserErrors("Could not save branding / size guide / companions", data.metafieldsSet.userErrors);
  }
}

// Finds an uploaded file by its exact start of name (Shopify may add a suffix to make it unique)
async function findFileByName(admin, name) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumFindFile($query: String!) {
      files(first: 5, query: $query) { nodes { ... on MediaImage { id image { url } } } }
    }`,
    { query: `filename:${name.replace(/\.svg$/, "")}*` },
  );
  return data.files.nodes.find((f) => f?.id)?.id ?? null;
}

// Uploads an SVG to Shopify Files (staged upload → fileCreate). Returns the file id.
async function uploadSvg(admin, filename, svg, alt) {
  const bytes = Buffer.from(svg, "utf8");
  const staged = await gql(
    admin,
    `#graphql
    mutation PremiumStageSvg($input: [StagedUploadInput!]!) {
      stagedUploadsCreate(input: $input) {
        stagedTargets { url resourceUrl parameters { name value } }
        userErrors { field message }
      }
    }`,
    { input: [{ filename, mimeType: "image/svg+xml", resource: "IMAGE", httpMethod: "POST", fileSize: String(bytes.length) }] },
  );
  throwUserErrors("Could not prepare the size guide upload", staged.stagedUploadsCreate.userErrors);
  const target = staged.stagedUploadsCreate.stagedTargets[0];
  const form = new FormData();
  for (const p of target.parameters) form.append(p.name, p.value);
  form.append("file", new Blob([bytes], { type: "image/svg+xml" }), filename);
  const upload = await fetch(target.url, { method: "POST", body: form });
  if (!upload.ok) throw new Error(`Size guide upload failed (HTTP ${upload.status})`);

  const created = await gql(
    admin,
    `#graphql
    mutation PremiumCreateSvg($files: [FileCreateInput!]!) {
      fileCreate(files: $files) { files { id } userErrors { field message } }
    }`,
    { files: [{ originalSource: target.resourceUrl, contentType: "IMAGE", alt }] },
  );
  throwUserErrors("Could not save the size guide image", created.fileCreate.userErrors);
  return created.fileCreate.files[0].id;
}

// The size guide file for a style: reused when the same chart was uploaded before.
// Returns the file id, or null when Premium has no size chart for this style.
export async function sizeGuideFile(admin, { style, title, raw }) {
  const chart = parseSizeChart(raw?.size_chart);
  const svg = chart ? sizeChartSvg({ title, style, chart }) : null;
  if (!svg) return null;
  const hash = createHash("sha256").update(svg).digest("hex").slice(0, 8);
  const filename = `premium-size-guide-${String(style).toLowerCase()}-${hash}.svg`;
  return (await findFileByName(admin, filename)) ?? (await uploadSvg(admin, filename, svg, `Size guide – ${title}`));
}

// ---------- DEV STORE ONLY: a copy of the live branding items, for testing ----------
// The live store already has the "Print" branding options, the "Logo placement - print" product
// (handle logo-placement) and AS Colour 5001 with its branding fields (read 1 Dec 2026).
// The dev store has none of them, so this creates look-alikes. Refuses any other store.
// Skips what already exists, so it is safe to run again.
const DEV_PLACEMENTS = [
  ["Front Small Logo", "5.00", true],
  ["Front Big Logo", "10.00", false],
  ["Back Big Logo", "10.00", false],
  ["Left Sleeve Logo", "3.00", true],
  ["Right Sleeve Logo", "3.00", true],
  ["Back Bottom Logo", "7.00", false],
]; // [name, price, also offered for embroidery] — the same as live
const DEV_SHIPPING_AND_RETURNS = JSON.stringify({
  type: "root",
  children: [
    { type: "paragraph", children: [{ type: "text", value: "Shipping: ", bold: true }, { type: "text", value: "We deliver throughout New Zealand. Shipping costs depend on your location, order size and delivery method, and are shown at checkout or on your quote." }] },
    { type: "paragraph", children: [{ type: "text", value: "Production: ", bold: true }, { type: "text", value: "Branded orders go into production once payment, final artwork and your proof approval are confirmed." }] },
    { type: "paragraph", children: [{ type: "text", value: "Returns: ", bold: true }, { type: "text", value: "Printed, embroidered and other custom items are made for you, so they can't be returned for a change of mind." }] },
  ],
});

async function productIdByHandle(admin, handle) {
  const data = await gql(
    admin,
    `#graphql
    query PremiumDevProduct($identifier: ProductIdentifierInput!) {
      productByIdentifier(identifier: $identifier) { id variants(first: 20) { nodes { id title } } }
    }`,
    { identifier: { handle } },
  );
  return data.productByIdentifier;
}

async function devProductSet(admin, input) {
  const data = await gql(
    admin,
    `#graphql
    mutation PremiumDevProductSet($input: ProductSetInput!) {
      productSet(input: $input, synchronous: true) {
        product { id variants(first: 20) { nodes { id title } } }
        userErrors { field message }
      }
    }`,
    { input },
  );
  throwUserErrors("Could not create the dev test product", data.productSet.userErrors);
  return data.productSet.product;
}

export async function setupDevBrandingReference(admin, shop, devShop) {
  if (!devShop || shop !== devShop) throw new Error("The branding test copy is only created on the dev store.");
  const report = [];

  // 1. "Print" branding options (Print / Embroidery), like the live metaobject
  const upsert = await gql(
    admin,
    `#graphql
    mutation PremiumDevBranding($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
      metaobjectUpsert(handle: $handle, metaobject: $metaobject) { metaobject { id } userErrors { field message } }
    }`,
    {
      handle: { type: "branding_options", handle: "print" },
      metaobject: {
        fields: [
          { key: "first_option_label", value: "Print" },
          { key: "second_option_label", value: "Embroidery" },
        ],
      },
    },
  );
  throwUserErrors("Could not create the Print branding options", upsert.metaobjectUpsert.userErrors);
  const brandingId = upsert.metaobjectUpsert.metaobject.id;
  report.push("branding options Print / Embroidery: ready");

  // 2. "Logo placement - print" (handle logo-placement) with the same 6 positions and prices
  let placement = await productIdByHandle(admin, "logo-placement");
  if (!placement) {
    placement = await devProductSet(admin, {
      title: "Logo placement - print",
      handle: "logo-placement",
      status: "ACTIVE",
      productOptions: [{ name: "Placement", values: DEV_PLACEMENTS.map(([name]) => ({ name })) }],
      variants: DEV_PLACEMENTS.map(([name, price]) => ({
        optionValues: [{ optionName: "Placement", name }],
        price,
        inventoryItem: { tracked: false },
      })),
    });
    report.push("product Logo placement - print (6 positions): created");
  } else {
    report.push("product Logo placement - print: already there");
  }
  const variantId = (name) => placement.variants.nodes.find((v) => v.title === name)?.id;
  const printIds = DEV_PLACEMENTS.map(([name]) => variantId(name)).filter(Boolean);
  const embroideryIds = DEV_PLACEMENTS.filter(([, , emb]) => emb).map(([name]) => variantId(name)).filter(Boolean);

  // 3. The reference product (same handle as AS Colour 5001 on live), DRAFT, with its fields
  let reference = await productIdByHandle(admin, DEFAULT_BRANDING_REFERENCE);
  if (!reference) {
    reference = await devProductSet(admin, {
      title: "AS Colour Mens Staple T-Shirts (dev reference)",
      handle: DEFAULT_BRANDING_REFERENCE,
      status: "DRAFT",
      productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
      variants: [{ optionValues: [{ optionName: "Title", name: "Default Title" }], price: "0.00" }],
    });
    report.push("reference product (draft): created");
  } else {
    report.push("reference product: already there");
  }
  await setMetafields(admin, [
    { ownerId: reference.id, namespace: "custom", key: "branding_options", type: "mixed_reference", value: brandingId },
    { ownerId: reference.id, namespace: "custom", key: "logo_placement", type: "list.variant_reference", value: JSON.stringify(printIds) },
    { ownerId: reference.id, namespace: "custom", key: "embroidery_logo_placement", type: "list.variant_reference", value: JSON.stringify(embroideryIds) },
    { ownerId: reference.id, namespace: "custom", key: "shipping_and_returns", type: "rich_text_field", value: DEV_SHIPPING_AND_RETURNS },
  ]);
  report.push(`reference fields: ${printIds.length} print, ${embroideryIds.length} embroidery positions, Shipping & Returns`);
  return report;
}

// Fills branding (from the reference), size guide and companion styles on one product.
// Returns { branding, sizeGuide, companions } for the import's notes.
export async function fillExtras(admin, { productId, style, title, raw, reference, companionIds = [] }) {
  const metafields = [];
  const result = { branding: "skipped", sizeGuide: "none from Premium", companions: 0 };

  if (reference?.found && reference.fields.length) {
    for (const f of reference.fields) metafields.push({ ownerId: productId, namespace: "custom", key: f.key, type: f.type, value: f.value });
    result.branding = "copied";
  } else if (reference) {
    result.branding = `not copied: ${reference.summary}`;
  }

  const fileId = await sizeGuideFile(admin, { style, title, raw });
  if (fileId) {
    metafields.push({ ownerId: productId, namespace: "custom", key: "size_guide", type: "file_reference", value: fileId });
    result.sizeGuide = "set";
  }

  if (metafields.length) await setMetafields(admin, metafields);

  // Companion styles are saved on their own, and only products that still exist: a product
  // deleted in Shopify (test run 2 Dec 2026: 2004CVC deleted and re-created) made the whole save
  // fail with "Value references non-existent resource", which also blocked branding/size guide.
  try {
    const existing = await existingProducts(admin, companionIds);
    if (existing.length) {
      await setMetafields(admin, [
        {
          ownerId: productId,
          namespace: "custom",
          key: "companion_styles",
          type: "list.product_reference",
          value: JSON.stringify(existing),
        },
      ]);
      result.companions = existing.length;
    }
  } catch (error) {
    result.companions = `not saved: ${error.message}`;
  }
  return result;
}

// Only the product IDs that still exist in Shopify (deleted ones are dropped).
async function existingProducts(admin, ids) {
  if (!ids.length) return [];
  const data = await gql(
    admin,
    `#graphql
    query PremiumCompanionsExist($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id } } }`,
    { ids },
  );
  const found = new Set((data.nodes ?? []).filter(Boolean).map((n) => n.id));
  return ids.filter((id) => found.has(id));
}
