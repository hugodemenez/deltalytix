import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sessionsCreate: vi.fn() }));

vi.mock("@/server/auth", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user_1", email: "team@example.com" } } }) },
  }),
  getWebsiteURL: async () => "https://deltalytix.app/",
}));
vi.mock("@/server/stripe", () => ({
  stripe: {
    customers: { list: vi.fn(async () => ({ data: [{ id: "cus_1" }] })), create: vi.fn() },
    prices: { list: vi.fn(async () => ({ data: [{ id: "price_team" }] })) },
    checkout: { sessions: { create: mocks.sessionsCreate } },
  },
}));

import { POST } from "./route";
import { checkoutConsentEntries } from "@/lib/checkout-consent";

function request(entries: [string, string][]) {
  const form = new FormData();
  for (const [k, v] of entries) form.append(k, v);
  return new Request("https://deltalytix.app/api/stripe/create-team-checkout-session", {
    method: "POST",
    body: form,
  });
}

describe("create-team-checkout-session consent enforcement", () => {
  beforeEach(() => {
    mocks.sessionsCreate.mockReset();
    mocks.sessionsCreate.mockResolvedValue({ id: "cs_team", url: "https://checkout.stripe.com/c/pay/cs_team" });
  });

  it("rejects checkout without consent", async () => {
    const res = await POST(request([["teamName", "Desk"]]));
    expect(res.status).toBe(400);
    expect(mocks.sessionsCreate).not.toHaveBeenCalled();
  });

  it("stores consent on the session and the subscription", async () => {
    const res = await POST(request([["teamName", "Desk"], ...checkoutConsentEntries("en")]));
    expect(res.status).toBe(303);
    const params = mocks.sessionsCreate.mock.calls[0][0];
    expect(params.metadata.withdrawal_waiver_accepted).toBe("true");
    expect(params.subscription_data.metadata.terms_version).toBeTruthy();
    expect(params.custom_text.submit.message).toMatch(/withdrawal/);
  });
});
