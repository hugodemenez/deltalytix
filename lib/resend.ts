import { Resend } from "resend"

export const RESEND_MISSING_KEY_WARNING =
  "[Resend] RESEND_API_KEY is not set; email sending is disabled."

/**
 * Lazily creates a Resend client.
 *
 * `new Resend(process.env.RESEND_API_KEY)` throws "Missing API key" when the
 * key is unset, so constructing it at module top level breaks `next build`
 * (and route loading) on self-hosted builds without Resend configured.
 * Call this inside the handler instead: it returns `null` and logs a warning
 * when `RESEND_API_KEY` is missing or empty, so callers can skip sending.
 * When the key is set, the returned client is identical to
 * `new Resend(process.env.RESEND_API_KEY)`.
 */
export function getResendClient(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.warn(RESEND_MISSING_KEY_WARNING)
    return null
  }
  return new Resend(apiKey)
}
