import { describe, expect, it, vi } from "vitest";

import {
  CHECKOUT_CONSENT_FIELDS,
  TERMS_VERSION,
  buildCheckoutConsentMetadata,
  checkoutConsentEntries,
  checkoutConsentQuery,
  createCheckoutSessionWithTosFallback,
  isCheckoutConsentComplete,
  parseCheckoutConsent,
  stripeCheckoutConsentParams,
  stripeTosConsentEnabled,
} from "./checkout-consent";

function params(entries: [string, string][]) {
  return new URLSearchParams(entries);
}

describe("parseCheckoutConsent", () => {
  it("accepts only when both the Terms and the waiver fields are present", () => {
    expect(parseCheckoutConsent(params(checkoutConsentEntries("fr")))).toEqual({
      accepted: true,
      locale: "fr",
      termsVersion: TERMS_VERSION,
    });
    expect(parseCheckoutConsent(params([])).accepted).toBe(false);
    expect(
      parseCheckoutConsent(params([[CHECKOUT_CONSENT_FIELDS.terms, "true"]])).accepted,
    ).toBe(false);
    expect(
      parseCheckoutConsent(params([[CHECKOUT_CONSENT_FIELDS.waiver, "accepted"]])).accepted,
    ).toBe(false);
    expect(
      parseCheckoutConsent(
        params([
          [CHECKOUT_CONSENT_FIELDS.terms, "on"],
          [CHECKOUT_CONSENT_FIELDS.waiver, "accepted"],
        ]),
      ).accepted,
    ).toBe(false);
  });

  it("reads FormData too and normalizes locale and version", () => {
    const form = new FormData();
    for (const [k, v] of checkoutConsentEntries("en-GB")) form.append(k, v);
    form.set(CHECKOUT_CONSENT_FIELDS.version, "not-a-date");
    expect(parseCheckoutConsent(form)).toEqual({
      accepted: true,
      locale: "en",
      termsVersion: TERMS_VERSION,
    });
  });
});

describe("checkoutConsentQuery", () => {
  it("round-trips an accepted consent and drops a missing one", () => {
    const consent = parseCheckoutConsent(params(checkoutConsentEntries("fr")));
    const query = checkoutConsentQuery(consent);
    expect(query.startsWith("&")).toBe(true);
    expect(parseCheckoutConsent(new URLSearchParams(query.slice(1)))).toEqual(consent);
    expect(checkoutConsentQuery({ ...consent, accepted: false })).toBe("");
  });
});

describe("buildCheckoutConsentMetadata", () => {
  it("records timestamp, version and locale as Stripe-safe strings", () => {
    const now = new Date("2026-12-13T11:00:00.000Z");
    const metadata = buildCheckoutConsentMetadata(
      { accepted: true, locale: "fr", termsVersion: TERMS_VERSION },
      now,
    );
    expect(metadata).toMatchObject({
      terms_accepted: "true",
      withdrawal_waiver_accepted: "true",
      immediate_access_requested: "true",
      terms_version: TERMS_VERSION,
      consent_accepted_at: "2026-12-13T11:00:00.000Z",
      consent_locale: "fr",
    });
    for (const [key, value] of Object.entries(metadata)) {
      expect(key.length).toBeLessThanOrEqual(40);
      expect(typeof value).toBe("string");
      expect(value.length).toBeLessThanOrEqual(500);
    }
  });

  it("refuses to build proof without consent", () => {
    expect(() =>
      buildCheckoutConsentMetadata({ accepted: false, locale: "en", termsVersion: TERMS_VERSION }),
    ).toThrow();
  });
});

describe("isCheckoutConsentComplete", () => {
  it("requires both boxes", () => {
    expect(isCheckoutConsentComplete({ terms: true, waiver: true })).toBe(true);
    expect(isCheckoutConsentComplete({ terms: true, waiver: false })).toBe(false);
    expect(isCheckoutConsentComplete({ terms: false, waiver: true })).toBe(false);
    expect(isCheckoutConsentComplete(null)).toBe(false);
  });
});

describe("stripeCheckoutConsentParams", () => {
  const consent = { accepted: true, locale: "fr" as const, termsVersion: TERMS_VERSION };

  it("adds only the submit text unless the Stripe Terms checkbox is enabled", () => {
    const result = stripeCheckoutConsentParams(consent, "https://deltalytix.app/", {});
    expect(result.consent_collection).toBeUndefined();
    const text = result.custom_text as { submit: { message: string } };
    expect(text.submit.message).toMatch(/rétractation/);
    expect(text.submit.message.length).toBeLessThanOrEqual(1200);
    expect(stripeTosConsentEnabled({})).toBe(false);
  });

  it("requires Stripe's Terms checkbox when the env flag is on", () => {
    const result = stripeCheckoutConsentParams(consent, "https://deltalytix.app/", {
      STRIPE_CHECKOUT_TOS_CONSENT_ENABLED: "true",
    });
    expect(result.consent_collection).toEqual({ terms_of_service: "required" });
    const text = result.custom_text as {
      terms_of_service_acceptance: { message: string };
    };
    expect(text.terms_of_service_acceptance.message).toContain(
      "https://deltalytix.app/fr/terms",
    );
    expect(text.terms_of_service_acceptance.message.length).toBeLessThanOrEqual(1200);
  });
});

describe("createCheckoutSessionWithTosFallback", () => {
  it("retries without Stripe's Terms checkbox when no Terms URL is configured", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("You cannot collect consent to your terms of service unless a URL is set in the Stripe Dashboard."),
      )
      .mockResolvedValueOnce({ id: "cs_1" });
    const session = await createCheckoutSessionWithTosFallback(create, {
      consent_collection: { terms_of_service: "required" },
      custom_text: { submit: { message: "x" }, terms_of_service_acceptance: { message: "y" } },
      metadata: { withdrawal_waiver_accepted: "true" },
    });
    expect(session).toEqual({ id: "cs_1" });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toEqual({
      custom_text: { submit: { message: "x" } },
      metadata: { withdrawal_waiver_accepted: "true" },
    });
  });

  it("rethrows unrelated errors", async () => {
    const create = vi.fn().mockRejectedValue(new Error("No such price"));
    await expect(
      createCheckoutSessionWithTosFallback(create, {
        consent_collection: { terms_of_service: "required" },
      }),
    ).rejects.toThrow("No such price");
    expect(create).toHaveBeenCalledTimes(1);
  });
});
