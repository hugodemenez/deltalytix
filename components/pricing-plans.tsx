"use client";

import React, {
  useEffect,
  useState,
} from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Check, AlertCircle } from "lucide-react";
import { useCurrentLocale, useI18n } from "@/locales/client";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useBillingCurrency } from "@/hooks/use-billing-currency";
import { useBlackFridayDisplay } from "@/hooks/use-black-friday-display";
import {
  BILLING_PERIODS,
  PLUS_PLAN_PRICES,
  billingLookupKey,
  billingPeriodAvailability,
  formatBillingAmount,
  isLifetimeSubscription,
  type BillingPeriod,
} from "@/lib/billing-plan-catalog";
import {
  backToWorkPeriodDisplay,
  type BackToWorkPricingDisplay,
} from "@/lib/back-to-work-promo";
import { getBackToWorkPricingDisplay } from "@/server/back-to-work-pricing";
import {
  changeBillingPlan,
  submitBillingCheckout,
} from "@/lib/billing-plan-change.client";
import { CheckoutConsentChecks } from "@/components/checkout-consent-checks";
import {
  EMPTY_CHECKOUT_CONSENT,
  isCheckoutConsentComplete,
  type CheckoutConsentState,
} from "@/lib/checkout-consent";

type Plan = {
  name: string;
  description: string;
  price: Record<BillingPeriod, number>;
  features: string[];
  isPopular?: boolean;
  isComingSoon?: boolean;
};

type Plans = {
  [key: string]: Plan;
};

function chargeMonthlyEquivalent(
  period: BillingPeriod,
  charge: number,
): number {
  if (period === "yearly") return Math.round((charge / 12) * 100) / 100;
  if (period === "quarterly") return Math.round((charge / 3) * 100) / 100;
  return charge;
}

interface PricingPlansProps {
  isModal?: boolean;
  onClose?: () => void;
  trigger?: React.ReactNode;
  promo?: BackToWorkPricingDisplay | null;
  currentSubscription?: {
    id: string;
    status: string;
    plan: {
      id: string;
      name: string;
      interval: string;
    };
  } | null;
}

export default function PricingPlans({
  isModal,
  onClose,
  trigger,
  promo: promoProp,
  currentSubscription,
}: PricingPlansProps) {
  const [chosenPeriod, setChosenPeriod] = useState<BillingPeriod | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showLifetimeConfirm, setShowLifetimeConfirm] = useState(false);
  const [pendingLookupKey, setPendingLookupKey] = useState<string>("");
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [consent, setConsent] = useState<CheckoutConsentState>(
    EMPTY_CHECKOUT_CONSENT,
  );
  const [consentHighlight, setConsentHighlight] = useState(false);
  // Exact checkout the route bounced for missing consent, so resuming keeps
  // the same price (currency included), referral and promo code.
  const [resumeCheckout, setResumeCheckout] = useState<{
    lookupKey: string;
    referral: string | null;
    promoCode: string | null;
  } | null>(null);
  const consentComplete = isCheckoutConsentComplete(consent);
  const [loadedPromo, setLoadedPromo] = useState<BackToWorkPricingDisplay | null>(
    promoProp ?? null,
  );
  const t = useI18n();
  const locale = useCurrentLocale();
  const { currency } = useBillingCurrency();
  const promo = promoProp ?? loadedPromo;
  const blackFriday = useBlackFridayDisplay();
  const billingPeriod: BillingPeriod =
    chosenPeriod ??
    (currentSubscription ? undefined : blackFriday?.periods[0]) ??
    "monthly";

  // Read referral code from URL params or localStorage on mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      import("@/lib/referral-storage").then(({ getReferralCode }) => {
        const ref = getReferralCode();
        if (ref) {
          setReferralCode(ref);
        }
      });
    }
  }, []);

  // The checkout route sends buyers back here (consent_required=true) when a
  // checkout request arrived without the Terms / withdrawal acknowledgement,
  // e.g. after signing up from an older link. Preselect their period and
  // point at the two boxes.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("consent_required") !== "true") return;
    const period = params.get("lookup_key")?.split("_")[1] as
      | BillingPeriod
      | undefined;
    // Deferred so the URL read stays a one-off sync from the address bar.
    const lookupKey = params.get("lookup_key");
    const validPeriod =
      period && (BILLING_PERIODS as readonly string[]).includes(period)
        ? period
        : null;
    const timer = window.setTimeout(() => {
      setConsentHighlight(true);
      if (validPeriod && lookupKey) {
        setChosenPeriod(validPeriod);
        setResumeCheckout({
          lookupKey,
          referral: params.get("referral"),
          promoCode: params.get("promo_code"),
        });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (promoProp !== undefined || currentSubscription) return;
    void getBackToWorkPricingDisplay().then(setLoadedPromo);
  }, [promoProp, currentSubscription]);

  // Compatibility wrappers keep full pricing behavior on the shared catalog.
  const isCurrentPlan = (lookupKey: string) => {
    const period = lookupKey.split("_")[1] as BillingPeriod;
    return (
      billingPeriodAvailability(period, currentSubscription ?? null) ===
      "current"
    );
  };

  const hasLifetimeSubscription = () => {
    return isLifetimeSubscription(currentSubscription ?? null);
  };

  // Function to check if user should be blocked from subscribing to recurring plans
  const isBlockedFromRecurring = (lookupKey: string) => {
    if (!hasLifetimeSubscription()) return false;

    const parts = lookupKey.split("_");
    const interval = parts[1]; // "yearly", "monthly", etc.

    // Block recurring plans if user has lifetime
    return ["yearly", "monthly", "quarterly"].includes(interval);
  };

  // Function to check if user should be blocked from purchasing lifetime again
  const isBlockedFromLifetime = (lookupKey: string) => {
    if (!hasLifetimeSubscription()) return false;

    const parts = lookupKey.split("_");
    const interval = parts[1]; // "yearly", "monthly", etc.

    // Block lifetime plans if user already has lifetime
    return interval === "lifetime";
  };

  // Function to handle plan switching
  const handlePlanSwitch = async (lookupKey: string) => {
    if (!consentComplete) {
      setConsentHighlight(true);
      return;
    }

    if (!currentSubscription) {
      // Only resume the bounced checkout when the card shows that exact price
      // (same period and currency); otherwise submit what the buyer sees.
      const resume =
        resumeCheckout && resumeCheckout.lookupKey === lookupKey
          ? resumeCheckout
          : null;
      submitBillingCheckout(
        lookupKey,
        resume?.referral ?? referralCode,
        locale,
        resume?.promoCode,
      );
      return;
    }

    // Check if trying to switch to the same plan
    if (isCurrentPlan(lookupKey)) {
      toast.error(t("billing.error"), {
        description: t("billing.alreadyOnPlan"),
      });
      return;
    }

    // Check if user has lifetime and is trying to switch to recurring plan
    if (isBlockedFromRecurring(lookupKey)) {
      toast.error(t("billing.error"), {
        description: t("billing.lifetimeNoDowngrade"),
      });
      return;
    }

    // Check if user already has lifetime and is trying to purchase lifetime again
    if (isBlockedFromLifetime(lookupKey)) {
      toast.error(t("billing.error"), {
        description: t("billing.lifetimeAlreadyOwned"),
      });
      return;
    }

    // Check if this is a lifetime plan - show confirmation dialog
    if (lookupKey.includes("lifetime")) {
      setPendingLookupKey(lookupKey);
      setShowLifetimeConfirm(true);
      return;
    }

    await executePlanSwitch(lookupKey);
  };

  // Function to execute the actual plan switch
  const executePlanSwitch = async (lookupKey: string) => {
    setIsLoading(true);

    try {
      const result = await changeBillingPlan({
        lookupKey,
        hasSubscription: Boolean(currentSubscription),
        referralCode,
        consentLocale: locale,
      });

      if (result.status === "switched") {
        toast.success(t("billing.planSwitched"), {
          description: t("billing.planSwitchedDescription"),
        });

        // Refresh the page to update subscription data
        window.location.reload();
      } else if (result.status === "error") {
        toast.error(t("billing.error"), {
          description: result.error,
        });
      }
    } catch {
      toast.error(t("billing.error"), {
        description: t("billing.planSwitchError"),
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Function to handle lifetime confirmation
  const handleLifetimeConfirm = async () => {
    setShowLifetimeConfirm(false);
    await executePlanSwitch(pendingLookupKey);
  };

  const plans: Plans = {
    basic: {
      name: t("pricing.basic.name"),
      description: t("pricing.basic.description"),
      price: { yearly: 0, quarterly: 0, monthly: 0, lifetime: 0 },
      features: [
        t("pricing.basic.feature1"),
        t("pricing.basic.feature2"),
        t("pricing.basic.feature3"),
        t("pricing.basic.feature6"),
        t("pricing.basic.feature7"),
        t("pricing.basic.feature8"),
        t("pricing.basic.feature9"),
        t("pricing.basic.feature10"),
        t("pricing.basic.feature11"),
        t("pricing.basic.feature12"),
      ],
    },
    plus: {
      name: t("pricing.plus.publicName"),
      description: t("pricing.plus.description"),
      price: PLUS_PLAN_PRICES,
      isPopular: true,
      features: [
        t("pricing.plus.feature1"),
        t("pricing.plus.feature2"),
        t("pricing.plus.feature6"),
      ],
    },
  };

  const freePlan = (
    <article className="flex min-h-[500px] min-w-0 flex-col rounded-sm bg-white p-5 dark:bg-black sm:p-6">
      <div>
        <div className="flex items-baseline justify-between gap-4">
          <h3 className="text-2xl font-normal tracking-tight">
            {plans.basic.name}
          </h3>
          <span className="text-2xl font-normal tabular-nums">
            {t("pricing.free.name")}
          </span>
        </div>
        <p className="mt-4 max-w-md text-sm leading-relaxed text-black/55 dark:text-white/55">
          {plans.basic.description}
        </p>
      </div>

      <div className="mt-10">
        <p className="mb-4 text-sm font-medium">{t("pricing.includes")}:</p>
        <ul className="space-y-3">
          {plans.basic.features.slice(0, 3).map((feature) => (
            <li
              key={feature}
              className="flex items-start gap-2.5 text-sm leading-relaxed"
            >
              <Check className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-auto pt-10">
        {isModal ? (
          <Button onClick={onClose} className="h-11 w-full rounded-sm active:scale-[0.96]">
            {t("pricing.keepBasic")}
          </Button>
        ) : (
          <Button asChild className="h-11 w-full rounded-sm active:scale-[0.96]">
            <Link href="/authentication">
              {t("pricing.startBasic")} <span className="ml-2">→</span>
            </Link>
          </Button>
        )}
        <p className="mt-3 text-center text-[11px] leading-relaxed text-black/45 dark:text-white/45">
          {t("terms.pricing.freePlanDisclaimer")}
          <Link href="/terms" className="underline underline-offset-2">
            {t("terms.pricing.termsOfService")}
          </Link>
        </p>
      </div>
    </article>
  );

  const bfPrice =
    currentSubscription || !blackFriday
      ? undefined
      : blackFriday.prices[billingPeriod]?.[currency];
  // Checkout never applies Back-to-Work while a Black Friday phase is on
  // (see resolveCheckoutAutoPromo), so do not advertise it then either.
  const periodOffer =
    currentSubscription || blackFriday
      ? undefined
      : backToWorkPeriodDisplay(promo, billingPeriod);
  const listMonthly =
    billingPeriod === "yearly"
      ? plans.plus.price.yearly / 12
      : billingPeriod === "quarterly"
        ? plans.plus.price.quarterly / 3
        : billingPeriod === "lifetime"
          ? plans.plus.price.lifetime
          : plans.plus.price.monthly;
  const showBfSale = bfPrice !== undefined;
  const showBtwSale = Boolean(
    periodOffer?.offerActive && periodOffer.saleMonthlyEquivalent !== undefined,
  );
  const showSale = showBfSale || showBtwSale;
  const currentPricing = bfPrice
    ? chargeMonthlyEquivalent(billingPeriod, bfPrice.salePrice)
    : (periodOffer?.saleMonthlyEquivalent ?? listMonthly);
  const strikeMonthly = bfPrice
    ? chargeMonthlyEquivalent(billingPeriod, bfPrice.listPrice)
    : listMonthly;
  const listCharge =
    billingPeriod === "yearly"
      ? plans.plus.price.yearly
      : billingPeriod === "quarterly"
        ? plans.plus.price.quarterly
        : plans.plus.price.monthly;
  const billedTotal = bfPrice?.salePrice ?? periodOffer?.saleCharge ?? listCharge;
  const strikeFormatted = formatBillingAmount(strikeMonthly, currency, locale);
  const saleFormatted = formatBillingAmount(currentPricing, currency, locale);

  const billingDetail =
    billingPeriod === "yearly"
      ? t("pricing.billedYearly", {
          total: formatBillingAmount(billedTotal, currency, locale),
        })
      : billingPeriod === "quarterly"
        ? t("pricing.billedQuarterly", {
            total: formatBillingAmount(billedTotal, currency, locale),
          })
        : billingPeriod === "lifetime"
          ? t("pricing.oneTimePayment")
          : "\u00A0";

  const billingPeriodSelector = (
    <div className="grid w-full grid-cols-2 gap-1 rounded-sm bg-black/5 p-1 dark:bg-white/5 sm:grid-cols-4">
      {(
        BILLING_PERIODS.map((period) => [
          period,
          t(`pricing.${period}` as "pricing.monthly"),
        ] as const)
      ).map(([period, label]) => (
        <button
          key={period}
          type="button"
          onClick={() => setChosenPeriod(period)}
          className={cn(
            "min-w-0 rounded-sm px-3 py-2 text-xs capitalize transition-colors duration-150 ease-out sm:min-w-24 sm:px-4",
            billingPeriod === period
              ? "bg-black text-white dark:bg-white dark:text-black"
              : "text-black/55 hover:text-black dark:text-white/55 dark:hover:text-white",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const plusPlan = (
    <article
      data-pricing-card
      className={cn(
        "relative flex min-h-[500px] min-w-0 flex-col rounded-sm bg-white p-5 dark:bg-black sm:p-6",
        showBfSale &&
          "shadow-[0_0_28px_oklch(0.2_0.01_95/0.14)] dark:shadow-[0_0_28px_oklch(0.95_0_0/0.16)]",
      )}
    >
      {showBfSale ? (
        <>
          <span
            aria-hidden
            className="pointer-events-none absolute -inset-px rounded-sm bg-gradient-to-br from-black via-neutral-500 to-black p-px dark:from-white dark:via-neutral-400 dark:to-white"
            style={{
              WebkitMask:
                "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
              WebkitMaskComposite: "xor",
              maskComposite: "exclude",
            }}
          />
          <span className="absolute top-0 right-4 z-10 -translate-y-1/2 rounded-sm bg-black px-1.5 py-0.5 text-[10px] font-medium leading-4 text-white dark:bg-white dark:text-black">
            {t("pricing.blackFriday.badge")}
          </span>
        </>
      ) : null}
      <div className="mb-6 md:hidden">
        <p className="mb-2 text-xs font-medium text-black/55 dark:text-white/55">
          {t("pricing.billingPeriod")}
        </p>
        {billingPeriodSelector}
      </div>
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-2xl font-normal tracking-tight">
              {plans.plus.name}
            </h3>
          </div>
          <div
            data-price-block
            className="flex h-8 min-w-0 flex-1 items-baseline justify-end gap-2 whitespace-nowrap"
          >
            {showSale ? (
              <span className="sr-only">
                {t(
                  showBfSale
                    ? "pricing.blackFriday.regularPrice"
                    : "pricing.backToWork.regularPrice",
                  { price: strikeFormatted },
                )}
                {". "}
                {t(
                  showBfSale
                    ? "pricing.blackFriday.offerPrice"
                    : "pricing.backToWork.offerPrice",
                  { price: saleFormatted },
                )}
              </span>
            ) : null}
            <s
              aria-hidden
              className={cn(
                "text-sm font-normal tabular-nums leading-none text-black/40 line-through decoration-black/30 dark:text-white/40 dark:decoration-white/30",
                !showSale && "invisible",
              )}
            >
              {strikeFormatted}
            </s>
            <span className="text-2xl font-normal tabular-nums leading-none">
              {saleFormatted}
            </span>
            <span
              className={cn(
                "text-sm leading-none text-black/55 dark:text-white/55",
                billingPeriod === "lifetime" && "hidden",
              )}
            >
              / {t("pricing.month")}
            </span>
          </div>
        </div>
        <p
          data-price-detail
          aria-hidden={billingPeriod === "monthly"}
          className={cn(
            "mt-2 h-4 w-full overflow-hidden text-ellipsis whitespace-nowrap text-right text-xs text-black/55 dark:text-white/55",
            billingPeriod === "monthly" && "invisible",
          )}
        >
          {billingDetail}
        </p>
        <p className="mt-4 max-w-md text-sm leading-relaxed text-black/55 dark:text-white/55">
          {plans.plus.description}
        </p>
      </div>

      <div className="mt-10">
        <p className="mb-4 text-sm font-medium">{t("pricing.fullVersion")}:</p>
        <ul className="space-y-3">
          {plans.plus.features.map((feature) => (
            <li
              key={feature}
              className="flex items-start gap-2.5 text-sm leading-relaxed"
            >
              <Check className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-auto pt-10">
        <div
          className={cn(
            "mb-4 space-y-1 border-t border-black/10 pt-3 text-[11px] leading-relaxed text-black/45 dark:border-white/10 dark:text-white/45",
            billingPeriod !== "lifetime" && "invisible",
          )}
          aria-hidden={billingPeriod !== "lifetime"}
        >
          <p>• {t("pricing.lifetimeDisclaimer1")}</p>
          <p>• {t("pricing.lifetimeDisclaimer2")}</p>
        </div>
        <div>
          {(() => {
            const lookupKey = billingLookupKey(billingPeriod, currency);
            const isCurrent = isCurrentPlan(lookupKey);
            const isBlockedRecurring = isBlockedFromRecurring(lookupKey);
            const isBlockedLifetime = isBlockedFromLifetime(lookupKey);
            const isBlocked = isBlockedRecurring || isBlockedLifetime;

            const showConsent = !isCurrent && !isBlocked;

            return (
              <>
              {showConsent ? (
                <CheckoutConsentChecks
                  idPrefix="pricing-plus"
                  value={consent}
                  onChange={(next) => {
                    setConsent(next);
                    if (isCheckoutConsentComplete(next)) {
                      setConsentHighlight(false);
                    }
                  }}
                  highlight={consentHighlight}
                  className="mb-3"
                />
              ) : null}
              <Button
                onClick={() => handlePlanSwitch(lookupKey)}
                disabled={isLoading || isCurrent || isBlocked}
                variant={isCurrent || isBlocked ? "outline" : "default"}
                className="h-11 w-full rounded-sm active:scale-[0.96]"
              >
                {isLoading
                  ? billingPeriod === "lifetime"
                    ? t("billing.lifetimeUpgrade")
                    : t("billing.switching")
                  : isCurrent
                    ? t("billing.currentPlan")
                    : isBlockedLifetime
                      ? t("billing.lifetimeOwned")
                      : isBlockedRecurring
                        ? t("billing.lifetimeActive")
                        : currentSubscription
                          ? billingPeriod === "lifetime"
                            ? t("pricing.upgradeToLifetime") ||
                              "Upgrade to Lifetime"
                            : t("billing.changePlan")
                          : t("pricing.trialPeriod")}
              </Button>
              </>
            );
          })()}

        </div>
      </div>
    </article>
  );

  const pricingContent = (
    <div>
      <div className="mx-auto mb-7 hidden max-w-xl justify-center md:flex">
        {billingPeriodSelector}
      </div>
      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-3 md:grid-cols-2">
        {freePlan}
        {plusPlan}
      </div>

      {/* Lifetime Confirmation Dialog */}
      <Dialog open={showLifetimeConfirm} onOpenChange={setShowLifetimeConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("pricing.lifetimeUpgrade.title")}</DialogTitle>
            <DialogDescription>
              {t("pricing.lifetimeUpgrade.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
              <div className="flex items-start">
                <AlertCircle className="h-5 w-5 text-yellow-600 dark:text-yellow-400 mr-3 mt-0.5 shrink-0" />
                <div className="space-y-2">
                  <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                    {t("pricing.lifetimeUpgrade.warning")}
                  </p>
                  <ul className="list-disc pl-5 space-y-1 text-sm text-yellow-700 dark:text-yellow-300">
                    <li>
                      {t("pricing.lifetimeUpgrade.warningPoints.currentPlan")}
                    </li>
                    <li>
                      {t(
                        "pricing.lifetimeUpgrade.warningPoints.immediateCancel",
                      )}
                    </li>
                    <li>
                      {t(
                        "pricing.lifetimeUpgrade.warningPoints.oneTimePayment",
                      )}
                    </li>
                  </ul>
                </div>
              </div>
            </div>

            {currentSubscription && (
              <div className="bg-muted rounded-lg p-4">
                <h4 className="font-medium mb-2">
                  {t("pricing.lifetimeUpgrade.currentSubscription")}
                </h4>
                <div className="text-sm text-muted-foreground space-y-1">
                  <p>
                    <strong>{t("billing.currentPlan")}:</strong>{" "}
                    {currentSubscription.plan.name}
                  </p>
                  <p>
                    <strong>{t("billing.billingPeriod")}:</strong>{" "}
                    {currentSubscription.plan.interval}
                  </p>
                  <p>
                    <strong>{t("billing.status.active")}:</strong>{" "}
                    {t("billing.status.active")}
                  </p>
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowLifetimeConfirm(false)}
              disabled={isLoading}
            >
              {t("pricing.lifetimeUpgrade.cancel")}
            </Button>
            <Button onClick={handleLifetimeConfirm} disabled={isLoading}>
              {isLoading
                ? t("billing.lifetimeUpgrade")
                : t("pricing.lifetimeUpgrade.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );

  if (trigger) {
    return (
      <Dialog>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent className="max-w-7xl max-h-[90vh] overflow-y-auto">
          {pricingContent}
        </DialogContent>
      </Dialog>
    );
  }

  return pricingContent;
}
