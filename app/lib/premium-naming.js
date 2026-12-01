// How Premium products are named and labelled in Shopify (F1, 1 Dec 2026: like Trends and the
// live AS Colour product). Pure functions: no database, no API calls, so they are tested.
//
//   SKU on every variant  = the style code ("102"), like AS Colour's "SKU: 5001" on the page
//   Premium's own SKU     = hidden admin-only variant field premium.sku ("A1022AR-LS"), used
//                           by the app to match stock and prices
//   Vendor                = "Premium Apparel" (like Trends uses "TRENDS"); the real brand stays
//                           in our database (PremiumStyle.brand)
//   Handle (web address)  = title + style code, like Trends' "compadre-vacuum-bottle-126879"
//   Tags                  = "Premium Apparel", style code, category + extra sheet columns
//   Sizes                 = like Premium's website: women's "LS LM LL LXL L2XL" → "S M L XL 2XL"

export const VENDOR = "Premium Apparel";
export const PREMIUM_TAG = "Premium Apparel";
export const PREMIUM_SKU_FIELD = { namespace: "premium", key: "sku", type: "single_line_text_field" };

// Women's sizes in Premium's data start with "L" (LS = ladies small). Their website shows them
// without it. Returns Map(code → label). Keeps Premium's codes for the whole style if removing the
// "L" would make two sizes look the same (e.g. a style with both "L" and "LL").
export function sizeLabels(sizes) {
  const codes = [...new Set((sizes ?? []).map((s) => String(s ?? "").trim()).filter(Boolean))];
  const ladies = /^L(XXS|XS|S|M|L|XL|XXL|\dXL)$/;
  const labels = codes.map((code) => (ladies.test(code) ? code.slice(1) : code));
  const clash = new Set(labels).size !== labels.length;
  return new Map(codes.map((code, i) => [code, clash ? code : labels[i]]));
}

// "American Apparel Women's Fine Jersey Boxy T-Shirt" + "102"
//   → "american-apparel-womens-fine-jersey-boxy-t-shirt-102"
export function productHandle(title, style) {
  const slug = (text) =>
    String(text ?? "")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "") // é → e
      .toLowerCase()
      .replace(/['’]/g, "") // women's → womens
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const code = slug(style);
  let base = slug(title);
  if (code && (base === code || base.endsWith(`-${code}`))) base = base.slice(0, -code.length).replace(/-+$/, "");
  const handle = [base, code].filter(Boolean).join("-");
  return handle.slice(0, 250).replace(/-+$/, "") || code || "premium-product";
}

// Tags like Trends: fixed ones + every extra column of the uploaded sheet as "column: value"
// (Trends' sheet-import does the same). Shopify allows 255 characters per tag.
export function productTags({ style, category, sheetTags = [] }) {
  const tags = [PREMIUM_TAG, style, category, ...sheetTags]
    .map((t) => String(t ?? "").trim().slice(0, 255))
    .filter(Boolean);
  return [...new Set(tags)];
}
