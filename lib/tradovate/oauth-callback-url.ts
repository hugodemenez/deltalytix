const callbackKeys = ['code', 'state', 'error', 'error_description', 'error_uri', 'reason']

/** Remove OAuth redirect parameters from URLs attached by the analytics SDK. */
export function redactTradovateCallbackUrl(value: string): string {
  const relative = value.startsWith('/')
  let url: URL
  try {
    url = new URL(value, 'https://deltalytix.app')
  } catch {
    return value
  }
  if (!/\/dashboard\/(?:connections|import)\/?$/.test(url.pathname)) return value
  if (!url.searchParams.has('state') && !url.searchParams.has('code') &&
      !url.searchParams.has('error') && url.searchParams.get('oauth') !== 'tradovate') return value
  for (const key of callbackKeys) url.searchParams.delete(key)
  return relative ? url.pathname + url.search + url.hash : url.toString()
}
