// F3 (1 Dec 2026): the automatic jobs, like the Trends app. Pure functions (tested).
//
//   prices   every 15 min  stock + price sync (runPremiumSync)
//   catalog  every 30 min  fetch + import newly uploaded codes by themselves, then refresh the
//                          products not refreshed for 24 h (Trends' daily full refresh, done in
//                          small batches because Hostinger stops a request after 120 s and puts
//                          the app to sleep after 5 quiet minutes)

export const CATALOG_BATCH = 10; // styles per catalog run (~5 s each)
export const REFRESH_AFTER_HOURS = 24;

// Which styles the next catalog run handles: newly uploaded first (PENDING, oldest first), then
// FETCHED ones waiting for import, then imported (or removed-by-Premium) ones whose last refresh is
// older than 24 h (oldest first). styles: [{ style, status, createdAt, importedAt }]
export function pickCatalogBatch(styles, now = new Date(), limit = CATALOG_BATCH) {
  const cutoff = new Date(new Date(now).getTime() - REFRESH_AFTER_HOURS * 60 * 60 * 1000);
  const time = (d) => (d ? new Date(d).getTime() : 0);
  const pending = styles.filter((s) => s.status === "PENDING").sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const fetched = styles.filter((s) => s.status === "FETCHED").sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const stale = styles
    .filter((s) => (s.status === "IMPORTED" || s.status === "DISCONTINUED") && time(s.importedAt) < cutoff.getTime())
    .sort((a, b) => time(a.importedAt) - time(b.importedAt));
  return [...pending, ...fetched, ...stale].slice(0, limit).map((s) => s.style);
}

// "photo-name" without folders, query string or extension, lower case
const stem = (url) =>
  String(url ?? "")
    .split("?")[0]
    .split("/")
    .pop()
    .replace(/\.[a-z0-9]+$/i, "")
    .toLowerCase();

// Did Premium's gallery photos change compared to the product's current gallery?
// Shopify may add a suffix to file names ("102_hero_a1_3f2a"), so a gallery file counts as the
// same photo when its name starts with Premium's file name.
export function galleryChanged(premiumUrls, galleryUrls) {
  const wanted = [...new Set((premiumUrls ?? []).map(stem).filter(Boolean))];
  const current = (galleryUrls ?? []).map(stem).filter(Boolean);
  if (wanted.length !== current.length) return true;
  return !wanted.every((w) => current.some((c) => c === w || c.startsWith(`${w}_`)));
}
