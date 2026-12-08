import { NextResponse } from 'next/server'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  parseInlineImage,
  hashContent,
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

    // Project only the requested image so a page of inline screenshots never
    // re-reads every blob of the trade for each request. Ownership and the
    // free-plan cutoff are part of the same query.
    const cutoff = isSubscribed ? null : freePlanEntryDateCutoff()
    const ownedTrade = {
      id: tradeId,
      userId,
      ...(cutoff ? { entryDate: { gte: cutoff } } : {}),
    }
    let value: string | null = null
    if (slot === 'l1') {
      const trade = await prisma.trade.findFirst({
        where: ownedTrade,
        select: { imageBase64: true },
      })
      value = trade?.imageBase64 ?? null
    } else if (slot === 'l2') {
      const trade = await prisma.trade.findFirst({
        where: ownedTrade,
        select: { imageBase64Second: true },
      })
      value = trade?.imageBase64Second ?? null
    } else {
      const rows = await prisma.$queryRaw<Array<{ value: string | null }>>(Prisma.sql`
        SELECT "images"[${Number(slot.slice(1)) + 1}] AS "value"
        FROM "public"."Trade"
        WHERE "id" = ${tradeId}
          AND "userId" = ${userId}
          ${cutoff ? Prisma.sql`AND "entryDate" >= ${cutoff}` : Prisma.empty}
        LIMIT 1
      `)
      value = rows[0]?.value ?? null
    }
    // `?v=` pins the URL to the content the gallery listed; if the slot was
    // replaced or shifted since, answer 404 instead of serving different bytes.
    const revision = new URL(request.url).searchParams.get('v')
    const stale = value && revision ? hashContent(value) !== revision : false
    const image = value && !stale ? parseInlineImage(value) : null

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
