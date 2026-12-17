import { describe, expect, it } from 'vitest'
import { redactTradovateCallbackUrl } from './oauth-callback-url'

describe('Tradovate callback URL analytics redaction', () => {
  it('removes OAuth credentials and provider messages while preserving unrelated parameters', () => {
    expect(redactTradovateCallbackUrl('https://example.test/fr/dashboard/connections?code=secret&state=secret&view=all'))
      .toBe('https://example.test/fr/dashboard/connections?view=all')
    expect(redactTradovateCallbackUrl('/fr/dashboard/import?error=access_denied&error_description=private'))
      .toBe('/fr/dashboard/import')
  })

  it('preserves URLs outside the callback paths', () => {
    const url = 'https://example.test/dashboard/settings?code=other'
    expect(redactTradovateCallbackUrl(url)).toBe(url)
  })
})
