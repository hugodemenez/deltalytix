import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { id: "user_1", email: "Owner@Example.com" } as { id: string; email: string } | null,
  customerEmail: "owner@example.com",
  update: vi.fn(),
  sendCancellation: vi.fn(async () => true),
}));

vi.mock("@/server/auth", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user } }) },
  }),
}));
vi.mock("@/server/stripe", () => ({
  stripe: {
    subscriptions: {
      retrieve: vi.fn(async () => ({ id: "sub_1", customer: { id: "cus_1", email: mocks.customerEmail }, items: { data: [{ current_period_end: 1_800_000_000 }] } })),
      update: mocks.update,
    },
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: vi.fn(async () => ({ language: "fr" })) } },
}));
vi.mock("@/lib/contract-emails", () => ({
  contractLocale: (value: unknown) => (value === "fr" ? "fr" : "en"),
  sendCancellationConfirmationEmail: mocks.sendCancellation,
}));

import { updateSubscription } from "./billing";

describe("updateSubscription", () => {
  beforeEach(() => {
    mocks.user = { id: "user_1", email: "Owner@Example.com" };
    mocks.customerEmail = "owner@example.com";
    mocks.update.mockReset();
    mocks.update.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ current_period_end: 1_800_000_000 }] },
    });
    mocks.sendCancellation.mockClear();
  });

  it("cancels at period end and confirms the end date by email", async () => {
    expect(await updateSubscription("cancel", "sub_1", undefined, "Jane Doe", 1_800_000_000)).toEqual({ success: true, confirmationSent: true });
    expect(mocks.update).toHaveBeenCalledWith("sub_1", { cancel_at_period_end: true });
    expect(mocks.sendCancellation).toHaveBeenCalledWith(
      "Owner@Example.com",
      expect.objectContaining({
        locale: "fr",
        subscriptionId: "sub_1",
        endsAt: new Date(1_800_000_000 * 1000).toISOString(),
      }),
    );
  });

  it("sends the confirmation to the address the consumer gives", async () => {
    await updateSubscription("cancel", "sub_1", "me@example.org", "Jane Doe", 1_800_000_000);
    expect(mocks.sendCancellation).toHaveBeenCalledWith("me@example.org", expect.anything());
    expect((await updateSubscription("cancel", "sub_1", "nope", "Jane Doe", 1_800_000_000)).success).toBe(false);
  });

  it("refuses to change someone else's subscription", async () => {
    mocks.customerEmail = "victim@example.com";
    expect((await updateSubscription("cancel", "sub_1", undefined, "Jane Doe", 1_800_000_000)).success).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sendCancellation).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mocks.user = null;
    expect((await updateSubscription("resume", "sub_1")).success).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("requires a name to identify the cancellation request", async () => {
    expect(await updateSubscription("cancel", "sub_1")).toEqual({ success: false, error: "Name required" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("tells the caller when the confirmation email could not be sent", async () => {
    mocks.sendCancellation.mockResolvedValueOnce(false);
    expect(await updateSubscription("cancel", "sub_1", undefined, "Jane Doe", 1_800_000_000)).toEqual({ success: true, confirmationSent: false });
    expect(mocks.update).toHaveBeenCalled();
  });

  it("refuses a cancellation when the period changed since the review", async () => {
    expect(await updateSubscription("cancel", "sub_1", undefined, "Jane Doe", 1_700_000_000)).toEqual({ success: false, error: "Period changed" });
    expect(await updateSubscription("cancel", "sub_1", undefined, "Jane Doe")).toEqual({ success: false, error: "Period changed" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("undoes the cancellation if a renewal slipped in before Stripe applied it", async () => {
    mocks.update.mockResolvedValueOnce({ id: "sub_1", cancel_at: null, items: { data: [{ current_period_end: 1_900_000_000 }] } });
    expect(await updateSubscription("cancel", "sub_1", undefined, "Jane Doe", 1_800_000_000)).toEqual({ success: false, error: "Period changed" });
    expect(mocks.update).toHaveBeenLastCalledWith("sub_1", { cancel_at_period_end: false });
    expect(mocks.sendCancellation).not.toHaveBeenCalled();
  });
});
