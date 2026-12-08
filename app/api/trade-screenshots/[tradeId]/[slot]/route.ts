import { NextResponse } from 'next/server'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import {
  freePlanEntryDateCutoff,
  parseInlineImage,
  parseInlineScreenshotSlot,
} from '@/lib/trade-screenshots'
import { getUserId } from '@/server/auth'
import { getSubscriptionDetails } from '@/server/subscription'

/**
 * Serves one inline (base64) trade screenshot as a real image so the
 * Screenshots gallery can lazy-load it instead of receiving every blob inside
 * the list payload. Only the signed-in user's own trades are readable, and the
 * free-plan trade window applies exactly as it does for the trade list.
 *
 * Slots: `a<index>` is an entry of `Trade.images`; `l1` / `l2` are the legacy
 * `imageBase64` / `imageBase64Second` fields.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ tradeId: string; slot: string }> }
) {
  const { tradeId, slot: rawSlot } = await params
  const slot = parseInlineScreenshotSlot(rawSlot)

  if (!slot) {
    return jsonError({
      code: 'not_found',
      message: 'Unknown screenshot slot.',
      hint: 'Use a slot such as a0, a1, l1 or l2.',
      request,
    })
  }

  let userId: string
  try {
    userId = await getUserId()
  } catch {
    return jsonError({
      code: 'unauthorized',
      message: 'Sign in to view trade screenshots.',
      hint: 'Open the dashboard while signed in and try again.',
      request,
    })
  }

  try {
    const subscription = await getSubscriptionDetails()
    const isSubscribed = subscription?.isActive || false

    const trade = await prisma.trade.findFirst({
      where: {
        id: tradeId,
        userId,
        ...(isSubscribed
          ? {}
          : { entryDate: { gte: freePlanEntryDateCutoff() } }),
      },
      select: { images: true, imageBase64: true, imageBase64Second: true },
    })

    const value = !trade
      ? null
      : slot === 'l1'
        ? trade.imageBase64
        : slot === 'l2'
          ? trade.imageBase64Second
          : trade.images[Number(slot.slice(1))]
    const image = value ? parseInlineImage(value) : null

    if (!image) {
      return jsonError({
        code: 'not_found',
        message: 'No inline screenshot was found for this trade.',
        hint: 'The screenshot may have been removed from the trade.',
        request,
      })
    }

    return new NextResponse(new Uint8Array(image.bytes), {
      headers: {
        'Content-Type': image.contentType,
        'Content-Length': String(image.bytes.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    console.error('[trade-screenshots] Failed to load inline screenshot', error)
    return jsonError({
      code: 'internal_error',
      message: 'The screenshot could not be loaded.',
      hint: 'Try again in a moment.',
      request,
    })
  }
}
