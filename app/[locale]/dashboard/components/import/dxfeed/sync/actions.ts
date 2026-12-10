'use server'

import { classifyConnectionError, connectionHttpError, ConnectionError, type ConnectionStep } from '@/lib/connection-errors'
import { captureServerConnection } from '@/lib/connection-analytics-server'
import { hasConnectionTokenEncryptionKey } from '@/lib/connection-token-crypto'

import { createClient } from '@/server/auth'
import { saveTradesAction } from '@/server/database'
import { Trade } from '@/prisma/generated/prisma/client'
import { generateDeterministicTradeId } from '@/lib/trade-id-utils'
import { prisma } from '@/lib/prisma'
import { defaultDailySyncTime } from '@/lib/daily-sync-schedule'
import { formatTimestamp } from '@/lib/date-utils'
import { createTradeWithDefaults } from '@/lib/trade-factory'
import { getUserId } from '@/server/auth'
import { upsertAccountsForNumbers } from '@/server/connections'
import { normalizeDxFeedHistoricalHost } from '@/lib/dxfeed-historical-host'
import { DxFeedErrorCode } from '@/lib/dxfeed-errors'
import {
  getDxFeedTokenExpiryFromProvider,
  isDxFeedAccessTokenExpired,
} from '@/lib/dxfeed-token'
import { resolveDxFeedV2AuthUrl } from '@/lib/dxfeed-auth'
import { detectDxFeedPropFirmFromHost, normalizeDxFeedPropfirmKey } from '@/lib/dxfeed-propfirms'
import type {
  DxFeedLoginRequest,
  DxFeedLoginResponse,
  DxFeedStoredCredentials,
  DxFeedAccountListResponse,
  DxFeedTradesResponse,
  DxFeedReportTrade,
  DxFeedActionResult,
  DxFeedTradesResult,
  DxFeedTradingAccount,
} from './dxfeed-types'
import { capturePostHogEvent } from '@/lib/posthog-server'
import {
  decryptConnectionToken,
  encryptConnectionToken,
} from '@/lib/connection-token-crypto'
import { serverActor, trustedUserId, type TrustedActor } from "@/lib/api/server-actor"

const DXFEED_AUTH_URL = resolveDxFeedV2AuthUrl(process.env.DXFEED_AUTH_URL)
const DXFEED_PLATFORM_KEY = process.env.DXFEED_PLATFORM_KEY

const IS_DEV = process.env.NODE_ENV === 'development' || process.env.DXFEED_DEBUG === 'true'
const DXFEED_ENVIRONMENT = Number(
  process.env.DXFEED_ENVIRONMENT ?? (process.env.NODE_ENV === 'production' ? '0' : '1'),
)
const DXFEED_HISTORY_LOOKBACK_DAYS = Math.max(
  1,
  Number(process.env.DXFEED_HISTORY_LOOKBACK_DAYS ?? '364'),
)

// Retry configuration for the historical report API, which rate limits
// requests with HTTP 429 ("Too many requests").
const DXFEED_MAX_RETRIES = Math.max(0, Number(process.env.DXFEED_MAX_RETRIES ?? '3'))
const DXFEED_RETRY_DELAY_MS = Math.max(
  0,
  Number(process.env.DXFEED_RETRY_DELAY_MS ?? '2000'),
)

const logger = {
  debug: (message: string, data?: unknown) => {
    if (IS_DEV) console.log(`[DXFEED-DEBUG] ${message}`, data ?? '')
  },
  info: (message: string) => {
    console.log(`[DXFEED] ${message}`)
  },
  warn: (message: string) => {
    console.warn(`[DXFEED] ${message}`)
  },
  error: (message: string, error?: unknown) => {
    console.error(`[DXFEED] ${message}`, error instanceof Error ? error.message : '')
  },
}

/**
 * Parse the JSON stored in the Synchronization.token field
 * back into { accessToken, historicalHost }.
 */
function parseStoredCredentials(tokenField: string): DxFeedStoredCredentials | null {
  try {
    const parsed = JSON.parse(tokenField)
    if (parsed.accessToken && parsed.historicalHost) {
      return parsed as DxFeedStoredCredentials
    }
    return null
  } catch {
    return null
  }
}

function buildHistoricalAuthHeaders(accessToken: string): HeadersInit {
  return {
    // The report API expects the raw tradingRestReportToken, not a Bearer token.
    'Authorization': accessToken,
    'Accept': 'application/json',
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * `fetch` wrapper that retries on rate limiting (429). When the server sends a
 * numeric `Retry-After` header we wait exactly that long; otherwise we fall
 * back to a simple exponential backoff. Any other
 * response is returned as-is.
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: { label?: string } = {},
): Promise<Response> {
  const label = options.label ? ` for ${options.label}` : ''

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init)

    if (response.status !== 429 || attempt >= DXFEED_MAX_RETRIES) {
      return response
    }

    const retryAfter = response.headers.get('Retry-After')
    logger.warn(
      `Rate limited (429)${label} [attempt ${attempt + 1}/${DXFEED_MAX_RETRIES}]. ` +
        `Retry-After seconds=${Number(retryAfter) || 0}`,
    )

    const retryAfterSeconds = Number(retryAfter)
    const delayMs =
      retryAfter && Number.isFinite(retryAfterSeconds)
        ? retryAfterSeconds * 1000
        : DXFEED_RETRY_DELAY_MS * 2 ** attempt

    await sleep(delayMs)
  }
}

function extractArrayPayload<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) {
    return payload as T[]
  }

  if (payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)) {
    return (payload as { data: T[] }).data
  }

  return []
}

function extractApiErrorMessage(payload: unknown): string | null {
  if (!payload) return null

  if (Array.isArray(payload)) {
    const firstError = payload.find(
      (item): item is { message?: string } => !!item && typeof item === 'object' && 'message' in item,
    )
    return firstError?.message ?? null
  }

  if (typeof payload === 'object' && 'message' in payload) {
    const message = (payload as { message?: unknown }).message
    return typeof message === 'string' ? message : null
  }

  return null
}

/**
 * Authenticate with DxFeed using username/password.
 * The documented v2 auth response returns a reusable report token, its exact
 * expiration, and the Historical API host.
 */
export async function authenticateDxFeed(
  login: string,
  password: string,
  _requestedPropFirmId?: string,
  options?: TrustedActor & { sourceUi?: 'connect_view' | 'credentials_manager' },
): Promise<DxFeedActionResult> {
  let userId = trustedUserId(options) ?? undefined
  let step: ConnectionStep = 'credentials_submit'
  const environment = DXFEED_ENVIRONMENT === 0 ? 'production' : 'demo'
  const analytics = {
    environment,
    source_ui: options?.sourceUi === 'connect_view' || options?.sourceUi === 'credentials_manager'
      ? options.sourceUi : undefined,
    prop_firm_id: undefined as string | undefined,
  }

  try {
    if (!userId) {
      const supabase = await createClient()
      const { data: { user } } = await supabase.auth.getUser()
      userId = user?.id
    }
    if (!userId) throw new ConnectionError('USER_NOT_AUTHENTICATED', 'SESSION_MISSING')
    const resolvedUserId = userId

    if (!DXFEED_AUTH_URL || !DXFEED_PLATFORM_KEY || ![0, 1].includes(DXFEED_ENVIRONMENT) || !hasConnectionTokenEncryptionKey()) {
      throw new ConnectionError('MISSING_APP_CONFIG', 'DXFEED_CONFIG_NOT_SET')
    }
    if (!login.trim() || !password) {
      throw new ConnectionError('INVALID_CREDENTIALS', 'CREDENTIALS_REQUIRED')
    }

    const body: DxFeedLoginRequest = {
      login: login.trim(),
      password,
      environment: DXFEED_ENVIRONMENT, // 0=Production, 1=Staging (demo)
      version: 3,
      withDetails: true,
      connectOnlyTrading: true,
    }

    const response = await fetch(DXFEED_AUTH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PltfKey': DXFEED_PLATFORM_KEY,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      throw new ConnectionError(connectionHttpError(response.status) ?? 'BROKER_REJECTED', `DXFEED_HTTP_${response.status}`)
    }

    const authResponse: DxFeedLoginResponse = await response.json()
    const data = authResponse.data

    if (!authResponse.success) {
      const failure = classifyConnectionError(authResponse.message)
      throw new ConnectionError(failure.code === 'UNKNOWN' ? 'BROKER_REJECTED' : failure.code, 'DXFEED_AUTH_REJECTED')
    }
    if (!data?.tradingRestReportToken) {
      throw new ConnectionError('BROKER_RESPONSE_INVALID', 'DXFEED_REPORT_TOKEN_MISSING')
    }

    const tokenExpiresAt = getDxFeedTokenExpiryFromProvider(
      data.tradingRestTokenExpiration,
    )
    if (!tokenExpiresAt) {
      throw new ConnectionError('BROKER_RESPONSE_INVALID', 'DXFEED_TOKEN_EXPIRY_INVALID')
    }

    const historicalHost = normalizeDxFeedHistoricalHost(data.tradingRestReportHost)
    if (!historicalHost) {
      throw new ConnectionError('BROKER_RESPONSE_INVALID', 'DXFEED_HISTORICAL_HOST_UNRESOLVED')
    }

    const detectedFirm = detectDxFeedPropFirmFromHost(historicalHost)
    const authName = data.propfirmName?.trim()
    const propfirmName = authName || detectedFirm?.name || 'DxFeed'
    const propFirmId = detectedFirm?.id || normalizeDxFeedPropfirmKey(authName) || 'dxfeed'
    analytics.prop_firm_id = detectedFirm?.id

    step = 'account_fetch'
    const reportAccessToken = data.tradingRestReportToken
    const accountsResult = await getDxFeedAccounts(reportAccessToken, historicalHost)
    if (!accountsResult.ok) {
      throw new ConnectionError(
        accountsResult.failureCode ?? connectionHttpError(accountsResult.status) ?? 'BROKER_REJECTED',
        accountsResult.upstreamCode ?? `DXFEED_ACCOUNTS_HTTP_${accountsResult.status}`,
      )
    }

    const accounts = accountsResult.accounts
    if (!accounts.length) throw new ConnectionError('NO_ACCOUNTS', 'DXFEED_EMPTY_ACCOUNTS')
    const accountNumbers = accounts.map(
      (a) => a.accountHeader || a.accountReference || a.accountId.toString(),
    )

    const credentials: DxFeedStoredCredentials = {
      accessToken: reportAccessToken,
      historicalHost,
      accountNumbers,
      propFirmId,
      propfirmName,
      tokenExpirationSource: 'provider',
    }

    step = 'storage'
    await persistDxFeedCredentials(resolvedUserId, JSON.stringify(credentials), login, {
      tokenExpiresAt,
      propFirmId: detectedFirm?.id,
      accountNumbers,
      propfirmName,
    })
    await captureServerConnection(resolvedUserId, 'dxfeed', step, analytics)
    return { success: true, propFirmId, propfirmName }
  } catch (error) {
    const failure = classifyConnectionError(error, step)
    logger.warn(`Authentication failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode} environment=${environment}`)
    if (userId) await captureServerConnection(userId, 'dxfeed', failure.step ?? step, analytics, failure.code)
    return { error: failure.code }
  }
}

export type DxFeedAccountsFetchResult =
  | { ok: true; accounts: DxFeedTradingAccount[] }
  | { ok: false; status: number; unauthorized: boolean; failureCode?: ConnectionError['code']; upstreamCode?: string }

export async function getDxFeedAccounts(
  accessToken: string,
  historicalHost: string,
): Promise<DxFeedAccountsFetchResult> {
  try {
    if (!historicalHost) {
      logger.error('No historical host provided')
      return { ok: false, status: 0, unauthorized: false }
    }

    const baseUrl = historicalHost.endsWith('/') ? historicalHost.slice(0, -1) : historicalHost
    const url = `${baseUrl}/api/historical/TradingAccount/List`

    logger.debug('Fetching accounts from:', url)

    const response = await fetchWithRetry(
      url,
      { headers: buildHistoricalAuthHeaders(accessToken), signal: AbortSignal.timeout(15_000) },
      { label: 'account list' },
    )

    if (!response.ok) {
      logger.warn(`Failed to fetch accounts (status ${response.status})`)
      return {
        ok: false,
        status: response.status,
        unauthorized: response.status === 401 || response.status === 403,
      }
    }

    const data: DxFeedAccountListResponse | DxFeedTradingAccount[] = await response.json()
    return { ok: true, accounts: extractArrayPayload<DxFeedTradingAccount>(data) }
  } catch (error) {
    const failure = classifyConnectionError(error, 'account_fetch')
    logger.warn(`Error fetching accounts errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    return { ok: false, status: 0, unauthorized: false, failureCode: failure.code, upstreamCode: failure.upstreamCode }
  }
}

export async function markDxFeedConnectionExpired(accountId: string): Promise<void> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return

  await prisma.connection.updateMany({
    where: { userId: user.id, service: 'dxfeed', externalId: accountId },
    data: { tokenExpiresAt: new Date(0) },
  })
}

async function markDxFeedTokenExpired(userId: string, accountId: string): Promise<void> {
  await prisma.connection.updateMany({
    where: { userId, service: 'dxfeed', externalId: accountId },
    data: { tokenExpiresAt: new Date(0) },
  })
}

/** DxFeed may send epoch seconds or milliseconds depending on endpoint/version. */
function normalizeDxFeedEpochMs(value: number | null | undefined): number {
  if (value == null || value <= 0) return 0
  if (value < 1e12) return Math.round(value * 1000)
  return Math.round(value)
}

function isClosedDxFeedReportTrade(rt: DxFeedReportTrade): boolean {
  const exitMs = normalizeDxFeedEpochMs(rt.exitDate)
  if (exitMs > 0) return true
  if (rt.isCloseTrade === true) return true
  return false
}

function extractInstrumentSymbol(contract: DxFeedReportTrade['contract']): string {
  if (!contract) return 'Unknown'

  const raw = (contract.symbol || contract.contractName || '').toUpperCase()
  const withoutExchange = raw.split(':')[0]
  const clean = withoutExchange.startsWith('/') ? withoutExchange.slice(1) : withoutExchange

  // Match futures: letters followed by month code and digits (e.g. ESZ25 -> ES)
  const monthCodeMatch = clean.match(/^([A-Z]+?)[FGHJKMNQUVXZ]\d+$/i)
  if (monthCodeMatch) {
    return monthCodeMatch[1].toUpperCase()
  }

  const lettersOnly = clean.replace(/[^A-Z]/g, '')
  return lettersOnly || 'Unknown'
}

function buildTradesFromDxFeedReport(
  reportTrades: DxFeedReportTrade[],
  accountLabel: string,
  userId: string,
): { trades: Trade[]; openSkipped: number } {
  const trades: Trade[] = []
  let openSkipped = 0

  for (const rt of reportTrades) {
    try {
      if (!isClosedDxFeedReportTrade(rt)) {
        openSkipped += 1
        logger.debug(`Skipping open position tradeId=${rt.tradeId}`)
        continue
      }

      const instrument = extractInstrumentSymbol(rt.contract)
      const side = rt.quantity > 0 ? 'Long' : 'Short'
      const quantity = Math.abs(rt.quantity)

      const entryMs = normalizeDxFeedEpochMs(rt.entryDate)
      const exitMs = normalizeDxFeedEpochMs(rt.exitDate)
      const entryDate = new Date(entryMs)
      const exitDate = new Date(exitMs)
      const durationSeconds = Math.max(0, Math.round((exitDate.getTime() - entryDate.getTime()) / 1000))

      // App stores gross PnL in `pnl`; net = pnl - commission. DxFeed netPl is already after fees.
      const pnl = rt.grossPl
      const commission = Math.abs(rt.grossPl - rt.netPl)

      const tradeData = {
        accountNumber: accountLabel,
        entryId: `dxfeed_${rt.tradeId}_entry`,
        closeId: `dxfeed_${rt.tradeId}_exit`,
        instrument,
        entryPrice: rt.entryPrice.toString(),
        closePrice: rt.exitPrice.toString(),
        entryDate: formatTimestamp(entryDate.toISOString()),
        closeDate: formatTimestamp(exitDate.toISOString()),
        quantity,
        side,
        userId,
      }

      const trade = createTradeWithDefaults({
        id: generateDeterministicTradeId(tradeData),
        accountNumber: accountLabel,
        quantity,
        entryId: `dxfeed_${rt.tradeId}_entry`,
        closeId: `dxfeed_${rt.tradeId}_exit`,
        instrument,
        entryPrice: rt.entryPrice.toString(),
        closePrice: rt.exitPrice.toString(),
        entryDate: formatTimestamp(entryDate.toISOString()),
        closeDate: formatTimestamp(exitDate.toISOString()),
        pnl,
        timeInPosition: durationSeconds,
        userId,
        side,
        commission: Math.abs(commission),
        tags: ['dxfeed'],
      })

      trades.push(trade)

      logger.debug(`Created trade: ${instrument} ${side} ${quantity} @ ${rt.entryPrice} -> ${rt.exitPrice} = $${pnl.toFixed(2)}`)
    } catch (error) {
      logger.error(`Error processing DxFeed trade ${rt.tradeId}:`, error)
    }
  }

  return { trades, openSkipped }
}

export async function getDxFeedTrades(
  initialTokenJson: string,
  options?: TrustedActor & { accountId?: string },
): Promise<DxFeedTradesResult> {
  try {
    const credentials = parseStoredCredentials(initialTokenJson)
    if (!credentials?.accessToken || !credentials.historicalHost) {
      return { error: DxFeedErrorCode.INVALID_STORED_CREDENTIALS }
    }

    const { accessToken, historicalHost } = credentials

    let userId = trustedUserId(options)
    let syncAccountId: string | null = options?.accountId ?? null
    if (!userId) {
      const supabase = await createClient()
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError || !user) {
        return { error: DxFeedErrorCode.USER_NOT_AUTHENTICATED }
      }
      userId = user.id
    }
    if (!userId) {
      return { error: DxFeedErrorCode.USER_NOT_AUTHENTICATED }
    }
    const resolvedUserId = userId

    const baseUrl = historicalHost.endsWith('/') ? historicalHost.slice(0, -1) : historicalHost

    const syncRow = syncAccountId
      ? await prisma.connection.findUnique({
          where: {
            userId_service_externalId: {
              userId: resolvedUserId,
              service: 'dxfeed',
              externalId: syncAccountId,
            },
          },
          select: { externalId: true, tokenExpiresAt: true },
        })
      : await prisma.connection.findFirst({
          where: { userId: resolvedUserId, service: 'dxfeed' },
          select: { externalId: true, tokenExpiresAt: true },
          orderBy: { updatedAt: 'desc' },
        })
    syncAccountId = syncRow?.externalId ?? syncAccountId

    if (
      isDxFeedAccessTokenExpired(accessToken, syncRow?.tokenExpiresAt, {
        expirationIsAuthoritative: credentials.tokenExpirationSource === 'provider',
      })
    ) {
      if (syncAccountId) {
        await markDxFeedTokenExpired(resolvedUserId, syncAccountId)
      }
      return { error: DxFeedErrorCode.TOKEN_EXPIRED }
    }

    logger.info('Fetching DxFeed accounts...')
    const accountsResult = await getDxFeedAccounts(accessToken, historicalHost)

    if (!accountsResult.ok && accountsResult.unauthorized) {
      if (syncAccountId) {
        await markDxFeedTokenExpired(resolvedUserId, syncAccountId)
      }
      return { error: DxFeedErrorCode.TOKEN_EXPIRED }
    }

    const accounts = accountsResult.ok ? accountsResult.accounts : []

    const accountNumbers = accounts.map(
      (a) => a.accountHeader || a.accountReference || a.accountId.toString(),
    )
    if (accountNumbers.length > 0) {
      const updatedCreds: DxFeedStoredCredentials = {
        ...credentials,
        historicalHost,
        accountNumbers,
      }
      const updatedJson = JSON.stringify(updatedCreds)
      if (syncAccountId) {
        await updateStoredCredentials(resolvedUserId, syncAccountId, updatedJson)
      }
    }

    const syncStats = {
      tradingAccounts: accounts.length,
      rawTrades: 0,
      closedTrades: 0,
      openTradesSkipped: 0,
      fetchFailures: 0,
    }

    if (accounts.length === 0) {
      const cachedAccounts = credentials.accountNumbers?.length ?? 0
      if (cachedAccounts > 0) {
        return {
          error: DxFeedErrorCode.SYNC_ACCOUNTS_UNAVAILABLE,
          errorParams: { count: cachedAccounts },
          syncStats,
        }
      }
      if (syncAccountId) {
        await updateLastSyncedAt(resolvedUserId, syncAccountId)
      }
      return { processedTrades: [], savedCount: 0, tradesCount: 0, syncStats }
    }

    logger.info(`Found ${accounts.length} accounts, fetching trades...`)

    const allTrades: Trade[] = []

    for (const account of accounts) {
      const accountLabel = account.accountHeader || account.accountReference || account.accountId.toString()
      const historicalAccountId = account.accountReference || account.accountId.toString()

      const endDt = new Date()
      const startDt = new Date(endDt.getTime() - DXFEED_HISTORY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000)

      const tradesUrl = new URL(
        `${baseUrl}/api/historical/TradingAccount/Trades/${historicalAccountId}`,
      )
      tradesUrl.searchParams.set('startDt', startDt.toISOString())
      tradesUrl.searchParams.set('endDt', endDt.toISOString())

      const response = await fetchWithRetry(
        tradesUrl.toString(),
        { headers: buildHistoricalAuthHeaders(accessToken) },
        { label: `account ${accountLabel}` },
      )

      if (!response.ok) {
        const text = await response.text()
        if (response.status === 401 || response.status === 403) {
          if (syncAccountId) {
            await markDxFeedTokenExpired(resolvedUserId, syncAccountId)
          }
          return { error: DxFeedErrorCode.TOKEN_EXPIRED, syncStats }
        }
        syncStats.fetchFailures += 1
        logger.warn(
          `Failed to fetch trades for account ${accountLabel} (status ${response.status}): ${text}`,
        )
        continue
      }

      const data: DxFeedTradesResponse | DxFeedReportTrade[] | Array<{ message?: string }> =
        await response.json()
      const apiError = extractApiErrorMessage(data)
      if (apiError) {
        syncStats.fetchFailures += 1
        logger.warn(`DxFeed returned an error for account ${accountLabel}: ${apiError}`)
        continue
      }

      const reportTrades = extractArrayPayload<DxFeedReportTrade>(data)
      syncStats.rawTrades += reportTrades.length

      logger.info(`Received ${reportTrades.length} trades for account ${accountLabel}`)

      const { trades, openSkipped } = buildTradesFromDxFeedReport(
        reportTrades,
        accountLabel,
        resolvedUserId,
      )
      syncStats.openTradesSkipped += openSkipped
      allTrades.push(...trades)
    }

    syncStats.closedTrades = allTrades.length

    if (syncAccountId) {
      await updateLastSyncedAt(resolvedUserId, syncAccountId)
    }

    if (syncStats.fetchFailures > 0 && syncStats.fetchFailures >= accounts.length) {
      return {
        error: DxFeedErrorCode.SYNC_FETCH_FAILED,
        errorParams: { failures: syncStats.fetchFailures, total: accounts.length },
        syncStats,
      }
    }

    if (allTrades.length === 0) {
      logger.info(`No closed trades to save: ${JSON.stringify(syncStats)}`)
      if (accountNumbers.length > 0 && syncAccountId) {
        const connectionForAccounts = await prisma.connection.findUnique({
          where: {
            userId_service_externalId: {
              userId: resolvedUserId,
              service: 'dxfeed',
              externalId: syncAccountId,
            },
          },
          select: { id: true },
        })
        if (connectionForAccounts) {
          await upsertAccountsForNumbers(
            resolvedUserId,
            accountNumbers,
            connectionForAccounts.id,
          )
        }
      }
      return { processedTrades: [], savedCount: 0, tradesCount: 0, syncStats }
    }

    logger.info(`Saving ${allTrades.length} trades...`)
    const connection = syncAccountId
      ? await prisma.connection.findUnique({
          where: {
            userId_service_externalId: {
              userId: resolvedUserId,
              service: 'dxfeed',
              externalId: syncAccountId,
            },
          },
          select: { id: true },
        })
      : null

    const saveResult = await saveTradesAction(allTrades, {
      ...serverActor(resolvedUserId),
      connectionId: connection?.id,
    })

    if (saveResult.error) {
      if (saveResult.error === 'DUPLICATE_TRADES') {
        return {
          error: DxFeedErrorCode.DUPLICATE_TRADES,
          processedTrades: allTrades,
          tradesCount: allTrades.length,
          syncStats,
        }
      }
      logger.error(`Failed to save trades: ${saveResult.error}`)
      return {
        error: DxFeedErrorCode.SAVE_TRADES_FAILED,
        errorParams: { detail: saveResult.error },
        processedTrades: allTrades,
        tradesCount: allTrades.length,
        syncStats,
      }
    }

    logger.info(`Saved ${saveResult.numberOfTradesAdded} trades`)

    return {
      processedTrades: allTrades,
      savedCount: saveResult.numberOfTradesAdded,
      tradesCount: allTrades.length,
      syncStats,
    }
  } catch (error) {
    logger.error('Failed to get DxFeed trades:', error)
    return { error: DxFeedErrorCode.SYNC_FAILED }
  }
}

async function updateLastSyncedAt(userId: string, accountId: string) {
  await prisma.connection.updateMany({
    where: {
      userId,
      service: 'dxfeed',
      externalId: accountId,
    },
    data: {
      lastSyncedAt: new Date(),
    },
  })
}

async function updateStoredCredentials(
  userId: string,
  accountId: string,
  newTokenJson: string,
) {
  await prisma.connection.updateMany({
    where: {
      userId,
      service: 'dxfeed',
      externalId: accountId,
    },
    data: {
      token: encryptConnectionToken(newTokenJson),
    },
  })
}

export async function storeDxFeedToken(
  tokenJson: string,
  accountId: string = 'default',
  options?: TrustedActor & {
    tokenExpiresAt?: Date | null
    propFirmId?: string
    propFirmName?: string
  },
) {
  try {
    let userId = trustedUserId(options)
    if (!userId) {
      const supabase = await createClient()
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError || !user) {
        return { error: 'User not authenticated' }
      }
      userId = user.id
    }
    if (!userId) {
      return { error: 'User not authenticated' }
    }
    const connection = await persistDxFeedCredentials(userId, tokenJson, accountId, {
      tokenExpiresAt: options?.tokenExpiresAt,
      propFirmId: trustedUserId(options) ? options?.propFirmId : undefined,
    })
    return { success: true, connectionId: connection.id }
  } catch (error) {
    const failure = classifyConnectionError(error, 'storage')
    logger.warn(`Failed to store DxFeed token errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    return { error: 'Failed to store token' }
  }
}

async function persistDxFeedCredentials(
  userId: string,
  tokenJson: string,
  accountId: string,
  options: {
    tokenExpiresAt?: Date | null
    propFirmId?: string
    accountNumbers?: string[]
    propfirmName?: string
  },
) {
  const { connection, isNew } = await prisma.$transaction(async (tx) => {
    const existingConnection = await tx.connection.findUnique({
      where: {
        userId_service_externalId: {
          userId: userId,
          service: 'dxfeed',
          externalId: accountId,
        },
      },
      select: { id: true },
    })

    const connection = await tx.connection.upsert({
      where: {
        userId_service_externalId: {
          userId: userId,
          service: 'dxfeed',
          externalId: accountId,
        },
      },
      update: {
        token: encryptConnectionToken(tokenJson),
        tokenExpiresAt: options?.tokenExpiresAt ?? null,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
        includedFeeTypes: undefined, // DxFeed has no fee differentiator
      },
      create: {
        userId: userId,
        service: 'dxfeed',
        externalId: accountId,
        token: encryptConnectionToken(tokenJson),
        tokenExpiresAt: options?.tokenExpiresAt ?? null,
        lastSyncedAt: new Date(),
        dailySyncTime: defaultDailySyncTime(),
        includedFeeTypes: undefined, // DxFeed has no fee differentiator
      },
    })

    if (options.accountNumbers?.length) {
      await upsertAccountsForNumbers(userId, options.accountNumbers, connection.id, tx)
      await tx.account.updateMany({
        where: { userId, number: { in: options.accountNumbers }, connectionId: connection.id },
        data: { propfirm: options.propfirmName },
      })
    }
    return { connection, isNew: !existingConnection }
  })

  if (isNew) {
    await capturePostHogEvent({
      distinctId: userId,
      event: 'integration_connected',
      properties: {
        integration: 'dxfeed',
        environment: DXFEED_ENVIRONMENT === 0 ? 'production' : 'demo',
        is_first_connection: true,
        prop_firm_id: options.propFirmId,
      },
    })
  }

  return connection
}

export async function getDxFeedToken(accountId: string = 'default') {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const syncData = await prisma.connection.findUnique({
      where: {
        userId_service_externalId: {
          userId: user.id,
          service: 'dxfeed',
          externalId: accountId,
        },
      },
    })

    if (!syncData?.token) {
      return { error: DxFeedErrorCode.NO_TOKEN_RECONNECT }
    }

    const plaintextToken = decryptConnectionToken(syncData.token)
    if (!plaintextToken) {
      return { error: DxFeedErrorCode.NO_TOKEN_RECONNECT }
    }

    const credentials = parseStoredCredentials(plaintextToken)
    if (
      credentials &&
      isDxFeedAccessTokenExpired(credentials.accessToken, syncData.tokenExpiresAt, {
        expirationIsAuthoritative: credentials.tokenExpirationSource === 'provider',
      })
    ) {
      return { error: DxFeedErrorCode.TOKEN_EXPIRED }
    }

    return {
      storedTokenJson: plaintextToken,
      accountId: syncData.externalId,
    }
  } catch (error) {
    logger.error('Failed to get DxFeed token:', error)
    return { error: 'Failed to get token' }
  }
}

export async function removeDxFeedToken(accountId?: string) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const whereClause: {
      userId: string
      service: string
      externalId?: string
    } = {
      userId: user.id,
      service: 'dxfeed',
    }

    if (accountId) {
      whereClause.externalId = accountId
    }

    await prisma.connection.deleteMany({
      where: whereClause,
    })

    return { success: true }
  } catch (error) {
    logger.error('Failed to remove DxFeed token:', error)
    return { error: 'Failed to remove token' }
  }
}

export async function getDxFeedSynchronizations() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const synchronizations = await prisma.connection.findMany({
      where: {
        userId: user.id,
        service: 'dxfeed',
      },
      orderBy: {
        lastSyncedAt: 'desc',
      },
    })

    const { toDecryptedConnectionViews } = await import('@/lib/connection-view')
    return { synchronizations: toDecryptedConnectionViews(synchronizations) }
  } catch (error) {
    logger.error('Failed to get DxFeed synchronizations:', error)
    return { error: 'Failed to get synchronizations' }
  }
}

export async function updateDxFeedDailySyncTimeAction(
  accountId: string,
  utcTimeString: string | null,
): Promise<{ success: boolean; error?: string }> {
  try {
    const userId = await getUserId()

    let syncDateTime: Date | null = null
    if (utcTimeString) {
      syncDateTime = new Date(utcTimeString)
    }

    await prisma.connection.updateMany({
      where: {
        userId,
        service: 'dxfeed',
        externalId: accountId,
      },
      data: {
        // Clearing the interval keeps a single active schedule per connection.
        syncIntervalMinutes: null,
        dailySyncTime: syncDateTime,
      },
    })

    return { success: true }
  } catch (error) {
    logger.error('Error updating daily sync time:', error)
    return { success: false, error: DxFeedErrorCode.UPDATE_SYNC_TIME_FAILED }
  }
}
