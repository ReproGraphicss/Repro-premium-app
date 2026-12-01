import { useEffect, useRef, useState } from "react";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { encryptSecret } from "../lib/crypto.server";
import { resolvePremiumToken } from "../lib/premium-token.server";
import { testPremiumToken } from "../lib/premium.server";
import {
  listStockLocations,
  salesChannelsStatus,
} from "../lib/premium-import.server";
import {
  DEV_SHOP,
  setupDevThemeFields,
  themeFieldsStatus,
} from "../lib/premium-theme-fields.server";
import { calculatePrice, DEFAULT_PERCENT } from "../lib/premium-pricing";
import {
  readBrandingReference,
  setupDevBrandingReference,
} from "../lib/premium-extras.server";
import { DEFAULT_BRANDING_REFERENCE } from "../lib/premium-extras";
import { runPremiumSync } from "../lib/premium-sync.server";

const MAX_PERCENT = 1000;
const TEMPLATE_PATTERN = /^[a-z0-9_-]*$/;
const PRIMARY_LOCATION = "primary"; // dropdown value for "use the store's primary location"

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
    return {
      source: "error",
      problem: error.message,
      label: "The saved token can't be read.",
    };
  }
}

// LOADER = GET handler: current settings, token source (not the token!) and locations
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const settings = await prisma.premiumSettings.findUnique({
    where: { shop: session.shop },
  });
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
  // Read-only: the product whose branding Premium products copy (F2, default AS Colour 5001)
  const brandingReference =
    settings?.brandingReference || DEFAULT_BRANDING_REFERENCE;
  let branding;
  try {
    const ref = await readBrandingReference(admin, brandingReference);
    branding = {
      found: ref.found && ref.fields.length > 0,
      title: ref.title ?? null,
      summary: ref.summary,
    };
  } catch (error) {
    branding = { found: false, title: null, summary: error.message };
  }

  return {
    channels,
    brandingReference: settings?.brandingReference ?? "",
    branding,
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
    if (/\s/.test(token))
      return {
        ok: false,
        message: "The token can't contain spaces. Copy it again.",
      };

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
    const settings = await prisma.premiumSettings.findUnique({
      where: { shop },
    });
    let resolved;
    try {
      resolved = resolvePremiumToken(settings);
    } catch (error) {
      return { ok: false, message: error.message };
    }
    const test = await testPremiumToken(resolved.token);
    const where = {
      settings: "saved token",
      env: ".env token",
      none: "no token",
    }[resolved.source];
    return { ok: test.ok, message: `Tested the ${where}: ${test.message}` };
  }

  if (intent === "setupThemeFields") {
    // DEV STORE ONLY — setupDevThemeFields itself also refuses any other store.
    if (shop !== DEV_SHOP)
      return { ok: false, message: "This setup only runs on the dev store." };
    try {
      const report = await setupDevThemeFields(admin, shop);
      const created = report.filter((r) => r.status === "created").length;
      const odd = report.filter((r) => r.status.startsWith("DIFFERENT"));
      // F2: test copy of the live branding items (Print options, logo placements, reference)
      const branding = await setupDevBrandingReference(admin, shop, DEV_SHOP);
      return {
        ok: odd.length === 0,
        message:
          `Theme fields: ${created} created, ${report.length - created - odd.length} already there` +
          (odd.length
            ? ` · different type, left alone: ${odd.map((r) => r.name).join(", ")}`
            : "") +
          ` · Branding test copy: ${branding.join("; ")}`,
      };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  }

  if (intent === "removeToken") {
    await prisma.premiumSettings.updateMany({
      where: { shop },
      data: { encryptedToken: null },
    });
    return {
      ok: true,
      message:
        "Saved token removed. The app now uses PREMIUM_TOKEN from .env (if set).",
    };
  }

  if (intent === "saveSettings") {
    const percent = Number(form.get("pricingPercent"));
    if (!Number.isFinite(percent) || percent < 0 || percent > MAX_PERCENT) {
      return {
        ok: false,
        message: `Markup must be a number from 0 to ${MAX_PERCENT}.`,
      };
    }

    // Only an existing, active location, or "primary" (= the store's primary location;
    // the dropdown can't send an empty value, it would send the option's text instead).
    const rawLocation = String(form.get("locationId") ?? "");
    const locationId = rawLocation === PRIMARY_LOCATION ? "" : rawLocation;
    if (locationId) {
      const { locations } = await listStockLocations(admin);
      if (!locations.some((l) => l.id === locationId)) {
        return {
          ok: false,
          message:
            "That location doesn't exist or isn't active. Pick another one.",
        };
      }
    }

    const templateSuffix = String(form.get("templateSuffix") ?? "")
      .trim()
      .toLowerCase();
    if (!TEMPLATE_PATTERN.test(templateSuffix)) {
      return {
        ok: false,
        message:
          "Template name: use only letters, numbers, - and _ (e.g. premium-apparel).",
      };
    }

    // Branding reference: a product handle (letters, numbers, dashes). Empty = AS Colour 5001.
    const brandingReference = String(form.get("brandingReference") ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9-]{0,255}$/.test(brandingReference)) {
      return {
        ok: false,
        message:
          "Branding copied from: use the product's web address handle, e.g. ascolour-mens-staple-t-shirts.",
      };
    }

    const data = {
      pricingRule: "markup", // decided: sell price = cost + markup %
      pricingPercent: Math.round(percent * 100) / 100,
      locationId: locationId || null,
      templateSuffix: templateSuffix || null,
      brandingReference:
        brandingReference && brandingReference !== DEFAULT_BRANDING_REFERENCE
          ? brandingReference
          : null,
    };
    const before = await prisma.premiumSettings.findUnique({ where: { shop } });
    await prisma.premiumSettings.upsert({
      where: { shop },
      create: { shop, ...data },
      update: data,
    });

    // Markup changed → reprice every imported product in Shopify straight away (Farhan,
    // 27 Nov 2026: no extra Import/Full check click). Uses the sync's repriceAll mode.
    const oldPercent = before?.pricingPercent ?? DEFAULT_PERCENT;
    const oldRule = before?.pricingRule ?? "markup";
    if (oldPercent === data.pricingPercent && oldRule === data.pricingRule) {
      return {
        ok: true,
        message:
          "Settings saved. The markup didn't change, so prices were left as they are.",
      };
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

// ---------- The screen (Trends-style cards, each with a status badge) ----------

// Listen to a Polaris field's typing. React 18 doesn't fire onChange on web components,
// so we attach the browser's own "input"/"change" listeners instead.
function useFieldValue(initial) {
  const ref = useRef(null);
  const [value, setValue] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = (e) => setValue(String(e.currentTarget.value ?? ""));
    el.addEventListener("input", update);
    el.addEventListener("change", update);
    return () => {
      el.removeEventListener("input", update);
      el.removeEventListener("change", update);
    };
  }, []);
  return [ref, value];
}

const TOKEN_STATUS = {
  settings: { label: "Connected", tone: "success" },
  env: { label: "Connected (.env)", tone: "success" },
  none: { label: "Not connected", tone: "critical" },
  error: { label: "Token can't be read", tone: "critical" },
};

export default function SettingsPage() {
  const data = useLoaderData();
  const result = useActionData();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  const busyIntent = busy ? navigation.formData?.get("intent") : null;

  // Live price preview (browser only; the same maths the import uses)
  const [percentRef, percent] = useFieldValue(String(data.pricingPercent));
  const [costRef, exampleCost] = useFieldValue("7.30");
  let preview;
  try {
    preview = `$${calculatePrice(exampleCost, "markup", percent)}`;
  } catch {
    preview = "—";
  }

  const token = TOKEN_STATUS[data.token.source];
  const chosenLocation = data.locations.find((l) => l.id === data.locationId);
  const locationName =
    chosenLocation?.name ?? `${data.primary?.name ?? "unknown"} (primary)`;
  const channelsOk = !data.channels.error && data.channels.missing.length === 0;
  const status = [
    { area: "Connection", value: token.label, tone: token.tone },
    {
      area: "Pricing",
      value: `Cost + ${data.pricingPercent}% markup`,
      tone: "success",
    },
    {
      area: "Inventory",
      value: locationName,
      tone: data.locationId && !chosenLocation ? "critical" : "success",
    },
    {
      area: "Product page",
      value: data.templateSuffix || "Default template",
      tone: data.templateSuffix ? "success" : "warning",
    },
    {
      area: "Theme fields",
      value: data.themeFields.ready ? "Ready" : "Missing",
      tone: data.themeFields.ready ? "success" : "warning",
    },
    {
      area: "Branding",
      value: data.branding.found
        ? `Like ${data.branding.title}`
        : "Reference not found",
      tone: data.branding.found ? "success" : "warning",
    },
    {
      area: "Sales channels",
      value: data.channels.found.length
        ? data.channels.found.map((c) => c.label).join(", ")
        : "None found",
      tone: channelsOk ? "success" : "warning",
    },
  ];
  const ready = status.every((s) => s.tone === "success");

  return (
    <s-page heading="Settings" inlineSize="large">
      {result ? (
        <s-banner tone={result.ok ? "success" : "critical"}>
          {result.message}
        </s-banner>
      ) : null}

      {/* Setup status, like the Trends app's settings overview */}
      <s-section>
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="center"
          gap="base"
        >
          <s-heading>Setup status</s-heading>
          <s-badge tone={ready ? "success" : "warning"}>
            {ready ? "Ready" : "Check the items marked"}
          </s-badge>
        </s-stack>
        <s-grid
          gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))"
          gap="base"
        >
          {status.map((s) => (
            <s-box
              key={s.area}
              padding="base"
              border="base"
              borderRadius="base"
            >
              <s-stack gap="small-300">
                <s-stack
                  direction="inline"
                  justifyContent="space-between"
                  alignItems="center"
                >
                  <s-text color="subdued" type="strong">
                    {s.area.toUpperCase()}
                  </s-text>
                  <s-badge tone={s.tone}>
                    {s.tone === "success" ? "OK" : "Check"}
                  </s-badge>
                </s-stack>
                <s-text>{s.value}</s-text>
              </s-stack>
            </s-box>
          ))}
        </s-grid>
      </s-section>

      {/* CONNECTION */}
      <s-section>
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="center"
          gap="base"
        >
          <s-heading>Connection: Premium Apparel API</s-heading>
          <s-badge tone={token.tone}>{token.label}</s-badge>
        </s-stack>
        <s-stack gap="base">
          <s-paragraph>{data.token.label}</s-paragraph>
          {data.token.problem ? (
            <s-banner tone="critical">{data.token.problem}</s-banner>
          ) : null}
          <Form method="post" autoComplete="off">
            <input type="hidden" name="intent" value="saveToken" />
            <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="end">
              <s-password-field
                name="token"
                label="New Premium token"
                autocomplete="new-password"
                details="Tested with Premium first (read-only), stored encrypted, never shown again."
              />
              <s-button
                type="submit"
                variant="primary"
                disabled={busy}
                loading={busyIntent === "saveToken"}
              >
                Save token
              </s-button>
            </s-grid>
          </Form>
          <s-stack direction="inline" gap="small-200">
            <Form method="post">
              <input type="hidden" name="intent" value="testToken" />
              <s-button
                type="submit"
                disabled={busy}
                loading={busyIntent === "testToken"}
              >
                Test connection
              </s-button>
            </Form>
            {data.token.source === "settings" ||
            data.token.source === "error" ? (
              <Form method="post">
                <input type="hidden" name="intent" value="removeToken" />
                <s-button
                  type="submit"
                  tone="critical"
                  disabled={busy}
                  loading={busyIntent === "removeToken"}
                >
                  Remove saved token
                </s-button>
              </Form>
            ) : null}
          </s-stack>
        </s-stack>
      </s-section>

      {/* PRICING + INVENTORY + PRODUCT PAGE share one Save button */}
      <Form method="post">
        <input type="hidden" name="intent" value="saveSettings" />
        <s-stack gap="base">
          <s-section>
            <s-stack
              direction="inline"
              justifyContent="space-between"
              alignItems="center"
              gap="base"
            >
              <s-heading>Pricing</s-heading>
              <s-badge tone="success">Cost + {data.pricingPercent}%</s-badge>
            </s-stack>
            <s-stack gap="base">
              <s-paragraph color="subdued">
                Sell price = Premium cost (ex GST) + markup %, rounded to cents.
                Saving a new markup updates the price of every imported product
                in Shopify straight away.
              </s-paragraph>
              <s-grid
                gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))"
                gap="base"
                alignItems="end"
              >
                <s-number-field
                  ref={percentRef}
                  name="pricingPercent"
                  label="Markup %"
                  value={String(data.pricingPercent)}
                  min={0}
                  max={MAX_PERCENT}
                  step={0.01}
                  required
                />
                <s-number-field
                  ref={costRef}
                  label="Example cost (ex GST)"
                  value="7.30"
                  min={0.01}
                  step={0.01}
                />
                <s-box padding="small" background="subdued" borderRadius="base">
                  <s-stack gap="small-300">
                    <s-text color="subdued">Sell price (ex GST)</s-text>
                    <s-heading>{preview}</s-heading>
                  </s-stack>
                </s-box>
              </s-grid>
            </s-stack>
          </s-section>

          <s-section>
            <s-stack
              direction="inline"
              justifyContent="space-between"
              alignItems="center"
              gap="base"
            >
              <s-heading>Inventory</s-heading>
              <s-badge tone="success">Tracked · no overselling</s-badge>
            </s-stack>
            <s-stack gap="base">
              <s-paragraph color="subdued">
                Premium stock is kept at one of your existing locations, like
                Trends products. The app never creates locations.
              </s-paragraph>
              <s-select
                name="locationId"
                label="Stock location"
                value={data.locationId || PRIMARY_LOCATION}
              >
                <s-option value={PRIMARY_LOCATION}>
                  Store&apos;s primary location (
                  {data.primary?.name ?? "unknown"})
                </s-option>
                {data.locations.map((l) => (
                  <s-option key={l.id} value={l.id}>
                    {l.name}
                  </s-option>
                ))}
              </s-select>
            </s-stack>
          </s-section>

          <s-section>
            <s-stack
              direction="inline"
              justifyContent="space-between"
              alignItems="center"
              gap="base"
            >
              <s-heading>Product page</s-heading>
              <s-badge tone={data.templateSuffix ? "success" : "warning"}>
                {data.templateSuffix
                  ? `Template: ${data.templateSuffix}`
                  : "Default template"}
              </s-badge>
            </s-stack>
            <s-text-field
              name="templateSuffix"
              label="Theme template"
              value={data.templateSuffix}
              placeholder="tees-polos"
              details="tees-polos = product.tees-polos.json, like the store's other tees and polos. Set on new products and on imported products without a template; a template staff chose is never changed. Empty = the theme's default."
            />
            <s-box paddingBlockStart="base">
              <s-text-field
                name="brandingReference"
                label="Branding copied from (product handle)"
                value={data.brandingReference}
                placeholder={DEFAULT_BRANDING_REFERENCE}
                details="Every Premium product gets this product's branding options (Print / Embroidery), its print and embroidery logo positions and its Shipping & Returns text, on every import. Empty = AS Colour Mens Staple T-Shirts (5001)."
              />
            </s-box>
            <s-paragraph>
              <s-badge tone={data.branding.found ? "success" : "warning"}>
                {data.branding.found ? "Found" : "Check"}
              </s-badge>{" "}
              {data.branding.found
                ? `${data.branding.title}: ${data.branding.summary}`
                : data.branding.summary}
            </s-paragraph>
          </s-section>

          <s-stack direction="inline" justifyContent="end">
            <s-button
              type="submit"
              variant="primary"
              disabled={busy}
              loading={busyIntent === "saveSettings"}
            >
              Save settings
            </s-button>
          </s-stack>
        </s-stack>
      </Form>

      {/* THEME FIELDS */}
      <s-box paddingBlockStart="base">
        <s-section>
          <s-stack
            direction="inline"
            justifyContent="space-between"
            alignItems="center"
            gap="base"
          >
            <s-heading>Theme fields (tees-polos template)</s-heading>
            <s-badge tone={data.themeFields.ready ? "success" : "warning"}>
              {data.themeFields.ready ? "Ready" : "Missing"}
            </s-badge>
          </s-stack>
          <s-stack gap="base">
            <s-paragraph color="subdued">
              On every import the app fills, from Premium&apos;s data:
              Specifications (sizes, fabric, turnaround), the Size guide (drawn
              from Premium&apos;s size chart) and Companion styles (same
              category); the top line (weight + fabric), Short description
              (features) and each colour&apos;s photos when they are still
              empty. Branding options, print and embroidery
              logo positions and Shipping &amp; Returns are copied from the
              &quot;Branding copied from&quot; product above. Care instructions
              come from the template itself.
            </s-paragraph>
            {data.themeFields.ready ? null : (
              <s-banner tone="warning">
                Not available in this store. Missing:{" "}
                {data.themeFields.missing.join(", ")}.
              </s-banner>
            )}
            {data.isDevStore ? (
              <Form method="post">
                <input type="hidden" name="intent" value="setupThemeFields" />
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-button
                    type="submit"
                    disabled={busy}
                    loading={busyIntent === "setupThemeFields"}
                  >
                    Set up theme fields (dev store)
                  </s-button>
                  <s-text color="subdued">
                    Dev store only. Safe to click again: existing fields are
                    left alone.
                  </s-text>
                </s-stack>
              </Form>
            ) : null}
          </s-stack>
        </s-section>
      </s-box>

      {/* SALES CHANNELS (read-only) */}
      <s-section>
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="center"
          gap="base"
        >
          <s-heading>Sales channels (automatic, like Trends)</s-heading>
          <s-badge tone={channelsOk ? "success" : "warning"}>
            {channelsOk ? "All found" : "Check"}
          </s-badge>
        </s-stack>
        <s-stack gap="small-200">
          <s-stack direction="inline" gap="small-200">
            {data.channels.found.map((c) => (
              <s-badge key={c.label} tone="success">
                {c.label}
              </s-badge>
            ))}
            {data.channels.missing.map((m) => (
              <s-badge key={m} tone="warning">
                {m}: not on this store
              </s-badge>
            ))}
          </s-stack>
          {data.channels.error ? (
            <s-banner tone="critical">
              Could not read channels: {data.channels.error}
            </s-banner>
          ) : null}
          <s-paragraph color="subdued">
            New products are added to these channels when they are first
            imported and stay Draft until staff set them Active. Channel changes
            made by staff are kept. Shipping uses the store&apos;s General
            profile.
          </s-paragraph>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
