// Premium's photo links, cleaned before they go to Shopify. Pure functions, no API calls.
//
// Premium's real file names can contain spaces ("5000B_ 26Hero_A1.jpg",
// "GBM0012 Men's Cotton Ankle Sock 10 Pair Pack-Black.png"). Their feed then:
//   • splits a hero link at every space: ".../5000B_" + ".../26Hero_A1.jpg"
//   • leaves spaces in colour links (Shopify rejects them: "File URL is invalid")
//   • sometimes lists the bare folder ".../live2/" (no file at all → 404)
// Checked on Premium's image server (10 Dec 2026): the joined name with spaces written as %20
// opens (200); %27 for the apostrophe does NOT (404), so the apostrophe stays as it is.

const IMAGE_END = /\.(jpe?g|png|webp|gif|avif)$/i;

const splitUrl = (url) => {
  const cut = url.lastIndexOf("/");
  return { dir: url.slice(0, cut + 1), name: url.slice(cut + 1) };
};

/**
 * @param {string[]} list  photo links as Premium sends them (hero[] or colour.images[])
 * @returns {string[]} working links: pieces joined, folder links dropped, spaces → %20, no duplicates
 */
export function cleanPhotoUrls(list) {
  const out = [];
  let pending = null; // pieces of a name that was split at its spaces: { dir, parts }
  for (const raw of list ?? []) {
    const url = String(raw ?? "").trim();
    if (!url) continue;
    const { dir, name } = splitUrl(url);
    if (!name) continue; // bare folder link
    if (pending && pending.dir !== dir) pending = null;
    if (!IMAGE_END.test(name.split("?")[0])) {
      // not a file name on its own: the start of a name that continues in the next link
      pending = pending ? { dir, parts: [...pending.parts, name] } : { dir, parts: [name] };
      continue;
    }
    const full = pending ? dir + [...pending.parts, name].join(" ") : url;
    pending = null;
    out.push(full.replace(/ /g, "%20"));
  }
  return [...new Set(out)];
}

/**
 * Start of the photo name that is safe for Shopify's Files search (`filename:<prefix>*`):
 * the name up to the first space, apostrophe or other odd character, lower case.
 * Normal names are searched in full, as before ("101cvc_101cvcbl_a1").
 * "…/5000B_%2026Hero_A1.jpg" → "5000b_"   "…/GBM0012%20Men's….png" → "gbm0012"
 */
export function photoSearchPrefix(url) {
  let last = String(url ?? "").split("?")[0].split("#")[0].split("/").pop() || "";
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep it as it is
  }
  return last.replace(/\.[a-z0-9]+$/i, "").match(/^[A-Za-z0-9_-]*/)[0].toLowerCase();
}

/**
 * Photo name without folders, query or extension, in a form that can be compared with the
 * name Shopify gives the uploaded file: lower case, %20 decoded, apostrophes dropped, and any
 * run of other non-letters/digits written as "_" (Shopify replaces spaces in file names).
 * "…/5000B_%2026Hero_A1.jpg" → "5000b_26hero_a1"
 */
export function photoStem(url) {
  let last = String(url ?? "").split("?")[0].split("#")[0].split("/").pop() || "";
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep it as it is
  }
  return last
    .replace(/\.[a-z0-9]+$/i, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}
