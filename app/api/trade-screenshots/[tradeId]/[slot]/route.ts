import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import sharp from 'sharp'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  parseInlineImage,
  parseInlineScreenshotSlot,
  parseScreenshotThumbnailWidth,
  THUMBNAIL_RETRY_SECONDS,
} from '@/lib/trade-screenshots'
import { getUserId } from '@/server/auth'
import { getSubscriptionDetails } from '@/server/subscription'

// Allow older uploads above the editor's 5 MB limit while bounding thumbnail work.
const MAX_THUMBNAIL_DATA_URL_LENGTH = 14_000_000
const MAX_THUMBNAIL_WAITERS = 12
let availableThumbnailWorkers = 4
const thumbnailWaiters: Array<() => void> = []

type ThumbnailAdmission = 'acquired' | 'aborted' | 'full'

async function acquireThumbnailWorker(signal: AbortSignal): Promise<ThumbnailAdmission> {
  if (signal.aborted) return 'aborted'
  if (availableThumbnailWorkers > 0) {
    availableThumbnailWorkers--
    return 'acquired'
  }
  if (thumbnailWaiters.length >= MAX_THUMBNAIL_WAITERS) return 'full'

  return new Promise((resolve) => {
    const grant = () => {
      signal.removeEventListener('abort', abort)
      resolve('acquired')
    }
    const abort = () => {
      thumbnailWaiters.splice(thumbnailWaiters.indexOf(grant), 1)
      resolve('aborted')
    }
    thumbnailWaiters.push(grant)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function releaseThumbnailWorker() {
  const next = thumbnailWaiters.shift()
  if (next) next()
  else availableThumbnailWorkers++
}

async function resizeThumbnail(bytes: Buffer, width: number, signal: AbortSignal) {
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 })
    const { format } = await image.metadata()
    if (signal.aborted) return null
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

  const { searchParams } = new URL(request.url)
  const revision = searchParams.get('v')
  const width = parseScreenshotThumbnailWidth(searchParams.get('w'))
  const aborted = () => jsonError({
    code: 'bad_request',
    status: 499,
    message: 'The screenshot request was canceled.',
    hint: 'Request the screenshot again if needed.',
    request,
  })

  if (width) {
    const admission = await acquireThumbnailWorker(request.signal)
    if (admission === 'aborted') return aborted()
    if (admission === 'full') {
      return jsonError({
        code: 'rate_limited',
        message: 'Too many screenshot thumbnails are loading.',
        hint: 'Retry the thumbnail after the indicated delay.',
        request,
        headers: { 'Retry-After': String(THUMBNAIL_RETRY_SECONDS) },
      })
    }
  }

  try {
    if (request.signal.aborted) return aborted()
    const subscription = await getSubscriptionDetails()
    if (request.signal.aborted) return aborted()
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
    if (request.signal.aborted) return aborted()
    // Match PostgreSQL md5(text) in the gallery list query.
    const contentRevision = value ? createHash('md5').update(value, 'utf8').digest('hex') : null
    const stale = revision !== null && contentRevision !== revision
    const image = value && !stale ? parseInlineImage(value) : null

    const notFound = () => jsonError({
      code: 'not_found',
      message: 'No inline screenshot was found for this trade.',
      hint: 'The screenshot may have been removed from the trade.',
      request,
    })
    if (!image || !value) return notFound()

    const cacheHeaders = {
      'Cache-Control': revision ? 'private, max-age=3600, must-revalidate' : 'private, no-store',
      'Vary': 'Cookie',
      'X-Content-Type-Options': 'nosniff',
    }
    const matchesEtag = (etag: string) => request.headers.get('if-none-match')?.split(',').some((tag) => {
      const candidate = tag.trim()
      return candidate === '*' || candidate.replace(/^W\//, '') === etag
    })
    const unchanged = (etag: string) =>
      new NextResponse(null, { status: 304, headers: { ...cacheHeaders, 'ETag': etag } })

    const thumbnailWidth = value.length <= MAX_THUMBNAIL_DATA_URL_LENGTH ? width : null
    const originalEtag = `"${contentRevision}"`
    const preferredEtag = thumbnailWidth ? `"${contentRevision}-webp-${thumbnailWidth}"` : originalEtag
    if (matchesEtag(preferredEtag)) return unchanged(preferredEtag)

    const thumbnail = thumbnailWidth ? await resizeThumbnail(image.bytes, thumbnailWidth, request.signal) : null
    if (request.signal.aborted) return aborted()
    const bytes = thumbnail ?? image.bytes
    const etag = thumbnail ? preferredEtag : originalEtag
    if (etag !== preferredEtag && matchesEtag(etag)) return unchanged(etag)

    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        ...cacheHeaders,
        'ETag': etag,
        'Content-Type': thumbnail ? 'image/webp' : image.contentType,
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
  } finally {
    if (width) releaseThumbnailWorker()
  }
}
