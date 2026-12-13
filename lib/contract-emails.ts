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
};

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
  const recurring =
    input.recurringInterval && formatAmount(input.recurringAmount, input.currency, input.locale)
      ? formatAmount(input.recurringAmount, input.currency, input.locale) +
        " / " +
        INTERVAL_LABEL[input.locale][input.recurringInterval]
      : null;

  const paragraphs = fr
    ? [
        "Bonjour,",
        "Nous vous confirmons votre commande Deltalytix, conclue avec Hugo DEMENEZ (entreprise individuelle), exploitant de Deltalytix, contact@deltalytix.app.",
        "Commande : " + input.planLabel + (amount ? " — " + amount : "") + "\nDate : " + formatDate(input.completedAt, "fr") + "\nRéférence : " + input.sessionId,
        subscription
          ? "Votre abonnement est renouvelé automatiquement à la fin de chaque période" + (recurring ? ", au prix de " + recurring + " (toute évolution de prix vous étant notifiée à l'avance)" : ", au prix convenu lors du paiement (y compris toute promotion pour sa durée annoncée), puis au prix alors en vigueur, toute évolution de prix vous étant notifiée à l'avance") + ", sauf résiliation. Vous pouvez le résilier à tout moment, gratuitement, depuis la section Facturation de votre compte ; vous conservez l'accès jusqu'à la fin de la période payée."
          : "Le plan à vie est un paiement unique, sans renouvellement.",
        consented
          ? "Le " + formatDate(input.consentAcceptedAt as string, "fr") + ", vous avez accepté nos Conditions générales (version du " + (input.termsVersion ?? "") + ") et demandé expressément que l'exécution du service commence immédiatement, pendant le délai de rétractation de 14 jours."
          : "Nos Conditions générales s'appliquent à votre commande.",
        consented
          ? "Droit de rétractation : vous disposez de 14 jours à compter de la conclusion du contrat pour vous rétracter, sans motif (délai prolongé dans les cas prévus aux articles L221-19 et L221-20 du Code de la consommation). Ayant demandé un accès immédiat, vous pourrez, en cas de rétractation pendant ce délai, devoir payer un montant correspondant au service fourni jusqu'à la communication de votre décision, dans les conditions de l'article L221-25 ; vous perdez ce droit une fois le service pleinement exécuté (article L221-28 1°). Nous vous rembourserons les sommes dues dans les 14 jours, par le même moyen de paiement."
          : "Droit de rétractation : vous disposez de 14 jours à compter de la conclusion du contrat pour vous rétracter, sans motif (délai prolongé dans les cas prévus aux articles L221-19 et L221-20 du Code de la consommation). Nous vous rembourserons les sommes dues dans les 14 jours, par le même moyen de paiement.",
        "Pour vous rétracter : " + withdrawalUrl + " (« Renoncer au contrat ici »), ou par email à contact@deltalytix.app.",
        "Modèle de formulaire de rétractation — (Veuillez compléter et renvoyer le présent formulaire uniquement si vous souhaitez vous rétracter du contrat.) À l'attention de Hugo DEMENEZ – Deltalytix, contact@deltalytix.app : Je vous notifie par la présente ma rétractation du contrat portant sur la prestation de services ci-dessous : [plan]. Commandé le : [date]. Nom du consommateur : [nom]. Adresse du consommateur : [adresse]. Adresse email du compte Deltalytix : [email]. Signature du consommateur (uniquement en cas de notification du présent formulaire sur papier) : [signature]. Date : [date].",
        "Conditions générales : " + termsUrl,
        "Hugo, Deltalytix",
      ]
    : [
        "Hello,",
        "This email confirms your Deltalytix order, concluded with Hugo DEMENEZ (sole proprietorship), operator of Deltalytix, contact@deltalytix.app.",
        "Order: " + input.planLabel + (amount ? " — " + amount : "") + "\nDate: " + formatDate(input.completedAt, "en") + "\nReference: " + input.sessionId,
        subscription
          ? "Your subscription renews automatically at the end of each period" + (recurring ? " at " + recurring + " (we notify any price change in advance)" : " at the price agreed at checkout (including any promotion for its stated duration), then at the price in force, with any price change notified in advance") + " unless you cancel. You can cancel at any time, free of charge, from the Billing section of your account; you keep access until the end of the paid period."
          : "The Lifetime plan is a one-time payment and does not renew.",
        consented
          ? "On " + formatDate(input.consentAcceptedAt as string, "en") + ", you accepted our Terms of Service (version " + (input.termsVersion ?? "") + ") and expressly requested that the service start immediately, during the 14-day withdrawal period."
          : "Our Terms of Service apply to your order.",
        consented
          ? "Right of withdrawal: you have 14 days from the conclusion of the contract to withdraw without giving any reason (extended where Articles L221-19 and L221-20 of the French Consumer Code so provide). Because you requested immediate access, if you withdraw during that period you may have to pay an amount corresponding to the service provided until you inform us, under the conditions of Article L221-25; you lose this right once the service has been fully performed (Article L221-28 1°). We refund the amounts due within 14 days using the same means of payment."
          : "Right of withdrawal: you have 14 days from the conclusion of the contract to withdraw without giving any reason (extended where Articles L221-19 and L221-20 of the French Consumer Code so provide). We refund the amounts due within 14 days using the same means of payment.",
        "To withdraw: " + withdrawalUrl + " (\"Withdraw from the contract here\"), or email contact@deltalytix.app.",
        "Model withdrawal form — (Complete and return this form only if you wish to withdraw from the contract.) To Hugo DEMENEZ – Deltalytix, contact@deltalytix.app: I hereby give notice that I withdraw from my contract for the supply of the following service: [plan]. Ordered on: [date]. Name of consumer: [name]. Address of consumer: [address]. Email address of the Deltalytix account: [email]. Signature of consumer (only if this form is notified on paper): [signature]. Date: [date].",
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
};

/** Termination confirmation (Code de la consommation L215-1-1). */
export function buildCancellationConfirmationEmail(input: CancellationConfirmationInput) {
  const fr = input.locale === "fr";
  const received = formatDate(input.receivedAt, input.locale);
  const ends = input.endsAt ? formatDate(input.endsAt, input.locale) : null;
  const paragraphs = fr
    ? [
        "Bonjour,",
        "Nous confirmons la réception, le " + received + ", de votre demande de résiliation de votre abonnement Deltalytix (référence " + input.subscriptionId + ").",
        ends
          ? "Votre abonnement prendra fin le " + ends + ". Il ne sera pas renouvelé et aucun nouveau prélèvement ne sera effectué."
          : "Votre abonnement prendra fin à l'issue de la période en cours. Il ne sera pas renouvelé et aucun nouveau prélèvement ne sera effectué.",
        "Effets de la résiliation : vous conservez l'accès aux fonctionnalités payantes jusqu'à cette date, puis votre compte passe au plan gratuit. La période en cours n'est pas remboursée, sans préjudice de vos droits légaux.",
        "Hugo, Deltalytix — contact@deltalytix.app",
      ]
    : [
        "Hello,",
        "We confirm receipt, on " + received + ", of your request to cancel your Deltalytix subscription (reference " + input.subscriptionId + ").",
        ends
          ? "Your subscription will end on " + ends + ". It will not renew and you will not be charged again."
          : "Your subscription will end at the end of the current period. It will not renew and you will not be charged again.",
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
    await sendWithRetry(
      api,
      {
        from: FROM,
        to: WITHDRAWAL_INBOX,
        subject: "[Withdrawal] ACKNOWLEDGEMENT NOT DELIVERED, resend by hand: " + input.ackEmail,
        text: "The automatic acknowledgement failed. Send it manually with the original receipt time.\n" + details + "\n\n---\n" + ack.text,
      },
      key + "/ack-failed",
    );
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
      return false;
    }
    return true;
  } catch (error) {
    console.error("[contract-emails] cancellation confirmation failed", input.subscriptionId, error);
    return false;
  }
}
