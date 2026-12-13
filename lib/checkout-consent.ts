/**
 * EU / French B2C checkout consent (Code de la consommation L221-18, L221-25,
 * L221-28 1° and 13°).
 *
 * Every paid checkout must carry an explicit, unticked-by-default user action
 * that (a) accepts the Terms of Service and (b) expressly requests immediate
 * access while acknowledging the consequence for the 14-day withdrawal right.
 * The client forwards that action as form / query fields, the checkout route
 * rejects requests without it, and the proof is stored on the Stripe Checkout
 * Session (plus the resulting Subscription / PaymentIntent) as metadata.
 */

/** Bump whenever the Terms of Service text changes materially. */
export const TERMS_VERSION = "2026-12-13";

export const CHECKOUT_CONSENT_FIELDS = {
  terms: "terms_accepted",
  waiver: "withdrawal_waiver",
  version: "terms_version",
  locale: "consent_locale",
} as const;

export const CHECKOUT_CONSENT_VALUES = {
  terms: "true",
  waiver: "accepted",
} as const;

export type ConsentLocale = "en" | "fr";

export type CheckoutConsent = {
  accepted: boolean;
  locale: ConsentLocale;
  /** Terms version the client displayed. Falls back to the current version. */
  termsVersion: string;
};

type ParamSource = { get(name: string): unknown };

function readString(source: ParamSource, name: string): string | null {
  const value = source.get(name);
  return typeof value === "string" ? value.trim() : null;
}

export function normalizeConsentLocale(value: unknown): ConsentLocale {
  return typeof value === "string" && value.toLowerCase().startsWith("fr")
    ? "fr"
    : "en";
}

/**
 * Reads the consent fields from FormData or URLSearchParams. Both the Terms
 * acceptance and the withdrawal waiver must be present with their exact
 * values; anything else counts as "no consent".
 */
export function parseCheckoutConsent(source: ParamSource): CheckoutConsent {
  const terms = readString(source, CHECKOUT_CONSENT_FIELDS.terms);
  const waiver = readString(source, CHECKOUT_CONSENT_FIELDS.waiver);
  const version = readString(source, CHECKOUT_CONSENT_FIELDS.version);
  return {
    accepted:
      terms === CHECKOUT_CONSENT_VALUES.terms &&
      waiver === CHECKOUT_CONSENT_VALUES.waiver,
    locale: normalizeConsentLocale(readString(source, CHECKOUT_CONSENT_FIELDS.locale)),
    termsVersion:
      version && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(version)
        ? version
        : TERMS_VERSION,
  };
}

/** UI state of the two unticked-by-default checkout boxes. */
export type CheckoutConsentState = { terms: boolean; waiver: boolean };

export const EMPTY_CHECKOUT_CONSENT: CheckoutConsentState = {
  terms: false,
  waiver: false,
};

export function isCheckoutConsentComplete(
  state: CheckoutConsentState | null | undefined,
): boolean {
  return state?.terms === true && state?.waiver === true;
}

/** Field/value pairs the client submits once both boxes are ticked. */
export function checkoutConsentEntries(locale: string): [string, string][] {
  return [
    [CHECKOUT_CONSENT_FIELDS.terms, CHECKOUT_CONSENT_VALUES.terms],
    [CHECKOUT_CONSENT_FIELDS.waiver, CHECKOUT_CONSENT_VALUES.waiver],
    [CHECKOUT_CONSENT_FIELDS.version, TERMS_VERSION],
    [CHECKOUT_CONSENT_FIELDS.locale, normalizeConsentLocale(locale)],
  ];
}

/** Query-string suffix (starting with "&") carrying an accepted consent. */
export function checkoutConsentQuery(consent: CheckoutConsent): string {
  if (!consent.accepted) return "";
  return checkoutConsentEntries(consent.locale)
    .map(([key, value]) =>
      key === CHECKOUT_CONSENT_FIELDS.version
        ? [key, consent.termsVersion] as const
        : [key, value] as const,
    )
    .map(([key, value]) => "&" + key + "=" + encodeURIComponent(value))
    .join("");
}

/**
 * Durable proof stored on the Stripe Checkout Session. The timestamp is the
 * server time at which the consenting request reached us.
 */
export function buildCheckoutConsentMetadata(
  consent: CheckoutConsent,
  now: Date = new Date(),
): Record<string, string> {
  if (!consent.accepted) {
    throw new Error("Checkout consent is required");
  }
  return {
    terms_accepted: "true",
    withdrawal_waiver_accepted: "true",
    immediate_access_requested: "true",
    terms_version: consent.termsVersion,
    consent_accepted_at: now.toISOString(),
    consent_locale: consent.locale,
    consent_source: "deltalytix_checkout_checkbox",
  };
}

const SUBMIT_MESSAGE: Record<ConsentLocale, string> = {
  en: "By paying, you confirm that you accepted the Deltalytix Terms of Service and expressly requested that the service start immediately, during the 14-day withdrawal period. If you withdraw, you may have to pay for the service provided until then, under the conditions of the Terms; you lose the right of withdrawal once the service has been fully performed (French Consumer Code L221-25 and L221-28 1°).",
  fr: "En payant, vous confirmez avoir accepté les Conditions générales de Deltalytix et demandé expressément que l'exécution du service commence immédiatement, pendant le délai de rétractation de 14 jours. En cas de rétractation, vous pouvez devoir payer le service fourni jusque-là, dans les conditions des Conditions générales ; vous perdez le droit de rétractation une fois le service pleinement exécuté (Code de la consommation, art. L221-25 et L221-28 1°).",
};

const TOS_ACCEPTANCE_MESSAGE: Record<ConsentLocale, (termsUrl: string) => string> = {
  en: (termsUrl) =>
    "I accept the [Terms of Service](" + termsUrl + ") and expressly request that the service start immediately, with the withdrawal-right consequences described there.",
  fr: (termsUrl) =>
    "J'accepte les [Conditions générales](" + termsUrl + ") et demande expressément que l'exécution du service commence immédiatement, avec les conséquences sur le droit de rétractation qui y sont décrites.",
};

/**
 * Stripe's own Terms checkbox (consent_collection.terms_of_service) makes
 * checkout.sessions.create fail unless a Terms of Service URL is set in the
 * Stripe Dashboard (Settings -> Public details). It stays opt-in behind an env
 * flag; the in-app checkbox is always required regardless.
 */
export function stripeTosConsentEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.STRIPE_CHECKOUT_TOS_CONSENT_ENABLED?.trim().toLowerCase() === "true";
}

export function termsUrlFor(websiteURL: string, locale: ConsentLocale): string {
  return new URL(locale + "/terms", websiteURL).toString();
}

/** Extra Stripe Checkout params reinforcing the consent inside Checkout. */
export function stripeCheckoutConsentParams(
  consent: CheckoutConsent,
  websiteURL: string,
  env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
  const customText: Record<string, unknown> = {
    submit: { message: SUBMIT_MESSAGE[consent.locale] },
  };
  if (!stripeTosConsentEnabled(env)) {
    return { custom_text: customText };
  }
  return {
    consent_collection: { terms_of_service: "required" },
    custom_text: {
      ...customText,
      terms_of_service_acceptance: {
        message: TOS_ACCEPTANCE_MESSAGE[consent.locale](
          termsUrlFor(websiteURL, consent.locale),
        ),
      },
    },
  };
}

function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }
  return String(error ?? "");
}

export function isStripeTosUrlMissingError(error: unknown): boolean {
  return /terms of service/i.test(errorMessage(error));
}

/**
 * If Stripe rejects consent_collection because the Dashboard has no Terms URL,
 * retry once without Stripe's checkbox. The in-app consent was already
 * verified and is recorded in metadata, so checkout never breaks on it.
 */
export async function createCheckoutSessionWithTosFallback<TSession>(
  create: (params: Record<string, unknown>) => Promise<TSession>,
  params: Record<string, unknown>,
): Promise<TSession> {
  try {
    return await create(params);
  } catch (error) {
    if (!params.consent_collection || !isStripeTosUrlMissingError(error)) {
      throw error;
    }
    console.error(
      "[checkout-consent] Stripe rejected consent_collection (no Terms URL in the Dashboard?); retrying with the in-app consent only",
      errorMessage(error),
    );
    const rest = { ...params };
    delete rest.consent_collection;
    const customText = { ...((rest.custom_text as Record<string, unknown>) ?? {}) };
    delete customText.terms_of_service_acceptance;
    return create({ ...rest, custom_text: customText });
  }
}
