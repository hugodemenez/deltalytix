import posthog from "posthog-js";

import { readStoredConsentSettings } from "@/lib/consent-settings";
import { readClientCountry } from "@/lib/consent-region";
import {
  buildPostHogBrowserInitConfig,
  resolvePostHogBrowserInitInput,
} from "@/lib/posthog-browser-config";
import { syncPostHogSessionRecording } from "@/lib/posthog-session-recording";

import { redactTradovateCallbackUrl } from "@/lib/tradovate/oauth-callback-url";

const projectToken = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;

if (projectToken) {
  const initInput = resolvePostHogBrowserInitInput({
    cookieHeader: document.cookie,
    storedConsent: readStoredConsentSettings(),
    country: readClientCountry(),
  });

  posthog.init(projectToken, {
    ...buildPostHogBrowserInitConfig(initInput),
    before_send(event) {
      if (!event) return event;
      for (const properties of [event.properties, event.$set, event.$set_once]) {
        if (!properties) continue;
        for (const [key, value] of Object.entries(properties)) {
          if (typeof value === "string" && /url|referrer/i.test(key)) {
            properties[key] = redactTradovateCallbackUrl(value);
          }
        }
      }
      return event;
    },
  });

  // Replay is on in PostHog project 50101. Do not hard-disable it here —
  // start only with identified analytics consent, and stop otherwise.
  // Inputs are always masked via session_recording.maskAllInputs.
  syncPostHogSessionRecording(posthog, initInput.identifiedConsent);
}

export { posthog };
