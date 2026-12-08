import { NextResponse } from 'next/server'
import sharp from 'sharp'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  parseInlineImage,
  hashContent,
  parseInlineScreenshotSlot,
  parseScreenshotThumbnailWidth,
} from '@/lib/trade-screenshots'
import { getUserId } from '@/server/auth'
import { getSubscriptionDetails } from '@/server/subscription'

// Allow older uploads above the editor's 5 MB limit while bounding thumbnail work.
const MAX_THUMBNAIL_DATA_URL_LENGTH = 14_000_000
let availableThumbnailWorkers = 4
const thumbnailWaiters: Array<() => void> = []

async function resizeThumbnail(bytes: Buffer, width: number, signal: AbortSignal) {
  if (availableThumbnailWorkers > 0) {
    availableThumbnailWorkers--
  } else {
    await new Promise<void>((resolve) => thumbnailWaiters.push(resolve))
  }

  try {
    if (signal.aborted) return null
    const image = sharp(bytes, { limitInputPixels: 40_000_000 })
    const { format } = await image.metadata()
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp' && format !== 'gif') {
      return null
    }
    return await image
      .rotate()
      .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer()
  } catch {
    return null
  } finally {
    const next = thumbnailWaiters.shift()
    if (next) next()
    else availableThumbnailWorkers++
  }
}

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
    const { searchParams } = new URL(request.url)
    const revision = searchParams.get('v')
    const width = parseScreenshotThumbnailWidth(searchParams.get('w'))
    const contentRevision = value ? hashContent(value) : null
    const stale = revision !== null && contentRevision !== revision
    const image = value && !stale && (!width || value.length <= MAX_THUMBNAIL_DATA_URL_LENGTH)
      ? parseInlineImage(value)
      : null

    const notFound = () => jsonError({
      code: 'not_found',
      message: 'No inline screenshot was found for this trade.',
      hint: 'The screenshot may have been removed from the trade.',
      request,
    })
    if (!image) return notFound()

    const etag = `"${contentRevision}${width ? `-webp-${width}` : ''}"`
    const cacheHeaders = {
      'Cache-Control': revision ? 'private, max-age=31536000, immutable' : 'private, no-store',
      'ETag': etag,
      'Vary': 'Cookie',
      'X-Content-Type-Options': 'nosniff',
    }
    if (request.headers.get('if-none-match')?.split(',').some((tag) => {
      const candidate = tag.trim()
      return candidate === '*' || candidate.replace(/^W\//, '') === etag
    })) {
      return new NextResponse(null, { status: 304, headers: cacheHeaders })
    }

    const bytes = width ? await resizeThumbnail(image.bytes, width, request.signal) : image.bytes
    if (!bytes) return notFound()
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        ...cacheHeaders,
        'Content-Type': width ? 'image/webp' : image.contentType,
        'Content-Length': String(bytes.length),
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
