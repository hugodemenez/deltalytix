'use server'

import { NextResponse } from "next/server";
import { createClient, getWebsiteURL } from "@/server/auth";
import { stripe } from "@/server/stripe";
import { getSubscriptionDetails } from "@/server/subscription";
import { getReferralBySlug } from "@/server/referral";
import { capturePostHogEvent, hasAnalyticsConsent, hasDeniedAnalyticsCookie, readRequestCountry } from "@/lib/posthog-server";
import { buildCheckoutStartedCapture } from "@/lib/conversion-analytics";
import { applySignupSuccess, hasSignupSuccess } from "@/lib/signup-redirect";
import {
  attributionToPersonSetOnce,
  attributionToPostHogProperties,
  attributionToStripeMetadata,
  minorUnitsToMajor,
} from "@/lib/attribution";
import {
  pendingPurchaseSetCookieHeader,
  readAttributionFromCookies,
} from "@/lib/attribution-server";
import {
  createCheckoutSessionWithPromoFallback,
  stripeCheckoutPromoParams,
} from "@/lib/back-to-work-promo";
import { resolveCheckoutAutoPromo } from "@/lib/black-friday-promo";
import {
  buildCheckoutConsentMetadata,
  checkoutConsentQuery,
  createCheckoutSessionWithTosFallback,
  parseCheckoutConsent,
  stripeCheckoutConsentParams,
  type CheckoutConsent,
} from "@/lib/checkout-consent";

// This endpoint renders no page of ours — it redirects straight to Stripe — so
// a signup marker arriving here would never reach the Google tag. Forward it to
// every URL that brings the user back instead. The account already exists at
// this point, so the signal is owed regardless of how checkout ends.
function buildReturnUrl(
    websiteURL: string,
    path: string,
    params: Record<string, string>,
    signupSuccess: boolean,
) {
    const url = new URL(path, websiteURL);
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }
    applySignupSuccess(url, signupSuccess);
    return url.toString();
}

function billingIntervalFromPrice(price: {
    type?: string | null;
    recurring?: { interval?: string | null; interval_count?: number | null } | null;
}, lookup_key: string): string {
    if (price.type === 'one_time' || lookup_key.includes('lifetime')) {
        return 'lifetime';
    }
    if (price.recurring?.interval_count === 3) return 'quarter';
    return price.recurring?.interval || 'month';
}

function authenticationRedirect(
    websiteURL: string,
    lookup_key: string,
    referral: string | null,
    promo_code: string | null,
    consent: CheckoutConsent,
) {
    const referralParam = referral ? `&referral=${encodeURIComponent(referral)}` : '';
    const promoParam = promo_code ? `&promo_code=${encodeURIComponent(promo_code)}` : '';
    return NextResponse.redirect(
        `${websiteURL}authentication?subscription=true&lookup_key=${encodeURIComponent(lookup_key)}${referralParam}${promoParam}${checkoutConsentQuery(consent)}`,
        303
    );
}

async function handleCheckoutSession(lookup_key: string, user: any, websiteURL: string, consent: CheckoutConsent, referral?: string | null, promo_code?: string | null, signupSuccess = false) {
    const subscriptionDetails = await getSubscriptionDetails();
    
    // If referral code is provided, validate it (but don't block checkout if invalid)
    if (referral) {
        try {
            const referralData = await getReferralBySlug(referral);
            if (!referralData) {
                // Invalid referral code, but don't block checkout - just remove it
                referral = null;
            } else if (user?.id && referralData.userId === user.id) {
                // User trying to use their own code, remove it
                referral = null;
            }
        } catch (error) {
            console.error('Error validating referral code:', error);
            // Don't block checkout if validation fails
            referral = null;
        }
    }

    if (subscriptionDetails?.isActive) {
        return NextResponse.redirect(
            buildReturnUrl(websiteURL, 'dashboard', { error: 'already_subscribed' }, signupSuccess),
            303
        );
    }

    // EU / French B2C: every paid checkout needs the explicit Terms acceptance
    // and withdrawal-right acknowledgement (Code de la consommation L221-28).
    // Without it, send the buyer back to the pricing card to tick both boxes.
    if (!consent.accepted) {
        return NextResponse.redirect(
            buildReturnUrl(
                websiteURL,
                'pricing',
                {
                    consent_required: 'true',
                    lookup_key,
                    ...(referral ? { referral } : {}),
                    ...(promo_code ? { promo_code } : {}),
                },
                signupSuccess,
            ),
            303
        );
    }
    const consentMetadata = buildCheckoutConsentMetadata(consent);

    // First, try to find existing customer
    const existingCustomers = await stripe.customers.list({
        email: user.email,
        limit: 1,
    });

    let customerId: string;
    let isFirstOrder = false;

    if (existingCustomers.data.length > 0) {
        // Use existing customer
        customerId = existingCustomers.data[0].id;
        
        // Check if customer has any previous subscriptions
        const subscriptions = await stripe.subscriptions.list({
            customer: customerId,
            status: 'all', // Include all subscription statuses
            limit: 1
        });
        
        isFirstOrder = subscriptions.data.length === 0;
    } else {
        // Create new customer if none exists
        const newCustomer = await stripe.customers.create({
            email: user.email,
        });
        customerId = newCustomer.id;
        isFirstOrder = true;
    }

    const prices = await stripe.prices.list({
        lookup_keys: [lookup_key],
        expand: ['data.product'],
    });

    if (!prices.data.length) {
        return NextResponse.json({ message: "Price not found" }, { status: 404 });
    }

    const price = prices.data[0];
    const isLifetimePlan = price.type === 'one_time' || lookup_key.includes('lifetime');
    const billingInterval = billingIntervalFromPrice(price, lookup_key);
    const productName =
        typeof price.product === 'object' && price.product && 'name' in price.product
            ? String((price.product as { name?: string }).name || lookup_key)
            : lookup_key;
    const plan = productName.toUpperCase();

    // Calculate remaining trial days if there was a previous trial (only for recurring plans)
    let trialDays = 0;
    
    if (!isLifetimePlan && subscriptionDetails?.trialEndsAt) {
        const now = new Date();
        const trialEnd = new Date(subscriptionDetails.trialEndsAt);
        
        if (trialEnd > now) {
            // If trial end is in future, calculate remaining days
            const remainingDays = Math.ceil((trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            trialDays = Math.min(remainingDays, trialDays);
        } else {
            // If trial has ended, no new trial
            trialDays = 0;
        }
    }

    // Create session with appropriate mode based on price type
    const analyticsConsent = await hasAnalyticsConsent();
    const consentDenied = await hasDeniedAnalyticsCookie();
    const visitorCountry = await readRequestCountry();
    const attribution = await readAttributionFromCookies();
    const attributionMeta = attributionToStripeMetadata(attribution);
    const autoPromo = resolveCheckoutAutoPromo({
        lookupKey: price.lookup_key ?? lookup_key,
        interval: price.recurring?.interval,
        intervalCount: price.recurring?.interval_count,
        currency: price.currency,
        isLifetime: isLifetimePlan,
        priceType: price.type,
        unitAmount: price.unit_amount,
    });
    const sessionConfig: any = {
        customer: customerId,
        metadata: {
            plan: lookup_key,
            posthog_distinct_id: user.id,
            ...(visitorCountry && { visitor_country: visitorCountry }),
            ...(referral && { referral_code: referral }),
            ...(promo_code && { promo_code: promo_code }),
            ...(autoPromo
                ? {
                    auto_promotion_code: autoPromo.promotionCode,
                    auto_promo_campaign: autoPromo.campaign,
                    auto_promo_discount_stripped: 'false',
                }
                : {}),
            ...attributionMeta,
            ...(analyticsConsent
                ? { analytics_consent: 'granted' }
                : consentDenied
                    ? { analytics_consent: 'denied' }
                    : {}),
            ...consentMetadata,
        },
        ...stripeCheckoutConsentParams(consent, websiteURL),
        line_items: [
            {
                price: price.id,
                quantity: 1,
            },
        ],
        success_url: buildReturnUrl(
            websiteURL,
            'dashboard',
            { success: 'true', referral_applied: referral ? 'true' : 'false' },
            signupSuccess,
        ),
        // Abandoning checkout does not undo the registration, so the marker
        // rides the cancel path too.
        cancel_url: buildReturnUrl(websiteURL, 'pricing', { canceled: 'true' }, signupSuccess),
        // promo_code query/form field stays metadata-only. Auto-apply is
        // resolved once above. During a Black Friday phase that result is
        // the only discount. Back-to-Work applies only outside both Paris
        // windows. Stripe forbids combining discounts with
        // allow_promotion_codes.
        ...stripeCheckoutPromoParams(autoPromo?.promotionCode),
    };

    if (isLifetimePlan) {
        // One-time payment mode for lifetime plans
        sessionConfig.mode = 'payment';
        sessionConfig.payment_intent_data = { metadata: consentMetadata };
    } else {
        // Subscription mode for recurring plans
        sessionConfig.mode = 'subscription';
        sessionConfig.payment_method_collection = 'if_required';
        
        // Add subscription-specific configuration
        sessionConfig.subscription_data = {
            metadata: consentMetadata,
            ...(trialDays > 0 ? { trial_period_days: trialDays } : {}),
        };
    }

    // If Stripe rejects the auto-applied promotion, retry without the
    // discount instead of failing checkout.
    const { session, discountStripped } = await createCheckoutSessionWithPromoFallback(
        (params) =>
            createCheckoutSessionWithTosFallback(
                (finalParams) =>
                    stripe.checkout.sessions.create(
                        finalParams as Parameters<typeof stripe.checkout.sessions.create>[0],
                    ),
                params,
            ),
        sessionConfig,
    );

    const attributionProps = attributionToPostHogProperties(attribution);
    const setOnce = attributionToPersonSetOnce(attribution);
    const amount =
        minorUnitsToMajor(session.amount_total) ??
        minorUnitsToMajor(price.unit_amount);

    await capturePostHogEvent(buildCheckoutStartedCapture({
        distinctId: user.id,
        country: visitorCountry,
        consentDenied,
        properties: {
            lookup_key,
            plan,
            billing_interval: billingInterval,
            currency: (session.currency || price.currency || 'eur').toLowerCase(),
            ...(amount !== null ? { amount, revenue: amount } : {}),
            ...(promo_code ? { promo_code } : {}),
            ...(autoPromo
                ? {
                    auto_promotion_code: autoPromo.promotionCode,
                    auto_promo_campaign: autoPromo.campaign,
                    auto_promo_discount_stripped: discountStripped,
                }
                : {}),
            is_lifetime: isLifetimePlan,
            has_referral: Boolean(referral),
            has_promo_code: Boolean(promo_code),
            stripe_checkout_session_id: session.id,
            ...attributionProps,
            ...(setOnce ? { $set_once: setOnce } : {}),
        },
    }));

    const response = NextResponse.redirect(session.url as string, 303);

    // Stash expected purchase value for the Google Ads conversion tag on return.
    // Prefer Stripe session amount_total; fall back to the catalog unit_amount.
    const revenueMajor =
        minorUnitsToMajor(session.amount_total) ??
        minorUnitsToMajor(price.unit_amount);
    if (revenueMajor && revenueMajor > 0) {
        response.headers.append(
            'Set-Cookie',
            pendingPurchaseSetCookieHeader({
                revenue: revenueMajor,
                currency: (session.currency || price.currency || 'eur').toLowerCase(),
                transaction_id: session.id,
                plan,
                billing_interval: billingInterval,
            }),
        );
    }

    return response;
}

export async function POST(req: Request) {
    const body = await req.formData();
    const websiteURL = await getWebsiteURL();

    if (!body.get('lookup_key')) {
        return NextResponse.json({ message: "Lookup key is required" }, { status: 400 });
    }

    const lookup_key = body.get('lookup_key') as string;
    const referral = body.get('referral') as string | null;
    const promo_code = body.get('promo_code') as string | null;
    const consent = parseCheckoutConsent(body);

    const supabase = await createClient();
    const {data:{user}} = await supabase.auth.getUser();
    
    if (!user) {
        return authenticationRedirect(websiteURL, lookup_key, referral, promo_code, consent);
    }

    return handleCheckoutSession(lookup_key, user, websiteURL, consent, referral, promo_code, false);
}

export async function GET(req: Request) {
    const websiteURL = await getWebsiteURL();
    const { searchParams } = new URL(req.url);
    const lookup_key = searchParams.get('lookup_key');
    const referral = searchParams.get('referral');
    const promo_code = searchParams.get('promo_code');
    const consent = parseCheckoutConsent(searchParams);

    if (!lookup_key) {
        return NextResponse.json({ message: "Lookup key is required" }, { status: 400 });
    }

    const supabase = await createClient();
    const {data:{user}} = await supabase.auth.getUser();
    
    if (!user) {
        return authenticationRedirect(websiteURL, lookup_key, referral, promo_code, consent);
    }

    return handleCheckoutSession(
        lookup_key,
        user,
        websiteURL,
        consent,
        referral,
        promo_code,
        hasSignupSuccess(searchParams),
    );
}
