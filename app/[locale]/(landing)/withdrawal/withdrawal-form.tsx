"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentLocale, useI18n } from "@/locales/landing-client";
import { submitWithdrawal, type WithdrawalResult } from "./actions";

export function WithdrawalForm() {
  const t = useI18n();
  const locale = useCurrentLocale();
  const [name, setName] = useState("");
  const [reference, setReference] = useState("");
  const [ackEmail, setAckEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<WithdrawalResult | null>(null);

  if (result?.status === "ok") {
    const date = new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", {
      dateStyle: "long",
      timeStyle: "long",
      timeZone: "Europe/Paris",
    }).format(new Date(result.submittedAt));
    return (
      <p role="status" className="rounded-sm border p-4 text-sm">
        {result.ackSent
          ? t("terms.withdrawalFunction.success", { date, email: result.email })
          : t("terms.withdrawalFunction.successAckPending", { date, email: result.email })}
      </p>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim()) {
          setResult({ status: "invalid" });
          return;
        }
        setPending(true);
        try {
          setResult(
            await submitWithdrawal({
              name,
              contractReference: reference,
              ackEmail,
              locale,
            }),
          );
        } catch {
          setResult({ status: "error" });
        } finally {
          setPending(false);
        }
      }}
    >
      <div className="space-y-1.5">
        <label htmlFor="withdrawal-name" className="text-sm font-medium">
          {t("terms.withdrawalFunction.nameLabel")}
        </label>
        <Input
          id="withdrawal-name"
          value={name}
          maxLength={200}
          autoComplete="name"
          onChange={(event) => setName(event.target.value)}
          className="text-base sm:text-sm"
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="withdrawal-reference" className="text-sm font-medium">
          {t("terms.withdrawalFunction.contractLabel")}
        </label>
        <Input
          id="withdrawal-reference"
          value={reference}
          maxLength={500}
          onChange={(event) => setReference(event.target.value)}
          className="text-base sm:text-sm"
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="withdrawal-ack-email" className="text-sm font-medium">
          {t("terms.withdrawalFunction.ackEmailLabel")}
        </label>
        <Input
          id="withdrawal-ack-email"
          type="email"
          value={ackEmail}
          maxLength={254}
          autoComplete="email"
          onChange={(event) => setAckEmail(event.target.value)}
          className="text-base sm:text-sm"
        />
      </div>
      {result?.status === "invalid" ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {t("terms.withdrawalFunction.nameRequired")}
        </p>
      ) : null}
      {result?.status === "unauthenticated" ? (
        <p role="alert" className="text-sm">
          {t("terms.withdrawalFunction.signInRequired")}{" "}
          <Link
            href={"/authentication?next=" + encodeURIComponent("/" + locale + "/withdrawal")}
            className="underline underline-offset-2"
          >
            {t("terms.withdrawalFunction.signIn")}
          </Link>
        </p>
      ) : null}
      {result?.status === "error" ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {t("terms.withdrawalFunction.error")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="h-11 rounded-sm">
        {pending
          ? t("terms.withdrawalFunction.submitting")
          : t("terms.withdrawalFunction.confirm")}
      </Button>
    </form>
  );
}
