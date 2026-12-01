"use client";

import Link from "next/link";
import { useLayoutEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useBillingCurrency } from "@/hooks/use-billing-currency";
import { useBlackFridayDisplay } from "@/hooks/use-black-friday-display";
import { formatBillingAmount } from "@/lib/billing-plan-catalog";
import {
  BLACK_FRIDAY_SALE_PRICES,
  PLANS_WINDOW_MS,
  formatBlackFridayStripUntil,
} from "@/lib/black-friday-promo";
import { isBlackFridayStripPath } from "@/lib/black-friday-strip-path";
import { localizeLandingHref } from "@/lib/landing-nav-paths";
import { useCurrentLocale, useI18n } from "@/locales/landing-client";

/** Read by `.pt-nav-content` so the fixed header never covers page content. */
export const PROMO_BANNER_HEIGHT_VAR = "--promo-banner-height";


/**
 * After 14 Dec 2026 23:59:59 Europe/Paris the strip hides itself via
 * `getBlackFridayDisplay` and the before-paint boot script. Leftover cleanup:
 * remove this component, its navbar mount, the boot script in the landing
 * layout, the `--promo-banner-height` / `data-bf-strip` rules in
 * `.pt-nav-content`, `formatBlackFridayStripUntil`,
 * `isBlackFridayStripPath`, `black-friday-strip-boot`, and the
 * `pricing.blackFriday.banner*` strings (pricing-card keys can stay until
 * the card sale is removed).
 *
 * At 390 px the required ad copy wraps to two lines; `sm:whitespace-nowrap`
 * keeps a single line from the `sm` breakpoint up.
 */
export function BlackFridayBanner() {
  const pathname = usePathname();
  const display = useBlackFridayDisplay();
  const { currency } = useBillingCurrency();
  const locale = useCurrentLocale();
  const t = useI18n();
  const ref = useRef<HTMLAnchorElement>(null);
  const onStripPath = isBlackFridayStripPath(pathname);
  // undefined: hook has not run yet — emit markup on strip paths so the boot
  // script can reveal it before first paint. null: hook ran, window is off.
  const visible =
    onStripPath && (display === undefined || display?.phase === "plans");

  // Depend on visibility only. The navbar re-renders on scroll; an effect
  // with no dependency list would drop --promo-banner-height after each
  // paint and let the fixed header cover the page until it is set again.
  // ResizeObserver covers text wrapping without re-subscribing.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = ref.current;
    if (!visible || !el) {
      root.style.removeProperty(PROMO_BANNER_HEIGHT_VAR);
      root.removeAttribute("data-bf-strip");
      return;
    }
    root.setAttribute("data-bf-strip", "1");
    const sync = () =>
      root.style.setProperty(PROMO_BANNER_HEIGHT_VAR, `${el.offsetHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty(PROMO_BANNER_HEIGHT_VAR);
    };
  }, [visible]);

  if (!visible) return null;

  const monthlyPrice =
    display?.prices.monthly?.[currency]?.salePrice ??
    BLACK_FRIDAY_SALE_PRICES.monthly;
  const quarterlyPrice =
    display?.prices.quarterly?.[currency]?.salePrice ??
    BLACK_FRIDAY_SALE_PRICES.quarterly;
  const yearlyPrice =
    display?.prices.yearly?.[currency]?.salePrice ??
    BLACK_FRIDAY_SALE_PRICES.yearly;
  const endsAt =
    display?.endsAt ?? new Date(PLANS_WINDOW_MS.endExclusiveMs - 1);

  const label = t("pricing.blackFriday.bannerPlans", {
    monthly: formatBillingAmount(monthlyPrice, currency, locale),
    quarterly: formatBillingAmount(quarterlyPrice, currency, locale),
    yearly: formatBillingAmount(yearlyPrice, currency, locale),
    date: formatBlackFridayStripUntil(endsAt, locale),
  });

  return (
    <Link
      ref={ref}
      href={localizeLandingHref(locale, "/pricing")}
      suppressHydrationWarning
      className="bf-copy-strip bg-black px-3 py-1.5 text-center text-xs leading-4 text-pretty text-white transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white dark:bg-white dark:text-black dark:focus-visible:ring-black sm:px-4 sm:whitespace-nowrap"
    >
      {label}
    </Link>
  );
}
