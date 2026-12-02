import { useEffect } from "react";
import {
  Outlet,
  useLoaderData,
  useLocation,
  useNavigation,
  useRouteError,
} from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }) => {
  await authenticate.admin(request);

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData();

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">Home</s-link>
        <s-link href="/app/upload">Premium styles</s-link>
        <s-link href="/app/activity">Activity</s-link>
        <s-link href="/app/settings">Settings</s-link>
      </s-app-nav>
      <PageLoading />
      <Outlet />
    </AppProvider>
  );
}

// While another page (or the same page after a button) is loading, show it: a thin moving
// bar at the top, Shopify's own loading bar in the admin, and the old page faded out.
// Before this, clicking Home / Premium styles looked like nothing happened for a few seconds.
function PageLoading() {
  const navigation = useNavigation();
  const location = useLocation();
  const shopify = useAppBridge();
  const loading = navigation.state !== "idle";
  const changingPage =
    navigation.state === "loading" &&
    navigation.location?.pathname !== location.pathname;

  useEffect(() => {
    try {
      shopify.loading(loading);
    } catch {
      // outside the Shopify admin there is no App Bridge: the bar below is enough
    }
  }, [loading, shopify]);

  useEffect(() => {
    document.body.classList.toggle("pa-is-changing-page", changingPage);
  }, [changingPage]);

  return loading ? (
    <div className="pa-page-progress" role="progressbar" aria-label="Loading">
      <span />
    </div>
  ) : null;
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
