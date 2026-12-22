import { useEffect, useState } from "react";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  useSearchParams,
} from "react-router";
import { useResultNotice } from "../lib/use-result-notice";
import { runSyncBatches } from "../lib/sync-batches.js";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { encryptSecret } from "../lib/crypto.server";
import { resolvePremiumToken } from "../lib/premium-token.server";
import { testPremiumToken } from "../lib/premium.server";
import {
  listProductTemplates,
  listShippingProfiles,
  listStockLocations,
  salesChannelsStatus,
} from "../lib/premium-import.server";
import { channelPlan } from "../lib/premium-channels";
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

const MAX_PERCENT = 1000;
const TEMPLATE_PATTERN = /^[a-z0-9_-]*$/;
const PRIMARY_LOCATION = "primary"; // dropdown value for "use the store's primary location"
// Dropdown values can't be empty (Polaris then sends the option's text), so "no choice" values:
const NO_PROFILE = "none"; // shipping: leave products in their current profile
const DEFAULT_TEMPLATE = "default"; // template: the theme's default product template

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
  // Read-only Shopify questions, asked AT THE SAME TIME (they don't depend on each other).
  // One after another they made the Settings page take several seconds to open.
  const brandingReference =
    settings?.brandingReference || DEFAULT_BRANDING_REFERENCE;
  const [
    { primary, locations },
    themeFields, // are the tees-polos theme fields available in this store?
    channels, // which sales channels new products will be added to
    branding, // the product whose branding Premium products copy (F2)
    shipping, // F4: shipping profiles (needs read_shipping)
    templates, // F4: the live theme's product templates (needs read_themes)
  ] = await Promise.all([
    listStockLocations(admin),
    themeFieldsStatus(admin),
    salesChannelsStatus(admin).catch((error) => ({
      found: [],
      missing: [],
      error: error.message,
    })),
    readBrandingReference(admin, brandingReference).then(
      (ref) => ({
        found: ref.found && ref.fields.length > 0,
        title: ref.title ?? null,
        summary: ref.summary,
      }),
      (error) => ({ found: false, title: null, summary: error.message }),
    ),
    listShippingProfiles(admin).then(
      (profiles) => ({ profiles, error: null }),
      (error) => ({ profiles: [], error: error.message }),
    ),
    listProductTemplates(admin).then(
      (t) => ({ ...t, error: null }),
      (error) => ({ themeName: "", templates: [""], error: error.message }),
    ),
  ]);
  // F4, like Trends: tick boxes for every channel (ticked = saved choice, else the Trends three)
  let savedChannelIds = null;
  try {
    savedChannelIds = settings?.publicationIds
      ? JSON.parse(settings.publicationIds)
      : null;
  } catch {
    savedChannelIds = null;
  }
  const channelOptions = channelPlan(
    channels.publications ?? [],
    savedChannelIds,
  );

  return {
    channels,
    channelOptions: {
      all: channelOptions.all,
      ticked: channelOptions.publish,
      saved: Array.isArray(savedChannelIds),
    },
    shipping,
    shippingProfileId: settings?.shippingProfileId ?? "",
    newProductStatus: settings?.newProductStatus === "DRAFT" ? "DRAFT" : "ACTIVE",
    templates,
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
    return {
      ok: true,
      intent: "saveToken",
      message: `Token saved (encrypted). ${test.message}`,
    };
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
    const test = await testPremiumToken(
      resolved.token,
      String(form.get("testStyle") || "101CVC").trim(),
    );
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

    // F4: the template comes from a dropdown; DEFAULT_TEMPLATE = the theme's default template
    const templateChoice = String(form.get("templateSuffix") ?? "")
      .trim()
      .toLowerCase();
    const templateSuffix =
      templateChoice === DEFAULT_TEMPLATE ? "" : templateChoice;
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

    // F4: ticked sales channels — only real channels of this store (like Trends)
    const storeChannels = await salesChannelsStatus(admin);
    const storeIds = new Set(storeChannels.publications.map((p) => p.id));
    const publicationIds = form
      .getAll("publicationIds")
      .map(String)
      .filter((id) => storeIds.has(id));

    // F4: shipping profile — "none" = leave products where they are; else a real profile
    const shippingChoice = String(form.get("shippingProfileId") ?? NO_PROFILE);
    let shippingProfileId = null;
    if (shippingChoice !== NO_PROFILE) {
      const profiles = await listShippingProfiles(admin);
      if (!profiles.some((p) => p.id === shippingChoice)) {
        return {
          ok: false,
          message:
            "That shipping profile doesn't exist any more. Pick another one.",
        };
      }
      shippingProfileId = shippingChoice;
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
      publicationIds: JSON.stringify(publicationIds),
      shippingProfileId,
      // 18 Dec 2026: status for NEW products only (after that staff own Active/Draft)
      newProductStatus: form.get("newProductStatus") === "DRAFT" ? "DRAFT" : "ACTIVE",
    };
    const before = await prisma.premiumSettings.findUnique({ where: { shop } });
    await prisma.premiumSettings.upsert({
      where: { shop },
      create: { shop, ...data },
      update: data,
    });

    // Markup changed → reprice every imported product in Shopify straight away (Farhan,
    // 27 Nov 2026: no extra Import/Full check click). Since 21 Dec 2026 the PAGE does it in
    // batches (sync-batches.js), like Full check: one request for 400 products took minutes.
    const oldPercent = before?.pricingPercent ?? DEFAULT_PERCENT;
    const oldRule = before?.pricingRule ?? "markup";
    if (oldPercent === data.pricingPercent && oldRule === data.pricingRule) {
      return {
        ok: true,
        message:
          "Settings saved. The markup didn't change, so prices were left as they are.",
      };
    }
    return {
      ok: true,
      reprice: true,
      message: `Settings saved at ${data.pricingPercent}% markup. Updating prices in Shopify – keep this page open…`,
    };
  }

  return { ok: false, message: "Unknown action." };
};

// ---------- The screen: F4b, the Trends Settings look ----------
// Same layout as Trends' Settings: tabs, a hero, one "Store configuration" card with topic
// cards (Connection, Pricing, Shopify destination, Availability, Product page) and a side rail
// (Test connection, Sync guidance). Plain HTML inputs with Trends' CSS classes (pa- prefix),
// like Trends, so React's onChange works normally (no web-component workarounds needed).

const TOKEN_STATUS = {
  settings: { label: "Connected", tone: "success" },
  env: { label: "Connected (.env)", tone: "success" },
  none: { label: "Not connected", tone: "critical" },
  error: { label: "Token can't be read", tone: "critical" },
};

/* eslint-disable react/prop-types -- TopicCard is a small page-only component */
function TopicCard({ eyebrow, title, text, badge, children, pair = false }) {
  return (
    <section className="pa-topic-card">
      <div className="pa-topic-card__header">
        <div>
          <p className="pa-topic-card__eyebrow">{eyebrow}</p>
          <h4>{title}</h4>
          {text ? <p>{text}</p> : null}
        </div>
        {badge ? (
          <span className="pa-badge-keep">
            <s-badge tone={badge.tone}>{badge.label}</s-badge>
          </span>
        ) : null}
      </div>
      <div
        className={`pa-topic-card__body pa-form-grid${pair ? " pa-form-grid--settings-pair" : ""}`}
      >
        {children}
      </div>
    </section>
  );
}
/* eslint-enable react/prop-types */

export default function SettingsPage() {
  const data = useLoaderData();
  const actionResult = useActionData();
  // Markup changed → reprice in batches with a progress bar (21 Dec 2026)
  const [reprice, setReprice] = useState(null); // progress while running
  const [repriceResult, setRepriceResult] = useState(null);
  const result = repriceResult ?? actionResult;
  const resultRef = useResultNotice(result);
  useEffect(() => {
    // Every new click clears the last reprice message, or it would hide the new result
    setRepriceResult(null);
    if (!actionResult?.reprice) return undefined;
    let cancelled = false;
    runSyncBatches({
      mode: "reprice",
      onProgress: (state) => !cancelled && setReprice(state),
      shouldStop: () => cancelled,
    })
      .catch((error) => ({ ok: false, message: `Prices not updated: ${error.message}` }))
      .then((outcome) => {
        if (cancelled) return;
        setReprice(null);
        setRepriceResult({
          ok: outcome.ok,
          message: outcome.ok
            ? `Settings saved. ${outcome.message}`
            : `Settings saved, but not every price was updated: ${outcome.message}. Click "Full check" on the styles page.`,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [actionResult]);
  const navigation = useNavigation();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "theme" ? "theme" : "general";
  // Busy from the moment the save returns, not only once the first batch reports progress
  const repricing = Boolean(reprice) || (Boolean(actionResult?.reprice) && !repriceResult);
  const busy = navigation.state === "submitting" || repricing;
  const busyIntent = busy ? navigation.formData?.get("intent") : null;

  // Live price preview (browser only; the same maths the import uses)
  const [percent, setPercent] = useState(String(data.pricingPercent));
  const [exampleCost, setExampleCost] = useState("7.30");
  let preview;
  try {
    preview = `$${calculatePrice(exampleCost, "markup", percent)}`;
  } catch {
    preview = "—";
  }

  // Token field: hidden by default (eye button like Trends), emptied after a successful save
  const [tokenValue, setTokenValue] = useState("");
  const [tokenVisible, setTokenVisible] = useState(false);
  useEffect(() => {
    if (result?.ok && result.intent === "saveToken") setTokenValue("");
  }, [result]);

  const token = TOKEN_STATUS[data.token.source];
  const connected =
    data.token.source === "settings" || data.token.source === "env";
  const chosenLocation = data.locations.find((l) => l.id === data.locationId);
  const locationName =
    chosenLocation?.name ?? `${data.primary?.name ?? "unknown"} (primary)`;
  const tickedChannels = data.channelOptions.all
    .filter((c) => data.channelOptions.ticked.includes(c.id))
    .map((c) => c.label);
  const shippingName = data.shipping.error
    ? "Permission needed"
    : (data.shipping.profiles.find((p) => p.id === data.shippingProfileId)
        ?.name ?? "Unchanged (General)");
  const templateOptions = [
    ...new Set([
      ...data.templates.templates.filter(Boolean),
      ...(data.templateSuffix ? [data.templateSuffix] : []),
    ]),
  ];
  const status = [
    { area: "Connection", value: token.label, ok: connected },
    {
      area: "Pricing",
      value: `Cost + ${data.pricingPercent}% markup`,
      ok: true,
    },
    {
      area: "Inventory",
      value: locationName,
      ok: !(data.locationId && !chosenLocation),
    },
    {
      area: "Product page",
      value: data.templateSuffix || "Default template",
      ok: Boolean(data.templateSuffix),
    },
    {
      area: "Theme fields",
      value: data.themeFields.ready ? "Ready" : "Missing",
      ok: data.themeFields.ready,
    },
    {
      area: "Branding",
      value: data.branding.found
        ? `Like ${data.branding.title}`
        : "Reference not found",
      ok: data.branding.found,
    },
    {
      area: "Sales channels",
      value: tickedChannels.length ? tickedChannels.join(", ") : "None ticked",
      ok: tickedChannels.length > 0 && !data.channels.error,
    },
    { area: "Shipping", value: shippingName, ok: !data.shipping.error },
  ];
  const ready = status.every((s) => s.ok);

  return (
    <s-page heading="Settings" inlineSize="large">
      <div className="pa-shell">
        <div
          className="pa-settings-tabs"
          role="tablist"
          aria-label="Settings sections"
        >
          <Link
            to="/app/settings"
            className={tab === "general" ? "is-active" : ""}
          >
            General
          </Link>
          <Link
            to="/app/settings?tab=theme"
            className={tab === "theme" ? "is-active" : ""}
          >
            Theme fields
          </Link>
        </div>

        <div className="pa-hero">
          <div className="pa-hero__content">
            <p className="pa-eyebrow">Integration settings</p>
            <h2>Control how Premium Apparel products reach Shopify</h2>
            <p>
              Manage the supplier connection, pricing, stock location, product
              page and sales channels from one place.
            </p>
          </div>
          <div className="pa-hero__meta">
            {connected ? "● API connected" : "○ Setup required"}
          </div>
        </div>

        {result ? (
          <s-banner ref={resultRef} tone={result.ok ? "success" : "critical"}>
            {result.message}
          </s-banner>
        ) : null}
        {reprice ? (
          <div className="pa-progress" role="status" aria-live="polite">
            <div className="pa-progress__top">
              <strong>
                Updating prices: {reprice.done} of {reprice.total} products (
                {Math.round((reprice.done / Math.max(1, reprice.total)) * 100)}%)
              </strong>
            </div>
            <div className="pa-progress__bar">
              <span style={{ width: `${(reprice.done / Math.max(1, reprice.total)) * 100}%` }} />
            </div>
            <small>
              {reprice.checked.toLocaleString("en-NZ")} SKUs checked · {reprice.failedProducts} products failed ·
              keep this page open
            </small>
          </div>
        ) : null}

        {/* Setup status, one tile per area */}
        <div className="pa-card">
          <div className="pa-card__header">
            <div>
              <h3>Setup status</h3>
              <p>Everything an import needs. Items marked Check need a look.</p>
            </div>
            <span className="pa-badge-keep">
              <s-badge tone={ready ? "success" : "warning"}>
                {ready ? "Ready" : "Check the items marked"}
              </s-badge>
            </span>
          </div>
          <div className="pa-card__body">
            <div className="pa-setup-grid">
              {status.map((s) => (
                <div className="pa-setup-tile" key={s.area}>
                  <div className="pa-setup-tile__top">
                    <span>{s.area}</span>
                    <span className="pa-badge-keep">
                      <s-badge tone={s.ok ? "success" : "warning"}>
                        {s.ok ? "OK" : "Check"}
                      </s-badge>
                    </span>
                  </div>
                  <p>{s.value}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {tab === "general" ? (
          <>
            {!connected && (
              <s-banner
                tone="warning"
                heading="Complete the Premium connection"
              >
                Save the Premium API token below, then test it with a style
                code.
              </s-banner>
            )}
            <div className="pa-split pa-split--settings">
              <div className="pa-card pa-card--settings">
                <div className="pa-card__header">
                  <div>
                    <h3>Store configuration</h3>
                    <p>
                      The settings used whenever Premium products are imported
                      into Shopify and on every sync.
                    </p>
                  </div>
                  <span className="pa-badge-keep">
                    <s-badge tone={token.tone}>{token.label}</s-badge>
                  </span>
                </div>
                <div className="pa-card__body">
                  <div className="pa-settings-groups">
                    {/* CONNECTION: its own small form (the token is saved on its own) */}
                    <TopicCard
                      eyebrow="Connection"
                      title="Premium Apparel API token"
                      text="Connects this store to Premium's catalogue, prices and stock (read-only)."
                      badge={{
                        tone: connected ? "success" : "warning",
                        label: connected ? "Connected" : "Action required",
                      }}
                    >
                      <Form method="post" autoComplete="off">
                        <input type="hidden" name="intent" value="saveToken" />
                        <label className="pa-field">
                          Premium bearer token
                          <span className="pa-secret-field">
                            <input
                              className="pa-input"
                              name="token"
                              type={tokenVisible ? "text" : "password"}
                              autoComplete="new-password"
                              value={tokenValue}
                              onChange={(e) => setTokenValue(e.target.value)}
                              placeholder={
                                data.token.source === "settings"
                                  ? "Saved securely: enter a new token to replace it"
                                  : "Paste the API token"
                              }
                            />
                            <button
                              type="button"
                              className="pa-secret-toggle"
                              aria-label={
                                tokenVisible
                                  ? "Hide API token"
                                  : "Show API token"
                              }
                              onClick={() => setTokenVisible((v) => !v)}
                            >
                              <svg viewBox="0 0 20 20" aria-hidden="true">
                                <path
                                  d="M10 4C5.5 4 2.6 7.6 1.6 9.2a1.5 1.5 0 0 0 0 1.6C2.6 12.4 5.5 16 10 16s7.4-3.6 8.4-5.2a1.5 1.5 0 0 0 0-1.6C17.4 7.6 14.5 4 10 4Zm0 9.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"
                                  fill="currentColor"
                                />
                                {tokenVisible ? (
                                  <path
                                    d="M3 2 18 17"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                  />
                                ) : null}
                              </svg>
                            </button>
                          </span>
                          <span className="pa-secret-help">
                            <span className="pa-secret-help__status">
                              {data.token.source === "settings"
                                ? "✓ Token securely saved"
                                : data.token.source === "env"
                                  ? "Using the .env token"
                                  : "Token required"}
                            </span>
                            <small>
                              {data.token.label} Tested with Premium first,
                              stored encrypted, never shown again.
                            </small>
                          </span>
                        </label>
                        {data.token.problem ? (
                          <s-banner tone="critical">
                            {data.token.problem}
                          </s-banner>
                        ) : null}
                        <div className="pa-settings-actions">
                          <s-button
                            type="submit"
                            variant="primary"
                            disabled={busy || !tokenValue.trim() || undefined}
                            loading={busyIntent === "saveToken" || undefined}
                          >
                            Save token
                          </s-button>
                        </div>
                      </Form>
                      {data.token.source === "settings" ||
                      data.token.source === "error" ? (
                        <Form method="post">
                          <input
                            type="hidden"
                            name="intent"
                            value="removeToken"
                          />
                          <s-button
                            type="submit"
                            tone="critical"
                            variant="tertiary"
                            disabled={busy || undefined}
                            loading={busyIntent === "removeToken" || undefined}
                          >
                            Remove saved token
                          </s-button>
                        </Form>
                      ) : null}
                    </TopicCard>

                    {/* Everything below is saved by one "Save settings" button */}
                    <Form method="post" className="pa-settings-form">
                      <input type="hidden" name="intent" value="saveSettings" />
                      <div className="pa-settings-groups">
                        <TopicCard
                          eyebrow="Commercial rules"
                          title="Pricing"
                          text="Sell price = Premium cost (ex GST) + markup %, rounded to cents. Saving a new markup updates every imported product in Shopify straight away. Taxes are added by Shopify at checkout."
                          badge={{
                            tone: "success",
                            label: `Cost + ${data.pricingPercent}%`,
                          }}
                        >
                          <div className="pa-form-grid pa-form-grid--two">
                            <label className="pa-field">
                              Markup (%)
                              <input
                                className="pa-input"
                                name="pricingPercent"
                                type="number"
                                min="0"
                                max={MAX_PERCENT}
                                step="0.01"
                                required
                                value={percent}
                                onChange={(e) => setPercent(e.target.value)}
                              />
                              <small>Applied to every Premium SKU.</small>
                            </label>
                            <label className="pa-field">
                              Example cost (NZD, ex GST)
                              <input
                                className="pa-input"
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={exampleCost}
                                onChange={(e) => setExampleCost(e.target.value)}
                              />
                              <small>Only for the preview, not saved.</small>
                            </label>
                          </div>
                          <div className="pa-preview-box">
                            <small>Sell price (ex GST)</small>
                            <strong>{preview}</strong>
                          </div>
                        </TopicCard>

                        <TopicCard
                          eyebrow="Shopify destination"
                          title="Inventory, template and shipping"
                          text="Where stock is kept and how Premium products are set up in the storefront. Applied on every import, like Trends."
                          pair
                        >
                          <label className="pa-field">
                            Inventory location
                            <select
                              className="pa-input"
                              name="locationId"
                              defaultValue={data.locationId || PRIMARY_LOCATION}
                            >
                              <option value={PRIMARY_LOCATION}>
                                Automatically use the primary location (
                                {data.primary?.name ?? "unknown"})
                              </option>
                              {data.locations.map((l) => (
                                <option key={l.id} value={l.id}>
                                  {l.name}
                                </option>
                              ))}
                            </select>
                            <small>
                              Stock of every Premium size is kept here (tracked,
                              no overselling). The app never creates locations.
                            </small>
                          </label>
                          <label className="pa-field">
                            Product template
                            <select
                              className="pa-input"
                              name="templateSuffix"
                              defaultValue={
                                data.templateSuffix || DEFAULT_TEMPLATE
                              }
                            >
                              <option value={DEFAULT_TEMPLATE}>
                                Default product template
                              </option>
                              {templateOptions.map((t) => (
                                <option key={t} value={t}>
                                  product.{t}
                                  {data.templates.templates.includes(t)
                                    ? ""
                                    : " (currently saved, not in the live theme)"}
                                </option>
                              ))}
                            </select>
                            <small>
                              Templates from the published theme
                              {data.templates.themeName
                                ? ` (${data.templates.themeName})`
                                : ""}
                              . tees-polos = the tees and polos template.
                              Applies to all existing and future Premium
                              products.
                            </small>
                            {data.templates.error ? (
                              <small className="pa-field__warn">
                                Could not load templates: {data.templates.error}
                              </small>
                            ) : null}
                          </label>
                          {data.shipping.error ? (
                            <div className="pa-field">
                              <input
                                type="hidden"
                                name="shippingProfileId"
                                value={data.shippingProfileId || NO_PROFILE}
                              />
                              <strong>Shipping profiles unavailable</strong>
                              <small className="pa-field__warn">
                                {data.shipping.error}. Shopify must grant the
                                new shipping permission first. Your saved choice
                                is kept.
                              </small>
                            </div>
                          ) : (
                            <label className="pa-field">
                              Shipping profile
                              <select
                                className="pa-input"
                                name="shippingProfileId"
                                defaultValue={
                                  data.shippingProfileId || NO_PROFILE
                                }
                              >
                                <option value={NO_PROFILE}>
                                  Do not manage shipping profile
                                </option>
                                {data.shipping.profiles.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                    {p.isDefault ? " (General)" : ""}
                                  </option>
                                ))}
                              </select>
                              <small>
                                Every Premium product is moved into this profile
                                on each import. &quot;Do not manage&quot; =
                                products stay where they are (new ones:
                                General).
                              </small>
                            </label>
                          )}
                          <label className="pa-field">
                            Branding copied from (product handle)
                            <input
                              className="pa-input"
                              name="brandingReference"
                              defaultValue={data.brandingReference}
                              placeholder={DEFAULT_BRANDING_REFERENCE}
                            />
                            <small>
                              Branding options (Print / Embroidery), logo
                              positions and Shipping &amp; Returns are copied
                              from this product on every import. Empty = AS
                              Colour Mens Staple T-Shirts (5001).
                            </small>
                            <small
                              className={
                                data.branding.found
                                  ? undefined
                                  : "pa-field__warn"
                              }
                            >
                              {data.branding.found ? "✓ " : "⚠ "}
                              {data.branding.found
                                ? `${data.branding.title}: ${data.branding.summary}`
                                : data.branding.summary}
                            </small>
                          </label>
                        </TopicCard>

                        <section className="pa-topic-card">
                          <div className="pa-topic-card__header">
                            <div>
                              <p className="pa-topic-card__eyebrow">
                                Availability
                              </p>
                              <h4>Sales channel publishing</h4>
                              <p>
                                Select the Shopify channels that receive every
                                Premium product.
                              </p>
                            </div>
                            <s-badge
                              tone={
                                tickedChannels.length ? "success" : "warning"
                              }
                            >
                              {tickedChannels.length} ticked
                            </s-badge>
                          </div>
                          <div className="pa-topic-card__body">
                            <label className="pa-field">
                              New products start as
                              <select
                                className="pa-input"
                                name="newProductStatus"
                                defaultValue={data.newProductStatus}
                              >
                                <option value="ACTIVE">
                                  Active (visible in the store)
                                </option>
                                <option value="DRAFT">
                                  Draft (hidden until staff set it Active)
                                </option>
                              </select>
                              <small>
                                Only for new products (and styles Premium brings
                                back). After that the app never changes a
                                product&apos;s status, so Active/Draft set by
                                staff stays. Styles Premium removes still go to
                                Draft.
                              </small>
                            </label>
                            <fieldset className="pa-field pa-market-fieldset">
                              <legend>Sales channels</legend>
                              <small>
                                On every import each product is published to the
                                ticked channels and removed from the unticked
                                ones.
                                {data.channelOptions.saved
                                  ? ""
                                  : " Not saved yet: Online Store, Point of Sale and Shop are ticked by default."}
                              </small>
                              {data.channels.error ? (
                                <s-banner tone="warning">
                                  Sales channels could not be loaded:{" "}
                                  {data.channels.error}
                                </s-banner>
                              ) : data.channelOptions.all.length ? (
                                <div className="pa-market-list">
                                  {data.channelOptions.all.map((c) => (
                                    <label
                                      key={c.id}
                                      className="pa-market-option"
                                      aria-label={c.label}
                                    >
                                      <input
                                        type="checkbox"
                                        name="publicationIds"
                                        value={c.id}
                                        defaultChecked={data.channelOptions.ticked.includes(
                                          c.id,
                                        )}
                                      />
                                      <span>
                                        <strong>{c.label}</strong>
                                        <small>
                                          Publication: {c.id.split("/").pop()}
                                        </small>
                                      </span>
                                    </label>
                                  ))}
                                </div>
                              ) : (
                                <small>
                                  No Shopify sales channels were found.
                                </small>
                              )}
                            </fieldset>
                          </div>
                        </section>
                      </div>
                      <div className="pa-settings-save">
                        {/* The progress bar is at the top of the page; this bar is always visible */}
                        {reprice ? (
                          <span className="pa-settings-save__progress">
                            Updating prices: {reprice.done} of {reprice.total}{" "}
                            products – keep this page open
                          </span>
                        ) : null}
                        <s-button
                          type="submit"
                          variant="primary"
                          disabled={busy || undefined}
                          loading={busyIntent === "saveSettings" || undefined}
                        >
                          Save settings
                        </s-button>
                      </div>
                    </Form>
                  </div>
                </div>
              </div>

              <aside className="pa-settings-rail">
                <div className="pa-card">
                  <div className="pa-card__header">
                    <div>
                      <h3>Test connection</h3>
                      <p>Check the token with a real Premium style.</p>
                    </div>
                  </div>
                  <div className="pa-card__body">
                    <Form method="post">
                      <input type="hidden" name="intent" value="testToken" />
                      <div className="pa-form-grid">
                        <label className="pa-field">
                          Style code
                          <input
                            className="pa-input"
                            name="testStyle"
                            defaultValue="101CVC"
                            maxLength={20}
                          />
                        </label>
                        <s-button
                          type="submit"
                          disabled={busy || undefined}
                          loading={busyIntent === "testToken" || undefined}
                        >
                          Test Premium API
                        </s-button>
                      </div>
                    </Form>
                  </div>
                </div>
                <div className="pa-card pa-guidance-card">
                  <div className="pa-card__header">
                    <div>
                      <h3>Sync guidance</h3>
                      <p>How these settings are applied.</p>
                    </div>
                  </div>
                  <div className="pa-card__body">
                    <div className="pa-guidance-item">
                      <strong>Pricing calculation</strong>
                      <p>
                        Premium&apos;s account price (ex GST) + the markup above
                        becomes the Shopify price. Price and stock are checked
                        every 15 minutes.
                      </p>
                    </div>
                    <div className="pa-guidance-item">
                      <strong>Publishing status</strong>
                      <p>
                        Products Premium sells are Active. A style Premium
                        removes is set to Draft (never deleted) and becomes
                        Active again if Premium brings it back.
                      </p>
                    </div>
                    <div className="pa-guidance-item">
                      <strong>Daily refresh</strong>
                      <p>
                        Like Trends, title, description, photos, tags, template
                        and channels are re-sent about once a day, so edits to
                        those in Shopify are overwritten.
                      </p>
                    </div>
                  </div>
                </div>
              </aside>
            </div>
          </>
        ) : (
          <div className="pa-card pa-card--settings">
            <div className="pa-card__header">
              <div>
                <h3>Theme fields (tees-polos template)</h3>
                <p>
                  What the app fills on the product page, from Premium&apos;s
                  data.
                </p>
              </div>
              <span className="pa-badge-keep">
                <s-badge tone={data.themeFields.ready ? "success" : "warning"}>
                  {data.themeFields.ready ? "Ready" : "Missing"}
                </s-badge>
              </span>
            </div>
            <div className="pa-card__body">
              <div className="pa-guidance-item">
                <strong>Filled on every import</strong>
                <p>
                  Specifications (sizes, fabric, turnaround), the Size guide
                  (drawn from Premium&apos;s size chart), Companion styles (same
                  category), the top line (weight + fabric), Short description
                  (features) and each colour&apos;s photos.
                </p>
              </div>
              <div className="pa-guidance-item">
                <strong>Copied from the branding product</strong>
                <p>
                  Branding options, print and embroidery logo positions and
                  Shipping &amp; Returns (General tab: &quot;Branding copied
                  from&quot;). Care instructions come from the template itself.
                </p>
              </div>
              {data.themeFields.ready ? null : (
                <s-banner tone="warning">
                  Not available in this store. Missing:{" "}
                  {data.themeFields.missing.join(", ")}.
                </s-banner>
              )}
              {data.isDevStore ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="setupThemeFields" />
                  <div className="pa-settings-actions">
                    <s-button
                      type="submit"
                      disabled={busy || undefined}
                      loading={busyIntent === "setupThemeFields" || undefined}
                    >
                      Set up theme fields (dev store)
                    </s-button>
                    <small>
                      Dev store only. Safe to click again: existing fields are
                      left alone.
                    </small>
                  </div>
                </Form>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
