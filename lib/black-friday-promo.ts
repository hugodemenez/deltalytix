import { fromZonedTime } from "date-fns-tz";
import {
  PLUS_PLAN_PRICES,
  type BillingCurrency,
} from "./billing-plan-catalog";
import {
  resolveBackToWorkPromoCode,
  type BackToWorkPromoEnv,
} from "./back-to-work-promo";

/**
 * Black Friday / Cyber Week auto-apply for new Plus Checkout Sessions.
 *
 * Stripe promotion codes have an end time and no start time, so auto-apply
 * is date-gated here in Europe/Paris. While either phase below is active,
 * Checkout uses only the matching Black Friday promotion id. An empty env
 * var means no auto-apply for that plan. Back-to-Work is not used during
 * either phase. Outside both windows, Checkout keeps the existing
 * Back-to-Work behavior. This module does not set an end date for it.
 *
 * Windows are inclusive of the start instant and of the whole end second
 * (through 23:59:59.999). They abut and do not overlap:
 * - Lifetime: 2026-11-27 00:00:00 through 2026-11-30 23:59:59.
 *   Current list is $300 / €300 on plus_lifetime_usd / plus_lifetime_eur.
 *   The sale is $100 / €100 off the $300 / €300 list (final price $200 / 200 €).
 * - Three plans: 2026-12-01 00:00:00 through 2026-12-14 23:59:59.
 *   Final sale prices: monthly $5 / €5, quarterly $15 / €15, yearly $50 / €50
 *   ($14.99 / $30 / $70 off the $19.99 / $45 / $120 list).
 *
 * Unsuffixed env keys are USD promotion_code ids. EUR uses `*_EUR`.
 * Set the ids on Vercel. Do not commit them.
 */
export const BLACK_FRIDAY_PROMO_TIMEZONE = "Europe/Paris";

/** Current Plus Lifetime list price in minor units ($300 / €300). */
export const BLACK_FRIDAY_LIFETIME_LIST_AMOUNT_MINOR = 30_000;

export const BLACK_FRIDAY_PROMO_ENV_KEYS = [
  "STRIPE_BF_LIFETIME_PROMO",
  "STRIPE_BF_LIFETIME_PROMO_EUR",
  "STRIPE_BF_MONTHLY_PROMO",
  "STRIPE_BF_MONTHLY_PROMO_EUR",
  "STRIPE_BF_QUARTERLY_PROMO",
  "STRIPE_BF_QUARTERLY_PROMO_EUR",
  "STRIPE_BF_YEARLY_PROMO",
  "STRIPE_BF_YEARLY_PROMO_EUR",
] as const;

export type BlackFridayPromoEnvKey = (typeof BLACK_FRIDAY_PROMO_ENV_KEYS)[number];

export type BlackFridayPromoEnv = BackToWorkPromoEnv;

export type BlackFridayPromoCurrency = "usd" | "eur";

export type BlackFridayPromoPeriod =
  | "monthly"
  | "quarterly"
  | "yearly"
  | "lifetime";

export type BlackFridayPromoPhase = "lifetime" | "plans";

export type BlackFridayPromoInput = {
  lookupKey?: string | null;
  interval?: string | null;
  intervalCount?: number | null;
  currency?: string | null;
  isLifetime?: boolean;
  priceType?: string | null;
  /** Stripe Price.unit_amount in minor units. Required for the Lifetime phase. */
  unitAmount?: number | null;
};

const ENV_BY_PERIOD_AND_CURRENCY: Record<
  BlackFridayPromoCurrency,
  Record<BlackFridayPromoPeriod, BlackFridayPromoEnvKey>
> = {
  usd: {
    lifetime: "STRIPE_BF_LIFETIME_PROMO",
    monthly: "STRIPE_BF_MONTHLY_PROMO",
    quarterly: "STRIPE_BF_QUARTERLY_PROMO",
    yearly: "STRIPE_BF_YEARLY_PROMO",
  },
  eur: {
    lifetime: "STRIPE_BF_LIFETIME_PROMO_EUR",
    monthly: "STRIPE_BF_MONTHLY_PROMO_EUR",
    quarterly: "STRIPE_BF_QUARTERLY_PROMO_EUR",
    yearly: "STRIPE_BF_YEARLY_PROMO_EUR",
  },
};

const LIFETIME_WINDOW = {
  start: "2026-11-27T00:00:00",
  end: "2026-11-30T23:59:59",
} as const;

const PLANS_WINDOW = {
  start: "2026-12-01T00:00:00",
  end: "2026-12-14T23:59:59",
} as const;

/**
 * Final sale price in major units. USD and EUR use the same number.
 * Lifetime is 200 against the 300 catalog list. Monthly, quarterly, and
 * yearly are 5, 15, and 50 against the 19.99 / 45 / 120 catalog list.
 * List prices are read from PLUS_PLAN_PRICES, not copied here.
 */
export const BLACK_FRIDAY_SALE_PRICES: Record<BlackFridayPromoPeriod, number> =
  {
    lifetime: 200,
    monthly: 5,
    quarterly: 15,
    yearly: 50,
  };

const PHASE_PERIODS: Record<
  BlackFridayPromoPhase,
  readonly BlackFridayPromoPeriod[]
> = {
  lifetime: ["lifetime"],
  plans: ["monthly", "quarterly", "yearly"],
};

const SECOND_MS = 1000;

const LOOKUP_KEY =
  /^plus_(monthly|quarterly|yearly|lifetime)_(usd|eur)$/;

type SubscriptionPeriod = Exclude<BlackFridayPromoPeriod, "lifetime">;

function parisMs(local: string): number {
  return fromZonedTime(local, BLACK_FRIDAY_PROMO_TIMEZONE).getTime();
}

function inclusiveWindowMs(startLocal: string, endLocal: string): {
  startMs: number;
  endExclusiveMs: number;
} {
  return {
    startMs: parisMs(startLocal),
    endExclusiveMs: parisMs(endLocal) + SECOND_MS,
  };
}

const LIFETIME_WINDOW_MS = inclusiveWindowMs(
  LIFETIME_WINDOW.start,
  LIFETIME_WINDOW.end,
);
export const PLANS_WINDOW_MS = inclusiveWindowMs(PLANS_WINDOW.start, PLANS_WINDOW.end);

export function blackFridayPromoEnvKey(
  period: BlackFridayPromoPeriod,
  currency: BlackFridayPromoCurrency,
): BlackFridayPromoEnvKey {
  return ENV_BY_PERIOD_AND_CURRENCY[currency][period];
}

export function blackFridayPromoPhase(
  now: Date,
): BlackFridayPromoPhase | undefined {
  const nowMs = now.getTime();
  if (
    nowMs >= LIFETIME_WINDOW_MS.startMs &&
    nowMs < LIFETIME_WINDOW_MS.endExclusiveMs
  ) {
    return "lifetime";
  }
  if (nowMs >= PLANS_WINDOW_MS.startMs && nowMs < PLANS_WINDOW_MS.endExclusiveMs) {
    return "plans";
  }
  return undefined;
}

export type BlackFridayPrice = {
  listPrice: number;
  salePrice: number;
};

export type BlackFridayDisplay = {
  phase: BlackFridayPromoPhase;
  /** Last instant the active window is on, inclusive (23:59:59.999 Europe/Paris). */
  endsAt: Date;
  periods: readonly BlackFridayPromoPeriod[];
  prices: Partial<
    Record<BlackFridayPromoPeriod, Record<BillingCurrency, BlackFridayPrice>>
  >;
};

/**
 * Public-site offer for `now`. Windows and sale amounts live in this module.
 * List prices come from the Plus catalog. Returns undefined outside both
 * Paris windows. Pure: pass `now` in; do not read the clock here.
 */
export function getBlackFridayDisplay(now: Date): BlackFridayDisplay | undefined {
  const phase = blackFridayPromoPhase(now);
  if (!phase) return undefined;

  const periods = PHASE_PERIODS[phase];
  const endLocal = phase === "lifetime" ? LIFETIME_WINDOW.end : PLANS_WINDOW.end;
  const prices: BlackFridayDisplay["prices"] = {};

  for (const period of periods) {
    const listPrice = PLUS_PLAN_PRICES[period];
    const salePrice = BLACK_FRIDAY_SALE_PRICES[period];
    if (!(salePrice > 0) || !(salePrice < listPrice)) continue;

    const price = { listPrice, salePrice };
    prices[period] = { USD: price, EUR: price };
  }

  if (Object.keys(prices).length === 0) return undefined;

  return {
    phase,
    endsAt: new Date(parisMs(endLocal) + SECOND_MS - 1),
    periods,
    prices,
  };
}

/** Next instant the public offer appears, switches phase, or ends. */
export function nextBlackFridayBoundary(now: Date): Date | undefined {
  const nowMs = now.getTime();
  for (const ms of [
    LIFETIME_WINDOW_MS.startMs,
    PLANS_WINDOW_MS.startMs,
    PLANS_WINDOW_MS.endExclusiveMs,
  ]) {
    if (ms > nowMs) return new Date(ms);
  }
  return undefined;
}

/** Paris calendar date for the banner. French is `30/11`; English is `Nov 30`. */
export function formatBlackFridayUntil(endsAt: Date, locale: string): string {
  const timeZone = BLACK_FRIDAY_PROMO_TIMEZONE;
  if (locale === "fr") {
    const parts = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "2-digit",
      timeZone,
    }).formatToParts(endsAt);
    const day = parts.find((part) => part.type === "day")?.value ?? "";
    const month = parts.find((part) => part.type === "month")?.value ?? "";
    return `${day}/${month}`;
  }

  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone,
  }).format(endsAt);
}

/** Paris calendar date for the copy strip. French is `14 déc.`; English is `Dec 14`. */
export function formatBlackFridayStripUntil(endsAt: Date, locale: string): string {
  if (locale === "fr") {
    return new Intl.DateTimeFormat("fr-FR", {
      day: "numeric",
      month: "short",
      timeZone: BLACK_FRIDAY_PROMO_TIMEZONE,
    }).format(endsAt);
  }
  return formatBlackFridayUntil(endsAt, locale);
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function trimmedEnvValue(
  env: BlackFridayPromoEnv,
  key: BlackFridayPromoEnvKey,
): string | undefined {
  const raw = env[key];
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed ? trimmed : undefined;
}

function parseLookupKey(
  lookupKey: string | null | undefined,
): { period: BlackFridayPromoPeriod; currency: BlackFridayPromoCurrency } | undefined {
  const match = normalize(lookupKey).match(LOOKUP_KEY);
  if (!match) return undefined;
  return {
    period: match[1] as BlackFridayPromoPeriod,
    currency: match[2] as BlackFridayPromoCurrency,
  };
}

function agreedCurrency(
  priceCurrency: string | null | undefined,
  lookupCurrency: BlackFridayPromoCurrency,
): BlackFridayPromoCurrency | undefined {
  const raw = normalize(priceCurrency);
  if (!raw) return lookupCurrency;
  if (raw === lookupCurrency) return lookupCurrency;
  return undefined;
}

/**
 * Stripe recurring shape for the sold Plus intervals.
 * `month` + interval_count 3 is quarterly. Omitted interval means "unknown
 * here" so the lookup key can stand alone. Anything else is a mismatch.
 */
function stripeSubscriptionPeriod(
  input: BlackFridayPromoInput,
): SubscriptionPeriod | "mismatch" | undefined {
  const interval = normalize(input.interval);
  const count = input.intervalCount;

  if (count === 3) {
    if (!interval || interval === "month" || interval === "quarter") {
      return "quarterly";
    }
    return "mismatch";
  }

  if (!interval) return undefined;
  if ((count == null || count === 1) && interval === "year") return "yearly";
  if ((count == null || count === 1) && interval === "quarter") return "quarterly";
  if ((count == null || count === 1) && interval === "month") return "monthly";
  return "mismatch";
}

function isCurrentLifetimeListPrice(input: BlackFridayPromoInput): boolean {
  return input.unitAmount === BLACK_FRIDAY_LIFETIME_LIST_AMOUNT_MINOR;
}

function lifetimePriceIsOneTime(input: BlackFridayPromoInput): boolean {
  if (normalize(input.priceType) === "recurring") return false;
  const stripePeriod = stripeSubscriptionPeriod(input);
  return stripePeriod === undefined;
}

function subscriptionIntervalMatches(
  input: BlackFridayPromoInput,
  period: SubscriptionPeriod,
): boolean {
  if (input.isLifetime) return false;
  if (normalize(input.priceType) === "one_time") return false;
  if (normalize(input.lookupKey).includes("lifetime")) return false;

  const stripePeriod = stripeSubscriptionPeriod(input);
  if (stripePeriod === "mismatch") return false;
  if (stripePeriod && stripePeriod !== period) return false;
  return true;
}

/**
 * Promotion_code id to auto-apply, or undefined when the Paris window,
 * plan, currency, or env var does not match. Lifetime codes never return
 * for monthly, quarterly, or yearly. Subscription codes never return for
 * Lifetime, including older $200 / €200 Lifetime prices.
 */
export function resolveBlackFridayPromoCode(
  input: BlackFridayPromoInput,
  env: BlackFridayPromoEnv = process.env,
  now: Date = new Date(),
): string | undefined {
  const phase = blackFridayPromoPhase(now);
  if (!phase) return undefined;

  const parsed = parseLookupKey(input.lookupKey);
  if (!parsed) return undefined;

  const currency = agreedCurrency(input.currency, parsed.currency);
  if (!currency) return undefined;

  if (phase === "lifetime") {
    if (parsed.period !== "lifetime") return undefined;
    if (!isCurrentLifetimeListPrice(input)) return undefined;
    if (!lifetimePriceIsOneTime(input)) return undefined;
    return trimmedEnvValue(env, blackFridayPromoEnvKey("lifetime", currency));
  }

  if (parsed.period === "lifetime") return undefined;
  if (!subscriptionIntervalMatches(input, parsed.period)) return undefined;
  return trimmedEnvValue(env, blackFridayPromoEnvKey(parsed.period, currency));
}

export type CheckoutAutoPromoCampaign = "bf_lifetime" | "bf_plans" | "btw";

export type CheckoutAutoPromo = {
  promotionCode: string;
  campaign: CheckoutAutoPromoCampaign;
};

/**
 * Checkout auto-apply. During either Black Friday phase this is the Black
 * Friday code or nothing. Outside both windows it is the Back-to-Work code
 * or nothing. One code at most.
 */
export function resolveCheckoutAutoPromo(
  input: BlackFridayPromoInput,
  env: BlackFridayPromoEnv = process.env,
  now: Date = new Date(),
): CheckoutAutoPromo | undefined {
  const phase = blackFridayPromoPhase(now);
  if (phase) {
    const promotionCode = resolveBlackFridayPromoCode(input, env, now);
    if (!promotionCode) return undefined;
    return {
      promotionCode,
      campaign: phase === "lifetime" ? "bf_lifetime" : "bf_plans",
    };
  }

  const promotionCode = resolveBackToWorkPromoCode(input, env);
  if (!promotionCode) return undefined;
  return { promotionCode, campaign: "btw" };
}

export function resolveCheckoutAutoPromoCode(
  input: BlackFridayPromoInput,
  env: BlackFridayPromoEnv = process.env,
  now: Date = new Date(),
): string | undefined {
  return resolveCheckoutAutoPromo(input, env, now)?.promotionCode;
}
