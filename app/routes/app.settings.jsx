import { useState } from "react";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { encryptSecret } from "../lib/crypto.server";
import { resolvePremiumToken } from "../lib/premium-token.server";
import { testPremiumToken } from "../lib/premium.server";
import { listStockLocations, salesChannelsStatus } from "../lib/premium-import.server";
import { DEV_SHOP, setupDevThemeFields, themeFieldsStatus } from "../lib/premium-theme-fields.server";
import { calculatePrice, DEFAULT_PERCENT } from "../lib/premium-pricing";
import { runPremiumSync } from "../lib/premium-sync.server";

const MAX_PERCENT = 1000;
const TEMPLATE_PATTERN = /^[a-z0-9_-]*$/;

// Where the token comes from, in words. Never includes the token itself.
function describeTokenSource(settings) {
  try {
    const { source } = resolvePremiumToken(settings);
    return {
      source,
      problem: null,
      label: {
        settings: "A token is saved here (encrypted).",
        env: "No token saved here: using PREMIUM_TOKEN from the .env file.",
        none: "No token anywhere: Premium returns public RRP prices (incl. GST).",
      }[source],
    };
  } catch (error) {
    return { source: "error", problem: error.message, label: "The saved token can't be read." };
  }
}

// LOADER = GET handler: current settings, token source (not the token!) and locations
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const settings = await prisma.premiumSettings.findUnique({ where: { shop: session.shop } });
  const { primary, locations } = await listStockLocations(admin);
  // Read-only: are the tees-polos theme fields available in this store?
  const themeFields = await themeFieldsStatus(admin);
  // Read-only: which Trends-style sales channels new products will be added to
  let channels;
  try {
    channels = await salesChannelsStatus(admin);
  } catch (error) {
    channels = { found: [], missing: [], error: error.message };
  }

  return {
    channels,
    token: describeTokenSource(settings),
    pricingPercent: settings?.pricingPercent ?? DEFAULT_PERCENT,
    locationId: settings?.locationId ?? "",
    templateSuffix: settings?.templateSuffix ?? "",
    primary,
    locations,
    themeFields,
    isDevStore: session.shop === DEV_SHOP,
  };
};

// ACTION = POST handler. Four forms post here; a hidden "intent" field says which.
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = form.get("intent");

  if (intent === "saveToken") {
    const token = String(form.get("token") ?? "").trim();
    if (!token) return { ok: false, message: "Paste the token first." };
    if (/\s/.test(token)) return { ok: false, message: "The token can't contain spaces. Copy it again." };

    // Only save a token Premium actually accepts (read-only check).
    const test = await testPremiumToken(token);
    if (!test.ok) return { ok: false, message: `Not saved. ${test.message}` };

    try {
      const encryptedToken = encryptSecret(token);
      await prisma.premiumSettings.upsert({
        where: { shop },
        create: { shop, encryptedToken },
        update: { encryptedToken },
      });
    } catch (error) {
      return { ok: false, message: `Not saved: ${error.message}` };
    }
    return { ok: true, message: `Token saved (encrypted). ${test.message}` };
  }

  if (intent === "testToken") {
    const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
    let resolved;
    try {
      resolved = resolvePremiumToken(settings);
    } catch (error) {
      return { ok: false, message: error.message };
    }
    const test = await testPremiumToken(resolved.token);
    const where = { settings: "saved token", env: ".env token", none: "no token" }[resolved.source];
    return { ok: test.ok, message: `Tested the ${where}: ${test.message}` };
  }

  if (intent === "setupThemeFields") {
    // DEV STORE ONLY — setupDevThemeFields itself also refuses any other store.
    if (shop !== DEV_SHOP) return { ok: false, message: "This setup only runs on the dev store." };
    try {
      const report = await setupDevThemeFields(admin, shop);
      const created = report.filter((r) => r.status === "created").length;
      const odd = report.filter((r) => r.status.startsWith("DIFFERENT"));
      return {
        ok: odd.length === 0,
        message:
          `Theme fields: ${created} created, ${report.length - created - odd.length} already there` +
          (odd.length ? ` · different type, left alone: ${odd.map((r) => r.name).join(", ")}` : ""),
      };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  }

  if (intent === "removeToken") {
    await prisma.premiumSettings.updateMany({ where: { shop }, data: { encryptedToken: null } });
    return { ok: true, message: "Saved token removed. The app now uses PREMIUM_TOKEN from .env (if set)." };
  }

  if (intent === "saveSettings") {
    const percent = Number(form.get("pricingPercent"));
    if (!Number.isFinite(percent) || percent < 0 || percent > MAX_PERCENT) {
      return { ok: false, message: `Markup must be a number from 0 to ${MAX_PERCENT}.` };
    }

    // Only an existing, active location (or "" = the store's primary location).
    const locationId = String(form.get("locationId") ?? "");
    if (locationId) {
      const { locations } = await listStockLocations(admin);
      if (!locations.some((l) => l.id === locationId)) {
        return { ok: false, message: "That location doesn't exist or isn't active. Pick another one." };
      }
    }

    const templateSuffix = String(form.get("templateSuffix") ?? "").trim().toLowerCase();
    if (!TEMPLATE_PATTERN.test(templateSuffix)) {
      return { ok: false, message: "Template name: use only letters, numbers, - and _ (e.g. premium-apparel)." };
    }

    const data = {
      pricingRule: "markup", // decided: sell price = cost + markup %
      pricingPercent: Math.round(percent * 100) / 100,
      locationId: locationId || null,
      templateSuffix: templateSuffix || null,
    };
    const before = await prisma.premiumSettings.findUnique({ where: { shop } });
    await prisma.premiumSettings.upsert({ where: { shop }, create: { shop, ...data }, update: data });

    // Markup changed → reprice every imported product in Shopify straight away (Farhan,
    // 27 Nov 2026: no extra Import/Full check click). Uses the sync's repriceAll mode.
    const oldPercent = before?.pricingPercent ?? DEFAULT_PERCENT;
    const oldRule = before?.pricingRule ?? "markup";
    if (oldPercent === data.pricingPercent && oldRule === data.pricingRule) {
      return { ok: true, message: "Settings saved. The markup didn't change, so prices were left as they are." };
    }
    const sync = await runPremiumSync(admin, shop, { repriceAll: true });
    if (!sync.ok) {
      return {
        ok: false,
        message: `Settings saved, but prices were not updated yet: ${sync.message} Click "Full check" on the styles page to update them.`,
      };
    }
    const repriced = sync.summary?.repriced ?? 0;
    return {
      ok: true,
      message: repriced
        ? `Settings saved. Prices updated for ${repriced} SKUs at ${data.pricingPercent}% markup.`
        : `Settings saved at ${data.pricingPercent}% markup. ${sync.message}`,
    };
  }

  return { ok: false, message: "Unknown action." };
};

// The React component = what the admin sees
export default function SettingsPage() {
  const data = useLoaderData();
  const result = useActionData();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  const busyIntent = busy ? navigation.formData?.get("intent") : null;

  // Live price preview (browser only; the same maths the import uses)
  const [percent, setPercent] = useState(String(data.pricingPercent));
  const [exampleCost, setExampleCost] = useState("7.30");
  let preview;
  try {
    preview = `$${calculatePrice(exampleCost, "markup", percent)} ex GST`;
  } catch {
    preview = "—";
  }

  return (
    <s-page heading="Premium settings">
      {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}

      <s-section heading="1. Premium token">
        <s-paragraph>{data.token.label}</s-paragraph>
        {data.token.problem && <s-banner tone="critical">{data.token.problem}</s-banner>}
        <s-paragraph>
          Paste a new token to save it. It is tested with Premium first (read-only), stored
          encrypted, and never shown again.
        </s-paragraph>
        <Form method="post" autoComplete="off">
          <input type="hidden" name="intent" value="saveToken" />
          <input type="password" name="token" placeholder="Paste Premium token" autoComplete="new-password" size={40} />{" "}
          <button type="submit" disabled={busy}>
            {busyIntent === "saveToken" ? "Testing and saving…" : "Save token"}
          </button>
        </Form>
        <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
          <Form method="post">
            <input type="hidden" name="intent" value="testToken" />
            <button type="submit" disabled={busy}>
              {busyIntent === "testToken" ? "Testing…" : "Test connection"}
            </button>
          </Form>
          {data.token.source === "settings" || data.token.source === "error" ? (
            <Form method="post">
              <input type="hidden" name="intent" value="removeToken" />
              <button type="submit" disabled={busy}>
                Remove saved token
              </button>
            </Form>
          ) : null}
        </div>
      </s-section>

      <Form method="post">
        <input type="hidden" name="intent" value="saveSettings" />

        <s-section heading="2. Pricing">
          <s-paragraph>Sell price = Premium cost (ex GST) + markup %, rounded to cents.</s-paragraph>
          <label>
            Markup %{" "}
            <input
              type="number"
              name="pricingPercent"
              min="0"
              max={MAX_PERCENT}
              step="0.01"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
              required
            />
          </label>
          <s-paragraph>
            Preview: cost $
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={exampleCost}
              onChange={(e) => setExampleCost(e.target.value)}
              style={{ width: 80 }}
              aria-label="Example cost"
            />{" "}
            → sell price <strong>{preview}</strong>
          </s-paragraph>
        </s-section>

        <s-section heading="3. Stock location">
          <s-paragraph>
            Premium stock is kept at one of your existing locations. The app never creates locations.
          </s-paragraph>
          <select name="locationId" defaultValue={data.locationId}>
            <option value="">Store&apos;s primary location ({data.primary?.name ?? "unknown"})</option>
            {data.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </s-section>

        <s-section heading="4. Product template">
          <s-paragraph>
            Optional. The theme template for Premium products: <strong>tees-polos</strong> uses
            product.tees-polos.json, like the store&apos;s other tees and polos. It is set on new
            products, and on imported products that don&apos;t have a template yet; a template
            staff chose is never changed.
          </s-paragraph>
          <input type="text" name="templateSuffix" defaultValue={data.templateSuffix} placeholder="default template" />
        </s-section>

        <s-section>
          <button type="submit" disabled={busy}>
            {busyIntent === "saveSettings" ? "Saving…" : "Save settings"}
          </button>
        </s-section>
      </Form>

      <s-section heading="Sales channels (automatic, like Trends)">
        <s-paragraph>
          New Premium products are added to:{" "}
          {data.channels.found.length ? data.channels.found.map((c) => c.label).join(", ") : "none found"}
          {data.channels.missing.length ? ` · not on this store: ${data.channels.missing.join(", ")}` : ""}
          {data.channels.error ? ` · could not read channels (${data.channels.error})` : ""}. They stay
          Draft until staff set them Active. Shipping uses the store&apos;s General profile.
        </s-paragraph>
      </s-section>

      <s-section heading="5. Theme fields (tees-polos template)">
        <s-paragraph>
          On import the app fills Specifications (Fabric, size range), Short description (Premium
          features) and each colour&apos;s photos — only where they are still empty. Status:{" "}
          {data.themeFields.ready
            ? "ready."
            : `not available in this store (missing: ${data.themeFields.missing.join(", ")}).`}
        </s-paragraph>
        {data.isDevStore && (
          <Form method="post">
            <input type="hidden" name="intent" value="setupThemeFields" />
            <s-paragraph>
              Dev store only: create the same field definitions the live store has. Safe to click
              again; existing ones are left alone.
            </s-paragraph>
            <button type="submit" disabled={busy}>
              {busyIntent === "setupThemeFields" ? "Setting up…" : "Set up theme fields (dev store)"}
            </button>
          </Form>
        )}
      </s-section>
    </s-page>
  );
}
