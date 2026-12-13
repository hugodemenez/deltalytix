import "server-only";

import { Resend } from "resend";

/**
 * Durable-medium (support durable) emails required for distance contracts
 * with consumers: the contract confirmation sent when checkout completes
 * (Code de la consommation L221-13, with the record of the express request
 * for immediate performance, L221-25 / L221-28 1°) and the acknowledgement of
 * receipt of a withdrawal made through the online withdrawal function
 * (L221-21, D221-5).
 */

export type ContractLocale = "en" | "fr";

const FROM = "Deltalytix <billing@eu.updates.deltalytix.app>";
const REPLY_TO = "contact@deltalytix.app";
export const WITHDRAWAL_INBOX = "contact@deltalytix.app";

export function contractLocale(value: unknown): ContractLocale {
  return typeof value === "string" && value.toLowerCase().startsWith("fr") ? "fr" : "en";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDate(iso: string, locale: ContractLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", {
    dateStyle: "long",
    timeStyle: "long",
    timeZone: "Europe/Paris",
  }).format(date);
}

function formatAmount(minor: number | null | undefined, currency: string | null | undefined, locale: ContractLocale): string | null {
  if (typeof minor !== "number" || !currency) return null;
  return new Intl.NumberFormat(locale === "fr" ? "fr-FR" : "en-GB", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(minor / 100);
}

function toEmail(paragraphs: string[]): { html: string; text: string } {
  const text = paragraphs.join("\n\n");
  const html =
    '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:#171917;padding:12px">' +
    paragraphs
      .map((p) => '<p style="margin:0 0 14px">' + escapeHtml(p).replace(/\n/g, "<br>") + "</p>")
      .join("") +
    "</div>";
  return { html, text };
}

export type CheckoutConfirmationInput = {
  locale: ContractLocale;
  sessionId: string;
  mode: "subscription" | "payment";
  planLabel: string;
  amountTotal: number | null | undefined;
  currency: string | null | undefined;
  completedAt: string;
  consentAcceptedAt?: string | null;
  termsVersion?: string | null;
  websiteOrigin: string;
  /** Recurring charge for subscriptions, in minor units, and its interval. */
  recurringAmount?: number | null;
  recurringInterval?: "month" | "quarter" | "year" | null;
  /**
   * Promotion applied at checkout: the discounted recurring amount and how many
   * billing periods it covers (null = for as long as the subscription runs).
   */
  promotion?: PromotionSchedule | null;
};

export type PromotionSchedule = { amount: number; periods: number | null };

export type CouponLike = {
  percent_off?: number | null;
  amount_off?: number | null;
  currency?: string | null;
  currency_options?: Record<string, { amount_off: number }> | null;
  duration: "once" | "repeating" | "forever" | string;
  duration_in_months?: number | null;
};

const INTERVAL_MONTHS = { month: 1, quarter: 3, year: 12 } as const;

/** Billing schedule a Stripe coupon gives a recurring price, or null if unknown. */
export function promotionSchedule(
  coupon: CouponLike,
  unitAmount: number | null | undefined,
  currency: string | null | undefined,
  interval: "month" | "quarter" | "year",
): PromotionSchedule | null {
  if (typeof unitAmount !== "number" || !currency) return null;
  let amount: number;
  if (typeof coupon.percent_off === "number") {
    amount = Math.round(unitAmount * (1 - coupon.percent_off / 100));
  } else if (typeof coupon.amount_off === "number") {
    const off =
      coupon.currency?.toLowerCase() === currency.toLowerCase()
        ? coupon.amount_off
        : coupon.currency_options?.[currency.toLowerCase()]?.amount_off;
    if (typeof off !== "number") return null;
    amount = unitAmount - off;
  } else {
    return null;
  }
  amount = Math.max(0, amount);
  if (coupon.duration === "forever") return { amount, periods: null };
  if (coupon.duration === "once") return { amount, periods: 1 };
  if (coupon.duration === "repeating" && typeof coupon.duration_in_months === "number" && coupon.duration_in_months > 0) {
    return { amount, periods: Math.ceil(coupon.duration_in_months / INTERVAL_MONTHS[interval]) };
  }
  return null;
}

function renewalSentence(input: CheckoutConfirmationInput): string {
  const fr = input.locale === "fr";
  const interval = input.recurringInterval;
  const regular = interval ? formatAmount(input.recurringAmount, input.currency, input.locale) : null;
  if (!interval || !regular) {
    return fr
      ? "Votre abonnement est renouvelé automatiquement à la fin de chaque période, au prix convenu lors du paiement (y compris toute promotion pour sa durée annoncée), puis au prix alors en vigueur, toute évolution de prix vous étant notifiée à l'avance, sauf résiliation."
      : "Your subscription renews automatically at the end of each period at the price agreed at checkout (including any promotion for its stated duration), then at the price in force, with any price change notified in advance, unless you cancel.";
  }
  const per = " / " + INTERVAL_LABEL[input.locale][interval];
  const promo = input.promotion;
  const promoAmount = promo ? formatAmount(promo.amount, input.currency, input.locale) : null;
  if (promo && promoAmount && promo.periods === null) {
    return fr
      ? "Votre abonnement est renouvelé automatiquement à la fin de chaque période au prix promotionnel de " + promoAmount + per + " pendant toute la durée de l'abonnement (prix de référence : " + regular + per + " ; toute évolution de prix vous étant notifiée à l'avance), sauf résiliation."
      : "Your subscription renews automatically at the end of each period at the promotional price of " + promoAmount + per + " for as long as it continues (regular price " + regular + per + "; any price change notified in advance), unless you cancel.";
  }
  if (promo && promoAmount && promo.periods) {
    const n = promo.periods;
    return fr
      ? "Le prix promotionnel de " + promoAmount + per + " s'applique " + (n === 1 ? "à la première période de facturation" : "aux " + n + " premières périodes de facturation") + ". Votre abonnement est ensuite renouvelé automatiquement à la fin de chaque période au prix de " + regular + per + " (toute évolution de prix vous étant notifiée à l'avance), sauf résiliation."
      : "The promotional price of " + promoAmount + per + " applies to " + (n === 1 ? "the first billing period" : "the first " + n + " billing periods") + ". Your subscription then renews automatically at the end of each period at " + regular + per + " (any price change notified in advance), unless you cancel.";
  }
  return fr
    ? "Votre abonnement est renouvelé automatiquement à la fin de chaque période, au prix de " + regular + per + " (toute évolution de prix vous étant notifiée à l'avance), sauf résiliation."
    : "Your subscription renews automatically at the end of each period at " + regular + per + " (we notify any price change in advance) unless you cancel.";
}

const INTERVAL_LABEL: Record<ContractLocale, Record<"month" | "quarter" | "year", string>> = {
  en: { month: "month", quarter: "quarter", year: "year" },
  fr: { month: "mois", quarter: "trimestre", year: "an" },
};

export function buildCheckoutConfirmationEmail(input: CheckoutConfirmationInput) {
  const fr = input.locale === "fr";
  const origin = input.websiteOrigin.replace(/\/$/, "");
  const termsUrl = origin + "/" + input.locale + "/terms";
  const withdrawalUrl = origin + "/" + input.locale + "/withdrawal";
  const amount = formatAmount(input.amountTotal, input.currency, input.locale);
  const subscription = input.mode === "subscription";
  const consented = Boolean(input.consentAcceptedAt);

  const paragraphs = fr
    ? [
        "Bonjour,",
        "Nous vous confirmons votre commande Deltalytix, conclue avec Hugo DEMENEZ (entreprise individuelle), exploitant de Deltalytix, contact@deltalytix.app.",
        "Commande : " + input.planLabel + (amount ? " — " + amount : "") + "\nDate : " + formatDate(input.completedAt, "fr") + "\nRéférence : " + input.sessionId,
        subscription
          ? renewalSentence(input) + " Vous pouvez le résilier à tout moment, gratuitement, depuis la section Facturation de votre compte ; vous conservez l'accès jusqu'à la fin de la période payée."
          : "Le plan à vie est un paiement unique, sans renouvellement. Il donne accès à Deltalytix pendant la durée d'exploitation du service (et non la vie de l'utilisateur), avec un accès garanti d'au moins un (1) an à compter de l'achat ; tout arrêt du service est notifié par écrit 90 jours à l'avance aux titulaires du plan à vie, et s'il intervient avant la fin de la première année, vous recevez un remboursement au prorata de la période garantie restante.",
        consented
          ? "Le " + formatDate(input.consentAcceptedAt as string, "fr") + ", vous avez accepté nos Conditions générales (version du " + (input.termsVersion ?? "") + ") et demandé expressément que l'exécution du service commence immédiatement, pendant le délai de rétractation de 14 jours."
          : "Nos Conditions générales s'appliquent à votre commande.",
        consented
          ? "Droit de rétractation : vous disposez de 14 jours à compter de la conclusion du contrat pour vous rétracter, sans motif (délai prolongé dans les cas prévus aux articles L221-19 et L221-20 du Code de la consommation). Ayant demandé un accès immédiat, vous pourrez, en cas de rétractation pendant ce délai, devoir payer un montant correspondant au service fourni jusqu'à la communication de votre décision, dans les conditions de l'article L221-25 ; vous perdez ce droit une fois le service pleinement exécuté (article L221-28 1°). Nous vous rembourserons les sommes dues dans les 14 jours, par le même moyen de paiement."
          : "Droit de rétractation : vous disposez de 14 jours à compter de la conclusion du contrat pour vous rétracter, sans motif (délai prolongé dans les cas prévus aux articles L221-19 et L221-20 du Code de la consommation). Nous vous rembourserons les sommes dues dans les 14 jours, par le même moyen de paiement.",
        "Pour vous rétracter : " + withdrawalUrl + " (« Renoncer au contrat ici »), ou par email à contact@deltalytix.app.",
        "Modèle de formulaire de rétractation — (Veuillez compléter et renvoyer le présent formulaire uniquement si vous souhaitez vous rétracter du contrat.) À l'attention de Hugo DEMENEZ – Deltalytix, contact@deltalytix.app : Je vous notifie par la présente ma rétractation du contrat portant sur la prestation de services ci-dessous : [plan]. Commandé le : [date]. Nom du consommateur : [nom]. Adresse du consommateur : [adresse]. Adresse email du compte Deltalytix : [email]. Signature du consommateur (uniquement en cas de notification du présent formulaire sur papier) : [signature]. Date : [date].",
        "Caractéristiques essentielles du service : Deltalytix est un service en ligne d'analyse et de suivi de trading (import de trades, tableaux de bord, statistiques, journal et outils d'IA selon le plan), accessible depuis un navigateur web, fourni pour la durée de la période payée (ou, pour le plan à vie, pour la durée de fourniture du service) ; fonctionnalités détaillées de votre plan sur la page Tarifs et dans les Conditions générales.",
        "Garantie légale de conformité : vous bénéficiez de la garantie légale de conformité des contenus et services numériques (articles L224-25-1 à L224-25-31 du Code de la consommation) pendant toute la durée de fourniture du service, ainsi que de la garantie des vices cachés (articles 1641 à 1649 du Code civil) ; ces garanties s'appliquent sans frais supplémentaires pour vous et sont détaillées dans nos Conditions générales.",
        "Conditions générales : " + termsUrl,
        "Hugo, Deltalytix",
      ]
    : [
        "Hello,",
        "This email confirms your Deltalytix order, concluded with Hugo DEMENEZ (sole proprietorship), operator of Deltalytix, contact@deltalytix.app.",
        "Order: " + input.planLabel + (amount ? " — " + amount : "") + "\nDate: " + formatDate(input.completedAt, "en") + "\nReference: " + input.sessionId,
        subscription
          ? renewalSentence(input) + " You can cancel at any time, free of charge, from the Billing section of your account; you keep access until the end of the paid period."
          : "The Lifetime plan is a one-time payment and does not renew. It gives access to Deltalytix for the operational lifetime of the service (not the lifetime of the user), with guaranteed access for at least one (1) year from purchase; the service will not be discontinued without 90 days' written notice to Lifetime holders, and if it ends within the first year you receive a pro-rated refund for the remaining guaranteed period.",
        consented
          ? "On " + formatDate(input.consentAcceptedAt as string, "en") + ", you accepted our Terms of Service (version " + (input.termsVersion ?? "") + ") and expressly requested that the service start immediately, during the 14-day withdrawal period."
          : "Our Terms of Service apply to your order.",
        consented
          ? "Right of withdrawal: you have 14 days from the conclusion of the contract to withdraw without giving any reason (extended where Articles L221-19 and L221-20 of the French Consumer Code so provide). Because you requested immediate access, if you withdraw during that period you may have to pay an amount corresponding to the service provided until you inform us, under the conditions of Article L221-25; you lose this right once the service has been fully performed (Article L221-28 1°). We refund the amounts due within 14 days using the same means of payment."
          : "Right of withdrawal: you have 14 days from the conclusion of the contract to withdraw without giving any reason (extended where Articles L221-19 and L221-20 of the French Consumer Code so provide). We refund the amounts due within 14 days using the same means of payment.",
        "To withdraw: " + withdrawalUrl + " (\"Withdraw from the contract here\"), or email contact@deltalytix.app.",
        "Model withdrawal form — (Complete and return this form only if you wish to withdraw from the contract.) To Hugo DEMENEZ – Deltalytix, contact@deltalytix.app: I hereby give notice that I withdraw from my contract for the supply of the following service: [plan]. Ordered on: [date]. Name of consumer: [name]. Address of consumer: [address]. Email address of the Deltalytix account: [email]. Signature of consumer (only if this form is notified on paper): [signature]. Date: [date].",
        "Essential characteristics of the service: Deltalytix is an online trading analytics and journaling service (trade import, dashboards, statistics, journal and AI tools depending on the plan), accessed from a web browser and supplied for the paid period (or, for the Lifetime plan, for the duration of the supply of the service); the features of your plan are described on the Pricing page and in the Terms.",
        "Legal guarantee of conformity: you benefit from the legal guarantee of conformity for digital content and services (Articles L224-25-1 to L224-25-31 of the French Consumer Code) throughout the supply of the service, and from the guarantee against hidden defects (Articles 1641 to 1649 of the French Civil Code); these apply at no additional cost to you and are detailed in our Terms.",
        "Terms of Service: " + termsUrl,
        "Hugo, Deltalytix",
      ];

  return {
    subject: fr ? "Confirmation de votre commande Deltalytix" : "Your Deltalytix order confirmation",
    ...toEmail(paragraphs),
  };
}

export type WithdrawalAcknowledgementInput = {
  locale: ContractLocale;
  name: string;
  email: string;
  contractReference: string;
  submittedAt: string;
};

export function buildWithdrawalAcknowledgementEmail(input: WithdrawalAcknowledgementInput) {
  const fr = input.locale === "fr";
  const when = formatDate(input.submittedAt, input.locale);
  const ref = input.contractReference || (fr ? "(non précisé)" : "(not specified)");
  const paragraphs = fr
    ? [
        "Bonjour " + input.name + ",",
        "Nous accusons réception de votre demande de rétractation, reçue le " + when + " via la fonctionnalité de rétractation en ligne de Deltalytix.",
        "Contenu de votre demande :\nNom : " + input.name + "\nCompte : " + input.email + "\nContrat ou commande : " + ref,
        "Nous traitons votre demande conformément aux articles L221-18 et suivants du Code de la consommation et revenons vers vous à cette adresse. Le remboursement des sommes dues intervient dans un délai de 14 jours à compter de la réception de votre décision.",
        "Hugo, Deltalytix — contact@deltalytix.app",
      ]
    : [
        "Hello " + input.name + ",",
        "We acknowledge receipt of your withdrawal request, received on " + when + " through the Deltalytix online withdrawal function.",
        "Content of your request:\nName: " + input.name + "\nAccount: " + input.email + "\nContract or order: " + ref,
        "We process your request under Articles L221-18 et seq. of the French Consumer Code and will get back to you at this address. Any amount due is refunded within 14 days of receiving your decision.",
        "Hugo, Deltalytix — contact@deltalytix.app",
      ];
  return {
    subject: fr ? "Accusé de réception de votre rétractation" : "Acknowledgement of your withdrawal request",
    ...toEmail(paragraphs),
  };
}

export type CancellationConfirmationInput = {
  locale: ContractLocale;
  subscriptionId: string;
  receivedAt: string;
  endsAt: string | null;
  /** Name the consumer gave to identify the request (Code de la consommation D215-2). */
  consumerName?: string | null;
  /** Earlier effective date or legal ground the consumer asked for (D215-2), if any. */
  earlierRequest?: string | null;
};

/** Termination confirmation (Code de la consommation L215-1-1). */
export function buildCancellationConfirmationEmail(input: CancellationConfirmationInput) {
  const fr = input.locale === "fr";
  const received = formatDate(input.receivedAt, input.locale);
  const ends = input.endsAt ? formatDate(input.endsAt, input.locale) : null;
  const paragraphs = fr
    ? [
        "Bonjour,",
        "Nous confirmons la réception, le " + received + ", de votre demande de résiliation de votre abonnement Deltalytix (référence " + input.subscriptionId + ")" + (input.consumerName ? ", au nom de " + input.consumerName : "") + ".",
        ends
          ? "Votre abonnement prendra fin le " + ends + ". Il ne sera pas renouvelé et aucun nouveau prélèvement ne sera effectué."
          : "Votre abonnement prendra fin à l'issue de la période en cours. Il ne sera pas renouvelé et aucun nouveau prélèvement ne sera effectué.",
        ...(input.earlierRequest ? ["Vous avez également demandé une prise d'effet anticipée ou invoqué un motif légal de résiliation immédiate : « " + input.earlierRequest + " ». Nous examinons cette demande conformément à vos droits (notamment l'article L215-1 du Code de la consommation) et vous répondons à cette adresse ; à défaut, la résiliation prend effet à la date indiquée ci-dessus."] : []),
        "Effets de la résiliation : vous conservez l'accès aux fonctionnalités payantes jusqu'à cette date, puis votre compte passe au plan gratuit. La période en cours n'est pas remboursée, sans préjudice de vos droits légaux.",
        "Hugo, Deltalytix — contact@deltalytix.app",
      ]
    : [
        "Hello,",
        "We confirm receipt, on " + received + ", of your request to cancel your Deltalytix subscription (reference " + input.subscriptionId + ")" + (input.consumerName ? ", made by " + input.consumerName : "") + ".",
        ends
          ? "Your subscription will end on " + ends + ". It will not renew and you will not be charged again."
          : "Your subscription will end at the end of the current period. It will not renew and you will not be charged again.",
        ...(input.earlierRequest ? ["You also asked for an earlier effective date or relied on a legal ground for immediate termination: \"" + input.earlierRequest + "\". We are reviewing this request in line with your rights (including Article L215-1 of the French Consumer Code) and will reply at this address; otherwise the cancellation takes effect on the date above."] : []),
        "Effects of cancellation: you keep access to paid features until that date, after which your account moves to the free plan. The current period is not refunded, without prejudice to your statutory rights.",
        "Hugo, Deltalytix — contact@deltalytix.app",
      ];
  return {
    subject: fr ? "Confirmation de la résiliation de votre abonnement Deltalytix" : "Your Deltalytix cancellation is confirmed",
    ...toEmail(paragraphs),
  };
}

type SendPayload = Parameters<Resend["emails"]["send"]>[0];

/** One retry on transient failure; same idempotency key so it never doubles. */
async function sendWithRetry(api: Resend, payload: SendPayload, idempotencyKey: string) {
  let last = await api.emails.send(payload, { idempotencyKey }).catch((error: unknown) => ({ data: null, error }));
  if (last.error) {
    last = await api.emails.send(payload, { idempotencyKey }).catch((error: unknown) => ({ data: null, error }));
  }
  return last;
}

let client: Resend | null = null;
function resend(): Resend | null {
  if (!process.env.RESEND_API_KEY) return null;
  client ??= new Resend(process.env.RESEND_API_KEY);
  return client;
}

/** Sends the contract confirmation once per Checkout Session. Never throws. */
export async function sendCheckoutConfirmationEmail(
  to: string | null | undefined,
  input: CheckoutConfirmationInput,
): Promise<boolean> {
  const api = resend();
  if (!api || !to) {
    console.error("[contract-emails] checkout confirmation not sent: missing", !api ? "RESEND_API_KEY" : "recipient", input.sessionId);
    return false;
  }
  try {
    const email = buildCheckoutConfirmationEmail(input);
    const { error } = await sendWithRetry(
      api,
      { from: FROM, to, replyTo: REPLY_TO, subject: email.subject, html: email.html, text: email.text },
      "checkout-confirmation/" + input.sessionId,
    );
    if (error) {
      console.error("[contract-emails] checkout confirmation failed", input.sessionId, error);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[contract-emails] checkout confirmation failed", input.sessionId, error);
    return false;
  }
}

export type WithdrawalDelivery = "acknowledged" | "received_ack_failed" | "failed";

/**
 * Copy to our inbox first (so we hold the declaration), then the consumer's
 * acknowledgement. If only the acknowledgement fails, the declaration still
 * counts as received at its original time; our inbox is told to resend it by
 * hand, and the consumer is not asked to submit again.
 */
export async function sendWithdrawalEmails(
  input: WithdrawalAcknowledgementInput & { userId: string; ackEmail: string },
): Promise<WithdrawalDelivery> {
  const api = resend();
  if (!api) {
    console.error("[contract-emails] withdrawal emails not sent: missing RESEND_API_KEY");
    return "failed";
  }
  const ack = buildWithdrawalAcknowledgementEmail(input);
  const key = "withdrawal/" + input.userId + "/" + input.submittedAt;
  const details =
    "Received: " + input.submittedAt +
    "\nUser id: " + input.userId + "\nName: " + input.name + "\nAccount email: " + input.email +
    "\nAcknowledgement to: " + input.ackEmail +
    "\nContract or order: " + (input.contractReference || "(not specified)") + "\nLocale: " + input.locale;
  const toUs = await sendWithRetry(
    api,
    {
      from: FROM,
      to: WITHDRAWAL_INBOX,
      replyTo: input.email,
      subject: "[Withdrawal] " + input.email,
      text: "Withdrawal request via the online function\n" + details,
    },
    key + "/inbox",
  );
  if (toUs.error) {
    console.error("[contract-emails] withdrawal inbox copy failed", toUs.error);
    return "failed";
  }
  const toConsumer = await sendWithRetry(
    api,
    { from: FROM, to: input.ackEmail, replyTo: REPLY_TO, subject: ack.subject, html: ack.html, text: ack.text },
    key + "/ack",
  );
  if (toConsumer.error) {
    console.error("[contract-emails] withdrawal acknowledgement failed", toConsumer.error);
    const alert = await sendWithRetry(
      api,
      {
        from: FROM,
        to: WITHDRAWAL_INBOX,
        subject: "[Withdrawal] ACKNOWLEDGEMENT NOT DELIVERED, resend by hand: " + input.ackEmail,
        text: "The automatic acknowledgement failed. Send it manually with the original receipt time.\n" + details + "\n\n---\n" + ack.text,
      },
      key + "/ack-failed",
    );
    if (alert.error) {
      // The inbox copy above is still our record of the request; log the
      // acknowledgement text so it can be resent from the logs.
      console.error("[contract-emails] withdrawal ack alert failed; resend from inbox copy", JSON.stringify({ key, to: input.ackEmail, ack: ack.text }), alert.error);
    }
    return "received_ack_failed";
  }
  return "acknowledged";
}

/** Never throws. */
export async function sendCancellationConfirmationEmail(
  to: string,
  input: CancellationConfirmationInput,
): Promise<boolean> {
  const api = resend();
  if (!api) {
    console.error("[contract-emails] cancellation confirmation not sent: missing RESEND_API_KEY", input.subscriptionId);
    return false;
  }
  try {
    const email = buildCancellationConfirmationEmail(input);
    const { error } = await sendWithRetry(
      api,
      { from: FROM, to, replyTo: REPLY_TO, subject: email.subject, html: email.html, text: email.text },
      "cancellation/" + input.subscriptionId + "/" + input.receivedAt,
    );
    if (error) {
      console.error("[contract-emails] cancellation confirmation failed", input.subscriptionId, error);
      await alertUndeliveredCancellation(api, to, input, email.text);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[contract-emails] cancellation confirmation failed", input.subscriptionId, error);
    await alertUndeliveredCancellation(api, to, input, null);
    return false;
  }
}

/** Keeps a record in our inbox so the confirmation can be resent by hand. Never throws. */
async function alertUndeliveredCancellation(
  api: Resend,
  to: string,
  input: CancellationConfirmationInput,
  body: string | null,
) {
  try {
    const { error } = await sendWithRetry(
      api,
      {
        from: FROM,
        to: WITHDRAWAL_INBOX,
        subject: "[Cancellation] CONFIRMATION NOT DELIVERED, resend by hand: " + to,
        text:
          "The automatic cancellation confirmation failed. Send it manually with the original receipt time.\nReceived: " +
          input.receivedAt + "\nSubscription: " + input.subscriptionId + "\nName: " + (input.consumerName || "(not given)") + (input.earlierRequest ? "\nEARLIER TERMINATION REQUESTED: " + input.earlierRequest : "") +
          "\nEnds: " + (input.endsAt || "(end of current period)") + "\nSend to: " + to + "\nLocale: " + input.locale +
          (body ? "\n\n---\n" + body : ""),
      },
      "cancellation/" + input.subscriptionId + "/" + input.receivedAt + "/failed",
    );
    if (error) console.error("[contract-emails] CANCELLATION RECORD LOST, confirmation and alert both failed", JSON.stringify({ to, ...input }), error);
  } catch (error) {
    console.error("[contract-emails] CANCELLATION RECORD LOST, confirmation and alert both failed", JSON.stringify({ to, ...input }), error);
  }
}
