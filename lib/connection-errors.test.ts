import { describe, expect, it } from 'vitest'
import { classifyConnectionError, connectionHttpError, ConnectionError } from './connection-errors'

describe('connection errors', () => {
  it.each([
    [new Error('Rithmic login failed: 1 permission denied'), 'BROKER_PERMISSION_DENIED', 'RITHMIC_LOGIN_REJECTED'],
    [new Error('Rithmic WebSocket closed (1011 permission denied)'), 'BROKER_PERMISSION_DENIED', 'RITHMIC_WEBSOCKET_CLOSED'],
    [new Error('Rithmic WebSocket closed (1011 upstream restarted)'), 'NETWORK_ERROR', 'RITHMIC_WEBSOCKET_CLOSED'],
    [new Error('Rithmic login rejected: invalid username or password'), 'INVALID_CREDENTIALS', 'RITHMIC_LOGIN_REJECTED'],
    [new Error('Rithmic login failed: 1'), 'BROKER_REJECTED', 'RITHMIC_LOGIN_REJECTED'],
    [new Error('Timed out waiting for Rithmic message'), 'BROKER_TIMEOUT', 'TIMEOUT'],
    [new Error('fetch failed', { cause: { code: 'ECONNRESET' } }), 'NETWORK_ERROR', 'ECONNRESET'],
    [{ code: 'ETIMEDOUT' }, 'BROKER_TIMEOUT', 'ETIMEDOUT'],
    [{ name: 'TimeoutError' }, 'BROKER_TIMEOUT', 'TIMEOUT'],
    [{ code: 'P2002', message: 'Unique index included a username' }, 'STORAGE_FAILED', 'P2002'],
    [new Error('unexpected login response template 90'), 'BROKER_RESPONSE_INVALID', 'DECODE_ERROR'],
    ['FLEX_TOKEN_EXPIRED', 'INVALID_CREDENTIALS', 'FLEX_TOKEN_EXPIRED'],
    ['FLEX_IP_RESTRICTED', 'BROKER_PERMISSION_DENIED', 'FLEX_IP_RESTRICTED'],
    ['FLEX_RATE_LIMITED', 'RATE_LIMITED', 'FLEX_RATE_LIMITED'],
    ['IG_RATE_LIMITED', 'RATE_LIMITED', 'IG_RATE_LIMITED'],
    ['ENCRYPTION_KEY_MISSING', 'MISSING_APP_CONFIG', 'ENCRYPTION_KEY_MISSING'],
    ['two-factor authentication required', 'TWO_FACTOR_REQUIRED', 'TWO_FACTOR_REQUIRED'],
    ['CAPTCHA challenge', 'CAPTCHA_REQUIRED', 'CAPTCHA_REQUIRED'],
    [{ code: 'USERNAME_IN_RAW_ERROR', message: 'secret' }, 'UNKNOWN', 'UNKNOWN'],
  ])('classifies case %# without exposing the broker message', (error, code, upstreamCode) => {
    expect(classifyConnectionError(error)).toEqual({ code, upstreamCode, step: undefined })
  })

  it('uses the operation stage for unexpected storage and token exchange failures', () => {
    expect(classifyConnectionError(new Error('connection failed'), 'storage').code).toBe('STORAGE_FAILED')
    expect(classifyConnectionError(new Error('unknown'), 'token_exchange').code).toBe('TOKEN_EXCHANGE_FAILED')
    expect(classifyConnectionError(new ConnectionError('NO_ACCOUNTS', 'RITHMIC_EMPTY_ACCOUNTS', 'account_fetch')))
      .toEqual({ code: 'NO_ACCOUNTS', upstreamCode: 'RITHMIC_EMPTY_ACCOUNTS', step: 'account_fetch' })
  })

  it.each([
    [401, 'INVALID_CREDENTIALS'],
    [403, 'BROKER_PERMISSION_DENIED'],
    [429, 'RATE_LIMITED'],
    [504, 'BROKER_TIMEOUT'],
  ])('maps HTTP %s', (status, code) => {
    expect(connectionHttpError(status)).toBe(code)
  })
})
