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
};

export function buildCheckoutConfirmationEmail(input: CheckoutConfirmationInput) {
  const fr = input.locale === "fr";
  const origin = input.websiteOrigin.replace(/\/$/, "");
  const termsUrl = origin + "/" + input.locale + "/terms";
  const withdrawalUrl = origin + "/" + input.locale + "/withdrawal";
  const amount = formatAmount(input.amountTotal, input.currency, input.locale);
  const subscription = input.mode === "subscription";

  const paragraphs = fr
    ? [
        "Bonjour,",
        "Nous vous confirmons votre commande Deltalytix, conclue avec Hugo DEMENEZ (entreprise individuelle), exploitant de Deltalytix, contact@deltalytix.app.",
        "Commande : " + input.planLabel + (amount ? " — " + amount : "") + "\nDate : " + formatDate(input.completedAt, "fr") + "\nRéférence : " + input.sessionId,
        subscription
          ? "Votre abonnement est renouvelé automatiquement à la fin de chaque période, au prix alors en vigueur, sauf résiliation. Vous pouvez le résilier à tout moment, gratuitement, depuis la section Facturation de votre compte ; vous conservez l'accès jusqu'à la fin de la période payée."
          : "Le plan à vie est un paiement unique, sans renouvellement.",
        input.consentAcceptedAt
          ? "Le " + formatDate(input.consentAcceptedAt, "fr") + ", vous avez accepté nos Conditions générales (version du " + (input.termsVersion ?? "") + ") et demandé expressément que l'exécution du service commence immédiatement, pendant le délai de rétractation de 14 jours."
          : "Vous avez accepté nos Conditions générales lors du paiement.",
        "Droit de rétractation : vous disposez de 14 jours à compter de la conclusion du contrat pour vous rétracter, sans motif. Ayant demandé un accès immédiat, vous devrez, en cas de rétractation, payer un montant proportionnel au service fourni jusqu'à la communication de votre décision (article L221-25 du Code de la consommation) ; vous perdez ce droit une fois le service pleinement exécuté (article L221-28 1°). Nous vous rembourserons le reste dans les 14 jours, par le même moyen de paiement.",
        "Pour vous rétracter : " + withdrawalUrl + " (« Renoncer au contrat ici »), ou par email à contact@deltalytix.app.",
        "Modèle de formulaire de rétractation — (Veuillez compléter et renvoyer le présent formulaire uniquement si vous souhaitez vous rétracter du contrat.) À l'attention de Hugo DEMENEZ – Deltalytix, contact@deltalytix.app : Je vous notifie par la présente ma rétractation du contrat portant sur la prestation de services ci-dessous : [plan]. Commandé le : [date]. Nom : [nom]. Adresse email du compte Deltalytix : [email]. Date : [date].",
        "Conditions générales : " + termsUrl,
        "Hugo, Deltalytix",
      ]
    : [
        "Hello,",
        "This email confirms your Deltalytix order, concluded with Hugo DEMENEZ (sole proprietorship), operator of Deltalytix, contact@deltalytix.app.",
        "Order: " + input.planLabel + (amount ? " — " + amount : "") + "\nDate: " + formatDate(input.completedAt, "en") + "\nReference: " + input.sessionId,
        subscription
          ? "Your subscription renews automatically at the end of each period at the price then in force unless you cancel. You can cancel at any time, free of charge, from the Billing section of your account; you keep access until the end of the paid period."
          : "The Lifetime plan is a one-time payment and does not renew.",
        input.consentAcceptedAt
          ? "On " + formatDate(input.consentAcceptedAt, "en") + ", you accepted our Terms of Service (version " + (input.termsVersion ?? "") + ") and expressly requested that the service start immediately, during the 14-day withdrawal period."
          : "You accepted our Terms of Service at checkout.",
        "Right of withdrawal: you have 14 days from the conclusion of the contract to withdraw without giving any reason. Because you requested immediate access, if you withdraw you must pay an amount proportionate to the service provided until you inform us (Article L221-25 of the French Consumer Code); you lose this right once the service has been fully performed (Article L221-28 1°). We refund the rest within 14 days using the same means of payment.",
        "To withdraw: " + withdrawalUrl + " (\"Withdraw from the contract here\"), or email contact@deltalytix.app.",
        "Model withdrawal form — (Complete and return this form only if you wish to withdraw from the contract.) To Hugo DEMENEZ – Deltalytix, contact@deltalytix.app: I hereby give notice that I withdraw from my contract for the supply of the following service: [plan]. Ordered on: [date]. Name: [name]. Email address of the Deltalytix account: [email]. Date: [date].",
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
    const { error } = await api.emails.send(
      { from: FROM, to, replyTo: REPLY_TO, subject: email.subject, html: email.html, text: email.text },
      { idempotencyKey: "checkout-confirmation/" + input.sessionId },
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

/** Acknowledgement to the consumer plus a copy to our inbox. */
export async function sendWithdrawalEmails(
  input: WithdrawalAcknowledgementInput & { userId: string },
): Promise<boolean> {
  const api = resend();
  if (!api) {
    console.error("[contract-emails] withdrawal acknowledgement not sent: missing RESEND_API_KEY");
    return false;
  }
  const ack = buildWithdrawalAcknowledgementEmail(input);
  const key = "withdrawal/" + input.userId + "/" + input.submittedAt;
  const [toConsumer, toUs] = await Promise.all([
    api.emails.send(
      { from: FROM, to: input.email, replyTo: REPLY_TO, subject: ack.subject, html: ack.html, text: ack.text },
      { idempotencyKey: key + "/ack" },
    ),
    api.emails.send(
      {
        from: FROM,
        to: WITHDRAWAL_INBOX,
        replyTo: input.email,
        subject: "[Withdrawal] " + input.email,
        text:
          "Withdrawal request via the online function\nReceived: " + input.submittedAt +
          "\nUser id: " + input.userId + "\nName: " + input.name + "\nEmail: " + input.email +
          "\nContract or order: " + (input.contractReference || "(not specified)") + "\nLocale: " + input.locale,
      },
      { idempotencyKey: key + "/inbox" },
    ),
  ]);
  if (toConsumer.error || toUs.error) {
    console.error("[contract-emails] withdrawal emails failed", toConsumer.error, toUs.error);
    return false;
  }
  return true;
}
