// Shows the result of a button click (Fetch, Import, Sync now, Save…) where staff can see it.
// The result banner sits at the TOP of the page, but the buttons are further down, so after a
// click the banner was off-screen (test run 2 Dec 2026). Now, when a new result arrives:
//   1. the page scrolls up to the banner, and
//   2. Shopify's own pop-up message (App Bridge "toast") shows at the bottom of the admin.
// Plain file (not .server) because page code uses it.
import { useEffect, useRef } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";

export function useResultNotice(result) {
  const bannerRef = useRef(null);
  const shopify = useAppBridge();

  useEffect(() => {
    if (!result?.message) return;
    bannerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      shopify.toast.show(result.message, {
        isError: !result.ok,
        duration: 6000,
      });
    } catch {
      // Outside the Shopify admin (e.g. a local preview) there is no toast: the banner is enough
    }
  }, [result, shopify]);

  return bannerRef;
}
