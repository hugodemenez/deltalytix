import { expect, it } from 'vitest'
import { mapIgAuthError } from './errors'
import { IgApiError } from './types'

it.each([
  [new IgApiError('IG_SESSION_REJECTED', 'error.security.invalid-details', 401), 'IG_INVALID_CREDENTIALS'],
  [new IgApiError('IG_SESSION_REJECTED', 'error.security.api-key-invalid', 403), 'IG_API_KEY_REJECTED'],
  [new IgApiError('IG_SESSION_REJECTED', 'error.public-api.exceeded-api-key-allowance', 429), 'IG_RATE_LIMITED'],
  [new IgApiError('BROKER_RESPONSE_INVALID', 'Missing session tokens', 200), 'BROKER_RESPONSE_INVALID'],
  [new Error('Failed to fetch'), 'NETWORK_ERROR'],
  [new Error('Sensitive broker error'), 'UNKNOWN'],
])('returns a localized error key without exposing the response (%#)', (error, code) => {
  expect(mapIgAuthError(error, 'demo')).toEqual(
    code === 'IG_API_KEY_REJECTED' ? { error: code, errorParams: { environment: 'Demo' } } : { error: code },
  )
})
