import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { id: "user_1", email: "buyer@example.com" } as { id: string; email: string } | null,
  sessionsCreate: vi.fn(),
}));

vi.mock("@/server/auth", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user } }) },
  }),
  getWebsiteURL: async () => "https://deltalytix.app/",
}));

vi.mock("@/server/stripe", () => ({
  stripe: {
    customers: {
      list: vi.fn(async () => ({ data: [{ id: "cus_1" }] })),
      create: vi.fn(),
    },
    subscriptions: { list: vi.fn(async () => ({ data: [] })) },
    prices: {
      list: vi.fn(async ({ lookup_keys }: { lookup_keys: string[] }) => ({
        data: [
          lookup_keys[0].includes("lifetime")
            ? {
                id: "price_life",
                type: "one_time",
                lookup_key: lookup_keys[0],
                currency: "eur",
                unit_amount: 30000,
                recurring: null,
                product: { name: "Plus" },
              }
            : {
                id: "price_month",
                type: "recurring",
                lookup_key: lookup_keys[0],
                currency: "eur",
                unit_amount: 2900,
                recurring: { interval: "month", interval_count: 1 },
                product: { name: "Plus" },
              },
        ],
      })),
    },
    checkout: { sessions: { create: mocks.sessionsCreate } },
  },
}));

vi.mock("@/server/subscription", () => ({
  getSubscriptionDetails: async () => null,
}));
vi.mock("@/server/referral", () => ({ getReferralBySlug: async () => null }));
vi.mock("@/lib/posthog-server", () => ({
  capturePostHogEvent: vi.fn(async () => undefined),
  hasAnalyticsConsent: async () => false,
  hasDeniedAnalyticsCookie: async () => false,
  readRequestCountry: async () => null,
}));
vi.mock("@/lib/attribution-server", () => ({
  pendingPurchaseSetCookieHeader: () => "pending=1; Path=/",
  readAttributionFromCookies: async () => null,
}));
vi.mock("@/lib/black-friday-promo", () => ({
  resolveCheckoutAutoPromo: () => null,
}));

import { GET, POST } from "./route";
import { checkoutConsentEntries } from "@/lib/checkout-consent";

function postRequest(entries: [string, string][]) {
  const form = new FormData();
  for (const [k, v] of entries) form.append(k, v);
  return new Request("https://deltalytix.app/api/stripe/create-checkout-session", {
    method: "POST",
    body: form,
  });
}

describe("create-checkout-session consent enforcement", () => {
  beforeEach(() => {
    mocks.user = { id: "user_1", email: "buyer@example.com" };
    mocks.sessionsCreate.mockReset();
    mocks.sessionsCreate.mockImplementation(async (params: Record<string, unknown>) => ({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
      amount_total: 2900,
      currency: "eur",
      params,
    }));
    delete process.env.STRIPE_CHECKOUT_TOS_CONSENT_ENABLED;
  });

  it("rejects a POST without consent and never creates a Stripe session", async () => {
    const res = await POST(postRequest([["lookup_key", "plus_monthly_eur"]]));
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/pricing");
    expect(location.searchParams.get("consent_required")).toBe("true");
    expect(location.searchParams.get("lookup_key")).toBe("plus_monthly_eur");
    expect(mocks.sessionsCreate).not.toHaveBeenCalled();
  });

  it("rejects a GET (post-signup hop) without consent", async () => {
    const res = await GET(
      new Request(
        "https://deltalytix.app/api/stripe/create-checkout-session?lookup_key=plus_lifetime_eur&signup=success",
      ),
    );
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/pricing");
    expect(location.searchParams.get("consent_required")).toBe("true");
    expect(location.searchParams.get("signup")).toBe("success");
    expect(mocks.sessionsCreate).not.toHaveBeenCalled();
  });

  it("records consent metadata on subscription checkouts", async () => {
    const before = Date.now();
    const res = await POST(
      postRequest([["lookup_key", "plus_monthly_eur"], ...checkoutConsentEntries("fr")]),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    expect(mocks.sessionsCreate).toHaveBeenCalledTimes(1);
    const params = mocks.sessionsCreate.mock.calls[0][0];
    expect(params.mode).toBe("subscription");
    expect(params.metadata).toMatchObject({
      plan: "plus_monthly_eur",
      terms_accepted: "true",
      withdrawal_waiver_accepted: "true",
      consent_locale: "fr",
    });
    const at = Date.parse(params.metadata.consent_accepted_at);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(params.subscription_data.metadata.withdrawal_waiver_accepted).toBe("true");
    expect(params.custom_text.submit.message).toMatch(/rétractation/);
    expect(params.consent_collection).toBeUndefined();
  });

  it("records consent metadata on Lifetime one-time payments", async () => {
    await POST(
      postRequest([["lookup_key", "plus_lifetime_eur"], ...checkoutConsentEntries("en")]),
    );
    const params = mocks.sessionsCreate.mock.calls[0][0];
    expect(params.mode).toBe("payment");
    expect(params.metadata.withdrawal_waiver_accepted).toBe("true");
    expect(params.payment_intent_data.metadata.terms_accepted).toBe("true");
    expect(params.custom_text.submit.message).toMatch(/withdrawal/);
  });

  it("enables Stripe's own Terms checkbox only behind the env flag", async () => {
    process.env.STRIPE_CHECKOUT_TOS_CONSENT_ENABLED = "true";
    await POST(
      postRequest([["lookup_key", "plus_monthly_eur"], ...checkoutConsentEntries("en")]),
    );
    const params = mocks.sessionsCreate.mock.calls[0][0];
    expect(params.consent_collection).toEqual({ terms_of_service: "required" });
  });

  it("forwards consent through the sign-in redirect for signed-out buyers", async () => {
    mocks.user = null;
    const res = await POST(
      postRequest([["lookup_key", "plus_monthly_eur"], ...checkoutConsentEntries("fr")]),
    );
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/authentication");
    expect(location.searchParams.get("withdrawal_waiver")).toBe("accepted");
    expect(location.searchParams.get("terms_accepted")).toBe("true");
    expect(location.searchParams.get("consent_locale")).toBe("fr");

    const withoutConsent = await POST(postRequest([["lookup_key", "plus_monthly_eur"]]));
    const plain = new URL(withoutConsent.headers.get("location")!);
    expect(plain.searchParams.get("withdrawal_waiver")).toBeNull();
  });
});
