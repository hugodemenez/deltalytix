import { describe, expect, it } from "vitest";

import {
  buildCancellationConfirmationEmail,
  buildCheckoutConfirmationEmail,
  buildWithdrawalAcknowledgementEmail,
  contractLocale,
} from "./contract-emails";

const base = {
  sessionId: "cs_test_1",
  planLabel: "Plus · month",
  amountTotal: 2900,
  currency: "eur",
  completedAt: "2026-12-13T11:00:00.000Z",
  consentAcceptedAt: "2026-12-13T10:59:00.000Z",
  termsVersion: "2026-12-13",
  websiteOrigin: "https://www.deltalytix.app/",
};

describe("buildCheckoutConfirmationEmail", () => {
  it("confirms the contract, the immediate-start request and the withdrawal route (FR)", () => {
    const email = buildCheckoutConfirmationEmail({ ...base, locale: "fr", mode: "subscription" });
    expect(email.subject).toMatch(/Confirmation/);
    expect(email.text).toContain("cs_test_1");
    expect(email.text).toContain("version du 2026-12-13");
    expect(email.text).toContain("commence immédiatement");
    expect(email.text).toContain("L221-25");
    expect(email.text).toContain("https://www.deltalytix.app/fr/withdrawal");
    expect(email.text).toContain("Modèle de formulaire de rétractation");
    expect(email.text).toMatch(/renouvelé automatiquement/);
    expect(email.text).toContain("Adresse du consommateur");
  });

  it("states the recurring amount and stays neutral for sessions without recorded consent", () => {
    const email = buildCheckoutConfirmationEmail({
      ...base,
      locale: "en",
      mode: "subscription",
      consentAcceptedAt: null,
      recurringAmount: 2900,
      recurringInterval: "month",
    });
    expect(email.text).toContain("€29.00 / month");
    expect(email.text).not.toContain("expressly requested");
    expect(email.text).not.toContain("L221-25");
  });

  it("describes Lifetime as non-renewing and escapes HTML (EN)", () => {
    const email = buildCheckoutConfirmationEmail({
      ...base,
      locale: "en",
      mode: "payment",
      planLabel: "<b>Plus</b> · lifetime",
    });
    expect(email.text).toMatch(/does not renew/);
    expect(email.text).toContain("https://www.deltalytix.app/en/terms");
    expect(email.html).not.toContain("<b>Plus</b>");
    expect(email.html).toContain("&lt;b&gt;Plus&lt;/b&gt;");
  });
});

describe("buildWithdrawalAcknowledgementEmail", () => {
  it("includes the request content and its date and time", () => {
    const email = buildWithdrawalAcknowledgementEmail({
      locale: "en",
      name: "Jane Doe",
      email: "jane@example.com",
      contractReference: "",
      submittedAt: "2026-12-13T11:00:00.000Z",
    });
    expect(email.text).toContain("Jane Doe");
    expect(email.text).toContain("jane@example.com");
    expect(email.text).toContain("(not specified)");
    expect(email.text).toMatch(/13 December 2026/);
  });
});

describe("buildCancellationConfirmationEmail", () => {
  it("states receipt, end date and effects", () => {
    const email = buildCancellationConfirmationEmail({
      locale: "fr",
      subscriptionId: "sub_1",
      receivedAt: "2026-12-13T11:00:00.000Z",
      endsAt: "2027-01-13T11:00:00.000Z",
    });
    expect(email.text).toContain("sub_1");
    expect(email.text).toMatch(/13 janvier 2027/);
    expect(email.text).toMatch(/Effets de la résiliation/);
  });
});

describe("contractLocale", () => {
  it("defaults to English", () => {
    expect(contractLocale("fr-FR")).toBe("fr");
    expect(contractLocale(undefined)).toBe("en");
    expect(contractLocale("de")).toBe("en");
  });
});

describe("promotion schedule", () => {
  it("states the promotional periods and the regular renewal price", async () => {
    const { promotionSchedule, buildCheckoutConfirmationEmail } = await import("./contract-emails");
    expect(promotionSchedule({ percent_off: 50, duration: "repeating", duration_in_months: 3 }, 2900, "eur", "month")).toEqual({ amount: 1450, periods: 3 });
    expect(promotionSchedule({ percent_off: 20, duration: "repeating", duration_in_months: 3 }, 30000, "eur", "year")).toEqual({ amount: 24000, periods: 1 });
    expect(promotionSchedule({ amount_off: 500, currency: "eur", duration: "once" }, 2900, "eur", "month")).toEqual({ amount: 2400, periods: 1 });
    expect(promotionSchedule({ amount_off: 500, currency: "usd", duration: "forever" }, 2900, "eur", "month")).toBeNull();
    expect(promotionSchedule({ percent_off: 10, duration: "forever" }, 2900, "eur", "month")).toEqual({ amount: 2610, periods: null });
    const email = buildCheckoutConfirmationEmail({
      locale: "en", sessionId: "cs_1", mode: "subscription", planLabel: "Plus · month",
      amountTotal: 1450, currency: "eur", completedAt: "2026-12-13T10:00:00.000Z",
      consentAcceptedAt: "2026-12-13T09:59:00.000Z", termsVersion: "2026-12-13",
      websiteOrigin: "https://www.deltalytix.app", recurringAmount: 2900, recurringInterval: "month",
      promotion: { amount: 1450, periods: 3 },
    });
    expect(email.text).toContain("applies to the first 3 billing periods");
    expect(email.text).toContain("29.00");
    expect(email.text).toContain("may have to pay");
  });
});
