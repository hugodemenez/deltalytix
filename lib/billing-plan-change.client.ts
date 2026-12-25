"use client";

import { switchSubscriptionPlan } from "@/server/billing";
import { checkoutConsentEntries } from "@/lib/checkout-consent";

function appendHidden(form: HTMLFormElement, name: string, value: string) {
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = name;
  input.value = value;
  form.appendChild(input);
}

/**
 * Posts to the checkout route. Callers must only invoke this once the buyer
 * ticked both consent boxes (Terms + withdrawal-right acknowledgement); the
 * route rejects requests without these fields.
 */
export function submitBillingCheckout(
  lookupKey: string,
  referralCode: string | null | undefined,
  consentLocale: string,
  promoCode?: string | null,
) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/stripe/create-checkout-session";

  appendHidden(form, "lookup_key", lookupKey);
  if (referralCode) {
    appendHidden(form, "referral", referralCode);
  }
  if (promoCode) {
    appendHidden(form, "promo_code", promoCode);
  }
  for (const [name, value] of checkoutConsentEntries(consentLocale)) {
    appendHidden(form, name, value);
  }

  document.body.appendChild(form);
  form.submit();
}

export type BillingPlanChangeResult =
  | { status: "redirecting" }
  | { status: "switched" }
  | { status: "error"; error: string };

/**
 * Shared plan transition path used by PricingPlans and the dashboard sheet.
 * New customers enter Checkout; existing recurring subscribers use Stripe's
 * subscription switch action, which returns to Checkout for Lifetime.
 */
export async function changeBillingPlan({
  lookupKey,
  hasSubscription,
  referralCode,
  consentLocale,
}: {
  lookupKey: string;
  hasSubscription: boolean;
  referralCode?: string | null;
  /** Locale the consent boxes were shown in; only call after both are ticked. */
  consentLocale: string;
}): Promise<BillingPlanChangeResult> {
  if (!hasSubscription) {
    submitBillingCheckout(lookupKey, referralCode, consentLocale);
    return { status: "redirecting" };
  }

  const result = await switchSubscriptionPlan(lookupKey);
  if (result.success) {
    return { status: "switched" };
  }

  if ("requiresCheckout" in result && result.requiresCheckout) {
    submitBillingCheckout(result.lookupKey || lookupKey, referralCode, consentLocale);
    return { status: "redirecting" };
  }

  return {
    status: "error",
    error: result.error || "Failed to switch plan",
  };
}
