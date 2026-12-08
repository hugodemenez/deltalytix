import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import sharp from 'sharp'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  MAX_SCREENSHOT_DATA_URL_BYTES,
  parseInlineImage,
  parseInlineScreenshotSlot,
  parseScreenshotThumbnailWidth,
  THUMBNAIL_RETRY_SECONDS,
} from '@/lib/trade-screenshots'
import { getUserId } from '@/server/auth'
import { getSubscriptionDetails } from '@/server/subscription'

const MAX_SCREENSHOT_WORKERS = 4
const MAX_SCREENSHOT_WAITERS = 12
const MAX_USER_SCREENSHOT_WORKERS = 2
const MAX_USER_SCREENSHOT_WAITERS = 6
const THUMBNAIL_TIMEOUT_SECONDS = 8
let activeScreenshotWorkers = 0

type UserScreenshotRequests = { active: number; waiting: number }
const screenshotRequestsByUser = new Map<string, UserScreenshotRequests>()
const screenshotWaiters: Array<{ user: UserScreenshotRequests; grant: () => void }> = []

type ScreenshotAdmission = 'acquired' | 'aborted' | 'full'

function removeIdleScreenshotUser(userId: string, user: UserScreenshotRequests) {
  if (user.active === 0 && user.waiting === 0) screenshotRequestsByUser.delete(userId)
}

async function acquireScreenshotWorker(userId: string, signal: AbortSignal): Promise<ScreenshotAdmission> {
  if (signal.aborted) return 'aborted'
  const user = screenshotRequestsByUser.get(userId) ?? { active: 0, waiting: 0 }
  const start = () => {
    activeScreenshotWorkers++
    user.active++
    return 'acquired' as const
  }
  if (activeScreenshotWorkers < MAX_SCREENSHOT_WORKERS && user.active < MAX_USER_SCREENSHOT_WORKERS) {
    screenshotRequestsByUser.set(userId, user)
    return start()
  }
  if (screenshotWaiters.length >= MAX_SCREENSHOT_WAITERS || user.waiting >= MAX_USER_SCREENSHOT_WAITERS) {
    return 'full'
  }

  screenshotRequestsByUser.set(userId, user)
  user.waiting++
  return new Promise((resolve) => {
    const waiter = {
      user,
      grant: () => {
        signal.removeEventListener('abort', abort)
        user.waiting--
        resolve(start())
      },
    }
    const abort = () => {
      screenshotWaiters.splice(screenshotWaiters.indexOf(waiter), 1)
      user.waiting--
      removeIdleScreenshotUser(userId, user)
      resolve('aborted')
    }
    screenshotWaiters.push(waiter)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function releaseScreenshotWorker(userId: string) {
  const user = screenshotRequestsByUser.get(userId)!
  activeScreenshotWorkers--
  user.active--
  removeIdleScreenshotUser(userId, user)

  // Skip requests from users already at their active limit.
  const next = screenshotWaiters.findIndex(({ user }) => user.active < MAX_USER_SCREENSHOT_WORKERS)
  if (next !== -1) screenshotWaiters.splice(next, 1)[0].grant()
}

function matchesRasterSignature(bytes: Buffer, format: string) {
  const header = bytes.toString('latin1', 0, 12)
  switch (format) {
    case 'png': return header.startsWith('\x89PNG\r\n\x1a\n')
    case 'jpeg': return header.startsWith('\xff\xd8\xff')
    case 'webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP'
    case 'gif': return header.startsWith('GIF87a') || header.startsWith('GIF89a')
    default: return false
  }
}

async function resizeThumbnail(bytes: Buffer, format: string, width: number, signal: AbortSignal) {
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 })
    const metadata = await image.metadata()
    if (signal.aborted || metadata.format !== format) return null
    return await image
      .rotate()
      .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .webp()
      .timeout({ seconds: THUMBNAIL_TIMEOUT_SECONDS })
      .toBuffer()
  } catch {
    return null
  }
}

function startThumbnailResize(bytes: Buffer, format: string, width: number, signal: AbortSignal) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, THUMBNAIL_TIMEOUT_SECONDS * 1000)
  })
  const work = resizeThumbnail(bytes, format, width, AbortSignal.any([signal, controller.signal]))
    .finally(() => clearTimeout(timer))
  return { work, result: Promise.race([work, deadline]) }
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
  const requestedWidth = searchParams.get('w')
  const width = parseScreenshotThumbnailWidth(requestedWidth)
  if (requestedWidth !== null && width === null) {
    return jsonError({
      code: 'bad_request',
      message: 'Unsupported screenshot thumbnail width.',
      hint: 'Use w=320 or w=640 for a thumbnail, or omit w for the original.',
      request,
    })
  }
  const aborted = () => jsonError({
    code: 'bad_request',
    status: 499,
    message: 'The screenshot request was canceled.',
    hint: 'Request the screenshot again if needed.',
    request,
  })

  const admission = await acquireScreenshotWorker(userId, request.signal)
  if (admission === 'aborted') return aborted()
  if (admission === 'full') {
    return jsonError({
      code: 'rate_limited',
      message: 'Too many screenshots are loading.',
      hint: 'Retry the screenshot after the indicated delay.',
      request,
      headers: { 'Retry-After': String(THUMBNAIL_RETRY_SECONDS) },
    })
  }

  let resize: ReturnType<typeof startThumbnailResize> | undefined
  try {
    if (request.signal.aborted) return aborted()
    const subscription = await getSubscriptionDetails()
    if (request.signal.aborted) return aborted()
    const isSubscribed = subscription?.isActive || false

    // Project only the requested image and leave oversized values in PostgreSQL.
    const cutoff = isSubscribed ? null : freePlanEntryDateCutoff()
    const imageSlot = slot === 'l1' ? Prisma.sql`"imageBase64"`
      : slot === 'l2' ? Prisma.sql`"imageBase64Second"`
      : Prisma.sql`"images"[${Number(slot.slice(1)) + 1}]`
    const [row] = await prisma.$queryRaw<Array<{ value: string | null; tooLarge: boolean | null }>>(Prisma.sql`
      SELECT
        CASE WHEN octet_length(value) <= ${MAX_SCREENSHOT_DATA_URL_BYTES} THEN value END AS value,
        octet_length(value) > ${MAX_SCREENSHOT_DATA_URL_BYTES} AS "tooLarge"
      FROM (
        SELECT ${imageSlot} AS value
        FROM "public"."Trade"
        WHERE "id" = ${tradeId}
          AND "userId" = ${userId}
          ${cutoff ? Prisma.sql`AND "entryDate" >= ${cutoff}` : Prisma.empty}
        LIMIT 1
      ) AS screenshot
    `)
    if (request.signal.aborted) return aborted()
    if (row?.tooLarge) {
      return jsonError({
        code: 'bad_request',
        status: 413,
        message: 'The screenshot exceeds the size limit.',
        hint: 'Replace the screenshot with a smaller image.',
        request,
      })
    }
    const value = row?.value
    // Match PostgreSQL md5(text) in the gallery list query so `?v=` pins the
    // URL to the listed content even if the slot has since changed.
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

    const thumbnailError = () => jsonError({
      code: 'unprocessable_entity',
      message: 'The screenshot thumbnail could not be generated.',
      hint: 'Open the full screenshot or replace it with a smaller image.',
      request,
    })
    const format = image.contentType === 'image/jpg' ? 'jpeg' : image.contentType.slice('image/'.length)
    if (width && !matchesRasterSignature(image.bytes, format)) return thumbnailError()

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

    const etag = width ? `"${contentRevision}-webp-${width}"` : `"${contentRevision}"`
    if (matchesEtag(etag)) return unchanged(etag)

    if (width) resize = startThumbnailResize(image.bytes, format, width, request.signal)
    const thumbnail = resize ? await resize.result : null
    if (request.signal.aborted) return aborted()
    if (width && !thumbnail) return thumbnailError()
    const bytes = thumbnail ?? image.bytes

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
    // A response deadline can expire while Sharp is still running. Keep that
    // work counted against the limit until the native operation settles.
    if (resize) void resize.work.finally(() => releaseScreenshotWorker(userId))
    else releaseScreenshotWorker(userId)
  }
}
