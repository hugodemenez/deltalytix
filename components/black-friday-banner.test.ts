import { describe, expect, it } from "vitest";
import { formatBillingAmount } from "@/lib/billing-plan-catalog";
import {
  formatBlackFridayStripUntil,
  getBlackFridayDisplay,
} from "@/lib/black-friday-promo";
import enPricing from "@/locales/en/pricing";
import frPricing from "@/locales/fr/pricing";
import { isBlackFridayStripPath } from "@/lib/black-friday-strip-path";
import {
  BLACK_FRIDAY_STRIP_BOOT_SCRIPT,
  BLACK_FRIDAY_STRIP_BOOT_WINDOW_MS,
} from "@/lib/black-friday-strip-boot";
import { PLANS_WINDOW_MS } from "@/lib/black-friday-promo";

function fill(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
}

describe("isBlackFridayStripPath", () => {
  it("is on the landing and futures journal pages in every locale prefix", () => {
    expect(isBlackFridayStripPath("/")).toBe(true);
    expect(isBlackFridayStripPath("/en")).toBe(true);
    expect(isBlackFridayStripPath("/en/")).toBe(true);
    expect(isBlackFridayStripPath("/fr")).toBe(true);
    expect(isBlackFridayStripPath("/de")).toBe(true);
    expect(isBlackFridayStripPath("/trading-journal/futures")).toBe(true);
    expect(isBlackFridayStripPath("/en/trading-journal/futures")).toBe(true);
    expect(isBlackFridayStripPath("/fr/trading-journal/futures/")).toBe(true);
    expect(isBlackFridayStripPath("/ja/trading-journal/futures")).toBe(true);
  });

  it("is off pricing and other marketing pages", () => {
    expect(isBlackFridayStripPath("/pricing")).toBe(false);
    expect(isBlackFridayStripPath("/en/pricing")).toBe(false);
    expect(isBlackFridayStripPath("/en/trading-journal")).toBe(false);
    expect(isBlackFridayStripPath("/fr/about")).toBe(false);
    expect(isBlackFridayStripPath("/en/updates")).toBe(false);
  });
});

describe("Black Friday strip copy", () => {
  const duringPlans = new Date("2026-12-01T00:00:00+01:00");
  const afterPlans = new Date("2026-12-15T00:00:00+01:00");
  const display = getBlackFridayDisplay(duringPlans);

  it("matches the ads in English and French, with no plan names", () => {
    expect(display?.phase).toBe("plans");
    const dateEn = formatBlackFridayStripUntil(display!.endsAt, "en");
    const dateFr = formatBlackFridayStripUntil(display!.endsAt, "fr");
    const en = fill(enPricing.pricing.blackFriday.bannerPlans, {
      monthly: formatBillingAmount(5, "USD", "en"),
      quarterly: formatBillingAmount(15, "USD", "en"),
      yearly: formatBillingAmount(50, "USD", "en"),
      date: dateEn,
    });
    const fr = fill(frPricing.pricing.blackFriday.bannerPlans, {
      monthly: formatBillingAmount(5, "EUR", "fr"),
      quarterly: formatBillingAmount(15, "EUR", "fr"),
      yearly: formatBillingAmount(50, "EUR", "fr"),
      date: dateFr,
    });

    expect(en).toBe(
      "Black Friday: $5/mo · $15/3 mo · $50/yr until Dec 14, same price on every renewal.",
    );
    expect(fr).toBe(
      "Black Friday : 5\u00a0€/mois · 15\u00a0€/3 mois · 50\u00a0€/an jusqu'au 14 déc., même prix à chaque renouvellement.",
    );
    expect(en).not.toMatch(/Plus|Lifetime|Unlimited/i);
    expect(fr).not.toMatch(/Plus|Lifetime|Illimité|à vie/i);
  });

  it("is hidden once the plans window ends", () => {
    expect(getBlackFridayDisplay(afterPlans)).toBeUndefined();
  });
});

describe("Black Friday strip boot script", () => {
  it("embeds the same plans window as getBlackFridayDisplay", () => {
    expect(BLACK_FRIDAY_STRIP_BOOT_WINDOW_MS).toEqual(PLANS_WINDOW_MS);
    expect(BLACK_FRIDAY_STRIP_BOOT_SCRIPT).toContain(
      String(PLANS_WINDOW_MS.startMs),
    );
    expect(BLACK_FRIDAY_STRIP_BOOT_SCRIPT).toContain(
      String(PLANS_WINDOW_MS.endExclusiveMs),
    );
    expect(BLACK_FRIDAY_STRIP_BOOT_SCRIPT).toContain(
      "/trading-journal/futures",
    );
    expect(BLACK_FRIDAY_STRIP_BOOT_SCRIPT).toContain("data-bf-strip");
    // The clock is only read inside the browser script string, not at import.
    expect(BLACK_FRIDAY_STRIP_BOOT_SCRIPT).toContain("Date.now()");
  });
});
