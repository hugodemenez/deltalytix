import type { BillingCurrency } from "@/lib/billing-plan-catalog";
import { formatBillingAmount } from "@/lib/billing-plan-catalog";
import {
  BLACK_FRIDAY_SALE_PRICES,
  PLANS_WINDOW_MS,
  formatBlackFridayStripUntil,
  type BlackFridayDisplay,
} from "@/lib/black-friday-promo";
import { getCompareCopy } from "./compare-copy";

/**
 * Body line under the futures hub's "Start free, forever." heading.
 *
 * During the Black Friday plans window (same `getBlackFridayDisplay` window as
 * the copy strip) it quotes the sale monthly price so it does not contradict
 * the strip. Outside it, it is the regular 19.99 line, unchanged.
 *
 * Remove with the strip after Dec 14 2026 (see `black-friday-banner.tsx`).
 */
export function resolveCompareHubLede(
  locale: string,
  display: BlackFridayDisplay | null | undefined,
  currency: BillingCurrency,
): string {
  const copy = getCompareCopy(locale);
  if (display?.phase !== "plans") return copy.hub.afterLede;

  const price =
    display.prices.monthly?.[currency]?.salePrice ??
    BLACK_FRIDAY_SALE_PRICES.monthly;
  const endsAt = display.endsAt ?? new Date(PLANS_WINDOW_MS.endExclusiveMs - 1);
  const lang = locale.startsWith("fr") ? "fr" : "en";

  return copy.hub.afterLedeSale(
    formatBillingAmount(price, currency, lang),
    formatBlackFridayStripUntil(endsAt, lang),
  );
}
