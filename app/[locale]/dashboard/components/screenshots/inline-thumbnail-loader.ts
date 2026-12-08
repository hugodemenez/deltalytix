import { THUMBNAIL_RETRY_SECONDS } from '@/lib/trade-screenshots'

const MAX_CONCURRENT_LOADS = 4
const MAX_RETRIES = 3

export function createInlineThumbnailQueue() {
  const pending: Array<() => void> = []
  let active = 0

  function startNext() {
    if (active < MAX_CONCURRENT_LOADS) pending.shift()?.()
  }

  return (load: () => Promise<void>) => {
    const start = () => {
      active++
      void load().finally(() => {
        active--
        startNext()
      })
    }
    pending.push(start)
    startNext()
    return () => {
      const index = pending.indexOf(start)
      if (index !== -1) pending.splice(index, 1)
    }
  }
}

function retryAfterMs(value: string | null) {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  return (Date.parse(value) || 0) - Date.now()
}

export async function fetchInlineThumbnail(src: string, signal: AbortSignal): Promise<Blob | null> {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    const response = await fetch(src, { signal })
    if (response.ok) return response.blob()

    await response.body?.cancel()
    if (response.status !== 429 || retries === MAX_RETRIES) return null

    const delay = Math.max(
      THUMBNAIL_RETRY_SECONDS * 1000 * 2 ** retries,
      retryAfterMs(response.headers.get('Retry-After'))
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
