// URL for the hourly timer: POST /cron/premium
// No page here, only an `action` (POST handler) — like a protected app.post("/cron") in Express.
//
// Locked with CRON_SECRET from .env. The caller must send:
//   Authorization: Bearer <CRON_SECRET>
// Wrong/missing secret → 401. GET → 405. The reply never contains secrets.
//
// No one is logged in when a timer calls, so we use the offline session Shopify saved
// when the app was installed: unauthenticated.admin(shop).
import { timingSafeEqual, createHash } from "node:crypto";
import process from "node:process";
import { unauthenticated } from "../shopify.server";
import { cronShops, runPremiumSync } from "../lib/premium-sync.server";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Compare in constant time so the secret can't be guessed from response timing.
function secretMatches(given, expected) {
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

// GET (e.g. someone opening the URL in a browser) is not allowed
export const loader = () => json({ error: "Method not allowed. Use POST." }, 405);

export const action = async ({ request }) => {
  if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);

  const expected = process.env.CRON_SECRET;
  if (!expected || expected.length < 32) {
    return json({ error: "CRON_SECRET is not set up on the server." }, 500);
  }
  const header = request.headers.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !secretMatches(given, expected)) {
    return json({ error: "Unauthorized" }, 401);
  }

  // Stores with imported products where the app is still installed (like Trends).
  // Uninstalled stores are reported as skipped, not as failures.
  const { shops, skipped } = await cronShops();

  const results = skipped.map((shop) => ({ shop, ok: true, skipped: true, message: "Skipped: app not installed" }));
  for (const shop of shops) {
    try {
      const { admin } = await unauthenticated.admin(shop);
      const result = await runPremiumSync(admin, shop);
      results.push({ shop, ok: result.ok, message: result.message });
    } catch (error) {
      // e.g. the app was uninstalled from that shop (no session)
      results.push({ shop, ok: false, message: `Could not sync: ${error.message}` });
    }
  }

  const ok = results.every((r) => r.ok);
  return json({ ok, ranAt: new Date().toISOString(), shops: results }, ok ? 200 : 207);
};
