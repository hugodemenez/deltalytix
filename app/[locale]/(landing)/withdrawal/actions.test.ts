import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { id: "user_1", email: "jane@example.com" } as { id: string; email: string } | null,
  send: vi.fn(async (): Promise<string> => "acknowledged"),
}));

vi.mock("@/server/auth", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user } }) },
  }),
}));
vi.mock("@/lib/contract-emails", () => ({
  contractLocale: (value: unknown) => (value === "fr" ? "fr" : "en"),
  sendWithdrawalEmails: mocks.send,
}));

import { submitWithdrawal } from "./actions";

describe("submitWithdrawal", () => {
  beforeEach(() => {
    mocks.user = { id: "user_1", email: "jane@example.com" };
    mocks.send.mockReset();
    mocks.send.mockResolvedValue("acknowledged");
  });

  it("acknowledges a signed-in withdrawal with a server timestamp", async () => {
    const result = await submitWithdrawal({ name: " Jane Doe ", contractReference: "Plus monthly", locale: "fr" });
    expect(result.status).toBe("ok");
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        name: "Jane Doe",
        email: "jane@example.com",
        contractReference: "Plus monthly",
        ackEmail: "jane@example.com",
        locale: "fr",
      }),
    );
  });

  it("sends the acknowledgement to the address the consumer gives", async () => {
    const result = await submitWithdrawal({ name: "Jane", ackEmail: "other@example.com", locale: "en" });
    expect(result).toMatchObject({ status: "ok", email: "other@example.com", ackSent: true });
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ ackEmail: "other@example.com", email: "jane@example.com" }));
    expect(await submitWithdrawal({ name: "Jane", ackEmail: "not-an-email", locale: "en" })).toEqual({ status: "invalid" });
  });

  it("asks signed-out visitors to sign in", async () => {
    mocks.user = null;
    expect(await submitWithdrawal({ name: "Jane", locale: "en" })).toEqual({ status: "unauthenticated" });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects an empty name and reports email failures", async () => {
    expect(await submitWithdrawal({ name: "  ", locale: "en" })).toEqual({ status: "invalid" });
    mocks.send.mockResolvedValue("failed");
    expect((await submitWithdrawal({ name: "Jane", locale: "en" })).status).toBe("error");
  });

  it("keeps a received declaration when only the acknowledgement failed", async () => {
    mocks.send.mockResolvedValue("received_ack_failed");
    expect(await submitWithdrawal({ name: "Jane", locale: "en" })).toMatchObject({ status: "ok", ackSent: false });
  });
});
