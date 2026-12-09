import { THUMBNAIL_RETRY_SECONDS } from '@/lib/trade-screenshots'

const MAX_CONCURRENT_LOADS = 4
const MAX_RETRIES = 3
const ATTEMPT_TIMEOUT_MS = 15_000

export function createInlineThumbnailQueue() {
  const pending: Array<() => void> = []
  let active = 0

  function startNext() {
    if (active < MAX_CONCURRENT_LOADS) pending.shift()?.()
  }

  return <T>(load: () => Promise<T>, signal: AbortSignal) => new Promise<T>((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = () => {
      pending.splice(pending.indexOf(start), 1)
      reject(signal.reason)
    }
    const start = async () => {
      signal.removeEventListener('abort', cancel)
      active++
      try {
        resolve(await load())
      } catch (error) {
        reject(error)
      } finally {
        active--
        startNext()
      }
    }
    signal.addEventListener('abort', cancel, { once: true })
    pending.push(start)
    startNext()
  })
}

function retryAfterMs(value: string | null) {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  return (Date.parse(value) || 0) - Date.now()
}

async function fetchThumbnailAttempt(src: string, signal: AbortSignal) {
  const timeout = new AbortController()
  const timer = window.setTimeout(() => timeout.abort(), ATTEMPT_TIMEOUT_MS)
  try {
    const response = await fetch(src, { signal: AbortSignal.any([signal, timeout.signal]) })
    if (response.ok) return await response.blob()

    await response.body?.cancel()
    return response.status === 429
      ? { retryAfter: retryAfterMs(response.headers.get('Retry-After')) }
      : null
  } catch (error) {
    if (signal.aborted || !timeout.signal.aborted) throw error
    return { retryAfter: 0 }
  } finally {
    window.clearTimeout(timer)
  }
}

export async function fetchInlineThumbnail(
  src: string,
  signal: AbortSignal,
  enqueue: ReturnType<typeof createInlineThumbnailQueue>
): Promise<Blob | null> {
  for (let retries = 0; ; retries++) {
    const attempt = await enqueue(() => fetchThumbnailAttempt(src, signal), signal)
    if (!attempt || !('retryAfter' in attempt)) return attempt
    if (retries === MAX_RETRIES) return null

    const delay = Math.max(
      THUMBNAIL_RETRY_SECONDS * 1000 * 2 ** retries,
      attempt.retryAfter
    )
    // A longer delay would overflow the browser timer and retry immediately.
    if (signal.aborted || delay > 2_147_483_647) return null

    await new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = window.setTimeout(finish, delay)
      signal.addEventListener('abort', finish, { once: true })
    })
  }
}
