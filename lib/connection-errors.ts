export const connectionErrorCodes = [
  'INVALID_CREDENTIALS', 'BROKER_PERMISSION_DENIED', 'BROKER_REJECTED',
  'BROKER_TIMEOUT', 'NETWORK_ERROR', 'BROKER_RESPONSE_INVALID',
  'TWO_FACTOR_REQUIRED', 'CAPTCHA_REQUIRED', 'TOKEN_EXCHANGE_FAILED',
  'MISSING_APP_CONFIG', 'NO_ACCOUNTS', 'STORAGE_FAILED', 'RATE_LIMITED',
  'OAUTH_STATE_INVALID', 'OAUTH_DENIED', 'USER_NOT_AUTHENTICATED',
  'HISTORY_START_REQUIRED', 'UNKNOWN',
] as const

export type ConnectionErrorCode = (typeof connectionErrorCodes)[number]

export type ConnectionStep =
  | 'credentials_submit'
  | 'oauth_start'
  | 'oauth_callback'
  | 'token_exchange'
  | 'account_fetch'
  | 'initial_sync'
  | 'storage'

const knownCodes = new Set<string>(connectionErrorCodes)
const networkCodes = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET',
])
const timeoutCodes = new Set([
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

const brokerCodes: Readonly<Partial<Record<string, ConnectionErrorCode>>> = {
  CREDENTIALS_REQUIRED: 'INVALID_CREDENTIALS',
  TOKEN_MALFORMED: 'INVALID_CREDENTIALS',
  QUERY_ID_MALFORMED: 'INVALID_CREDENTIALS',
  FLEX_TOKEN_INVALID: 'INVALID_CREDENTIALS',
  FLEX_TOKEN_EXPIRED: 'INVALID_CREDENTIALS',
  FLEX_QUERY_INVALID: 'INVALID_CREDENTIALS',
  FLEX_IP_RESTRICTED: 'BROKER_PERMISSION_DENIED',
  FLEX_SERVICE_INACTIVE: 'BROKER_PERMISSION_DENIED',
  FLEX_STATEMENT_TIMEOUT: 'BROKER_TIMEOUT',
  FLEX_UNREACHABLE: 'NETWORK_ERROR',
  FLEX_RATE_LIMITED: 'RATE_LIMITED',
  FLEX_MALFORMED_RESPONSE: 'BROKER_RESPONSE_INVALID',
  FLEX_STATEMENT_FAILED: 'BROKER_REJECTED',
  FLEX_UNKNOWN_ERROR: 'BROKER_REJECTED',
  FLEX_REFERENCE_INVALID: 'BROKER_RESPONSE_INVALID',
  FLEX_LEGACY_QUERY: 'BROKER_REJECTED',
  FLEX_ACCOUNT_INVALID: 'NO_ACCOUNTS',
  QUERY_HAS_NO_TRADES_SECTION: 'BROKER_RESPONSE_INVALID',
  QUERY_MISSING_FIELDS: 'BROKER_RESPONSE_INVALID',
  QUERY_UNPARSEABLE_DATES: 'BROKER_RESPONSE_INVALID',
  SAVE_TRADES_FAILED: 'STORAGE_FAILED',
  CONFIG_NOT_SET: 'MISSING_APP_CONFIG',
  ENCRYPTION_KEY_MISSING: 'MISSING_APP_CONFIG',
  HISTORICAL_HOST_UNRESOLVED: 'BROKER_RESPONSE_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXCHANGE_FAILED',
  IG_INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  IG_IDENTIFIER_INVALID: 'INVALID_CREDENTIALS',
  IG_API_KEY_REJECTED: 'INVALID_CREDENTIALS',
  IG_API_KEY_DISABLED: 'BROKER_PERMISSION_DENIED',
  IG_ACCOUNT_LOCKED: 'BROKER_PERMISSION_DENIED',
  IG_PASSWORD_ENCRYPTION_REQUIRED: 'BROKER_PERMISSION_DENIED',
  IG_RATE_LIMITED: 'RATE_LIMITED',
}

export function asConnectionErrorCode(value: unknown): ConnectionErrorCode | undefined {
  return typeof value === 'string' && knownCodes.has(value)
    ? value as ConnectionErrorCode
    : undefined
}

export function connectionHttpError(status: number): ConnectionErrorCode | undefined {
  if (status === 401) return 'INVALID_CREDENTIALS'
  if (status === 403) return 'BROKER_PERMISSION_DENIED'
  if (status === 429) return 'RATE_LIMITED'
  if (status === 408 || status === 504) return 'BROKER_TIMEOUT'
  if (status >= 500) return 'BROKER_REJECTED'
}

export class ConnectionError extends Error {
  constructor(
    public readonly code: ConnectionErrorCode,
    public readonly upstreamCode: string,
    public readonly step?: ConnectionStep,
  ) {
    super(code)
    this.name = 'ConnectionError'
  }
}

/** Broker messages are used only for classification. They must never be logged or returned. */
export function classifyConnectionError(
  error: unknown,
  step?: ConnectionStep,
): { code: ConnectionErrorCode; upstreamCode: string; step?: ConnectionStep } {
  if (error instanceof ConnectionError) {
    return { code: error.code, upstreamCode: error.upstreamCode, step: error.step ?? step }
  }

  const record = error as { name?: string; message?: string; code?: string; cause?: { code?: string } } | null
  const upstream = typeof error === 'string' ? error : record?.code ?? record?.cause?.code ?? ''
  const name = typeof record?.name === 'string' ? record.name : ''
  const sourceMessage = typeof error === 'string' ? error : record?.message
  const message = typeof sourceMessage === 'string' ? sourceMessage.toLowerCase() : ''
  const result = (code: ConnectionErrorCode, upstreamCode: string = code) =>
    ({ code, upstreamCode, step })

  if (/^P\d{4}$/.test(upstream) || name.startsWith('PrismaClient')) {
    return result('STORAGE_FAILED', /^P\d{4}$/.test(upstream) ? upstream : 'PRISMA_ERROR')
  }
  if (step === 'storage') return result('STORAGE_FAILED', 'STORAGE_ERROR')
  const known = asConnectionErrorCode(upstream)
  if (known) return result(known)
  if (Object.hasOwn(brokerCodes, upstream)) return result(brokerCodes[upstream]!, upstream)
  if (timeoutCodes.has(upstream)) return result('BROKER_TIMEOUT', upstream)
  if (networkCodes.has(upstream)) return result('NETWORK_ERROR', upstream)

  const loginRejected = /^rithmic login (failed|rejected):/.test(message)
  const closed = message.includes('rithmic websocket closed')
  const brokerCode = loginRejected ? 'RITHMIC_LOGIN_REJECTED' : closed ? 'RITHMIC_WEBSOCKET_CLOSED' : undefined
  if (/permission denied|not (?:permissioned|entitled|authorized)|access denied/.test(message)) {
    return result('BROKER_PERMISSION_DENIED', brokerCode)
  }
  if (/invalid (?:login|credentials|username|password)|incorrect (?:username|password)|bad password|wrong password|invalid user(?:name)? or password/.test(message)) {
    return result('INVALID_CREDENTIALS', brokerCode)
  }
  if (/two.factor|multi.factor|\b2fa\b|\bmfa\b/.test(message)) return result('TWO_FACTOR_REQUIRED', brokerCode)
  if (/captcha/.test(message)) return result('CAPTCHA_REQUIRED', brokerCode)
  if (/rate limit|too many requests/.test(message)) return result('RATE_LIMITED', brokerCode)
  if (name === 'TimeoutError' || name === 'AbortError' || /timed out|timeout/.test(message)) {
    return result('BROKER_TIMEOUT', 'TIMEOUT')
  }
  if (/^(user )?not authenticated$|auth session missing/.test(message)) {
    return result('USER_NOT_AUTHENTICATED', 'SESSION_MISSING')
  }
  if (closed || /socket hang up|networkerror|network error|disconnected before secure tls|failed to fetch|fetch failed|load failed/.test(message)) {
    return result('NETWORK_ERROR', brokerCode)
  }
  if (loginRejected) return result('BROKER_REJECTED', brokerCode)
  if (name === 'SyntaxError' || /decode|protobuf|unexpected .*template/.test(message)) {
    return result('BROKER_RESPONSE_INVALID', 'DECODE_ERROR')
  }
  return result(step === 'token_exchange' ? 'TOKEN_EXCHANGE_FAILED' : 'UNKNOWN')
}
