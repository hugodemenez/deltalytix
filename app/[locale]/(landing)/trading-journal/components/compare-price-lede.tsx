"use client";

import { useBillingCurrency } from "@/hooks/use-billing-currency";
import { useBlackFridayDisplay } from "@/hooks/use-black-friday-display";
import {
  PLANS_WINDOW_MS,
  getBlackFridayDisplay,
} from "@/lib/black-friday-promo";
import { getCompareCopy } from "../compare-copy";
import { resolveCompareHubLede } from "../compare-price-lede";

/** Fixed instant inside the window, so prerender never reads the clock. */
const PRERENDER_SALE_DISPLAY = getBlackFridayDisplay(
  new Date(PLANS_WINDOW_MS.startMs),
);

/**
 * Price line of the futures hub, kept in sync with the Black Friday copy strip.
 *
 * Same mechanism as the strip: the clock is read only in the browser
 * (`useBlackFridayDisplay`), so the cached page never bakes in a window. Until
 * the hook has run (prerender and hydration) both lines are in the markup and
 * `html[data-bf-strip]`, set before first paint by the landing boot script,
 * picks one in CSS. After the hook runs, only the active line is rendered. No
 * hydration mismatch and no flash of the other price.
 *
 * Remove with the strip after Dec 14 2026: delete this file,
 * `compare-price-lede.ts`, `hub.afterLedeSale`, the `.bf-lede-*` rules in
 * `globals.css`, and render `copy.hub.afterLede` in the hub again.
 */
export function ComparePriceLede({ locale }: { locale: string }) {
  const display = useBlackFridayDisplay();
  const { currency } = useBillingCurrency();

  if (display === undefined) {
    return (
      <>
        <span className="bf-lede-regular">
          {getCompareCopy(locale).hub.afterLede}
        </span>
        <span className="bf-lede-sale" suppressHydrationWarning>
          {resolveCompareHubLede(locale, PRERENDER_SALE_DISPLAY, "USD")}
        </span>
      </>
    );
  }

  return <>{resolveCompareHubLede(locale, display, currency)}</>;
}
