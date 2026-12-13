"use server";

import { createClient } from "@/server/auth";
import { contractLocale, sendWithdrawalEmails } from "@/lib/contract-emails";

export type WithdrawalResult =
  | { status: "ok"; submittedAt: string; email: string }
  | { status: "unauthenticated" }
  | { status: "invalid" }
  | { status: "error" };

const MAX_NAME = 200;
const MAX_REFERENCE = 500;

/**
 * Online withdrawal function (Code de la consommation L221-21 and D221-5,
 * in force since 19 June 2026). The consumer confirms the withdrawal; we
 * acknowledge receipt by email (durable medium) with the content and the
 * date and time of the request, and copy our inbox to process the refund.
 */
export async function submitWithdrawal(input: {
  name: string;
  contractReference?: string;
  locale: string;
}): Promise<WithdrawalResult> {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const contractReference =
    typeof input?.contractReference === "string" ? input.contractReference.trim() : "";
  if (!name || name.length > MAX_NAME || contractReference.length > MAX_REFERENCE) {
    return { status: "invalid" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) {
    return { status: "unauthenticated" };
  }

  const submittedAt = new Date().toISOString();
  console.info("[withdrawal] request received", { userId: user.id, submittedAt });
  const sent = await sendWithdrawalEmails({
    userId: user.id,
    name,
    email: user.email,
    contractReference,
    submittedAt,
    locale: contractLocale(input?.locale),
  });
  if (!sent) {
    return { status: "error" };
  }
  return { status: "ok", submittedAt, email: user.email };
}
