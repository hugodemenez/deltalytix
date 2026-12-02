import { describe, expect, it } from "vitest";
import { getBlackFridayDisplay } from "@/lib/black-friday-promo";
import { getCompareCopy } from "./compare-copy";
import { resolveCompareHubLede } from "./compare-price-lede";

const at = (iso: string) => getBlackFridayDisplay(new Date(iso));

describe("resolveCompareHubLede", () => {
  it("quotes the sale monthly price inside the Dec 1-14 Paris window", () => {
    const display = at("2026-12-02T12:00:00+01:00");
    expect(display?.phase).toBe("plans");

    expect(resolveCompareHubLede("en", display, "USD")).toBe(
      "Unlimited from $5/mo until Dec 14, when you need more than 2 weeks. Or Lifetime.",
    );
    expect(resolveCompareHubLede("fr", display, "EUR")).toBe(
      "Illimité à partir de 5\u00a0€/mois jusqu'au 14 déc., quand vous avez besoin de plus de 2 semaines. Ou Lifetime.",
    );
  });

  it("follows the billing currency like the strip", () => {
    const display = at("2026-12-02T12:00:00+01:00");
    expect(resolveCompareHubLede("en", display, "EUR")).toContain("€5/mo");
    expect(resolveCompareHubLede("fr", display, "USD")).toContain("$US/mois");
  });

  it("is on from the first and through the last second of the window", () => {
    expect(at("2026-12-01T00:00:00+01:00")?.phase).toBe("plans");
    const last = at("2026-12-14T23:59:59+01:00");
    expect(last?.phase).toBe("plans");
    expect(resolveCompareHubLede("en", last, "USD")).toContain("$5/mo until Dec 14");
  });

  it("reverts to the regular 19.99 wording after the window or before it", () => {
    const after = at("2026-12-15T00:00:00+01:00");
    expect(after).toBeUndefined();
    expect(resolveCompareHubLede("en", after, "USD")).toBe(
      getCompareCopy("en").hub.afterLede,
    );
    expect(resolveCompareHubLede("fr", null, "EUR")).toBe(
      getCompareCopy("fr").hub.afterLede,
    );
    expect(resolveCompareHubLede("en", undefined, "USD")).toContain("19.99/month");
    expect(resolveCompareHubLede("fr", null, "EUR")).toContain("19,99 €/mois");
  });
});
