"use client";

import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import { useI18n } from "@/locales/client";
import { cn } from "@/lib/utils";
import type { CheckoutConsentState } from "@/lib/checkout-consent";

/**
 * EU / French B2C checkout consent: two separate, unticked-by-default boxes
 * (Terms of Service acceptance, and express request for immediate access with
 * acknowledgement of the 14-day withdrawal-right consequences). Paid actions
 * stay disabled until both are ticked.
 */
export function CheckoutConsentChecks({
  idPrefix,
  value,
  onChange,
  highlight = false,
  className,
}: {
  idPrefix: string;
  value: CheckoutConsentState;
  onChange: (next: CheckoutConsentState) => void;
  /** Show the "tick both boxes" hint (after a blocked attempt). */
  highlight?: boolean;
  className?: string;
}) {
  const t = useI18n();
  const termsId = `${idPrefix}-terms`;
  const waiverId = `${idPrefix}-waiver`;

  return (
    <div
      data-checkout-consent
      className={cn(
        "space-y-2 text-left text-[11px] leading-relaxed text-black/60 dark:text-white/60",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <Checkbox
          id={termsId}
          checked={value.terms}
          onCheckedChange={(checked) =>
            onChange({ ...value, terms: checked === true })
          }
          aria-invalid={highlight && !value.terms}
          className="mt-0.5 h-3.5 w-3.5 [&_svg]:h-3 [&_svg]:w-3"
        />
        <label htmlFor={termsId} className="cursor-pointer">
          {t("terms.checkoutConsent.termsPrefix")}
          <Link
            href="/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            {t("terms.checkoutConsent.termsLink")}
          </Link>
          {t("terms.checkoutConsent.termsSuffix")}
        </label>
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={waiverId}
          checked={value.waiver}
          onCheckedChange={(checked) =>
            onChange({ ...value, waiver: checked === true })
          }
          aria-invalid={highlight && !value.waiver}
          className="mt-0.5 h-3.5 w-3.5 [&_svg]:h-3 [&_svg]:w-3"
        />
        <label htmlFor={waiverId} className="cursor-pointer">
          {t("terms.checkoutConsent.waiver")}
        </label>
      </div>
      {highlight && !(value.terms && value.waiver) ? (
        <p role="alert" className="text-red-600 dark:text-red-400">
          {t("terms.checkoutConsent.required")}
        </p>
      ) : null}
    </div>
  );
}
