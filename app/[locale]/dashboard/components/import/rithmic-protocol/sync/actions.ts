'use server'

import { classifyConnectionError, ConnectionError, type ConnectionStep } from '@/lib/connection-errors'
import { captureServerConnection } from '@/lib/connection-analytics-server'
import { createClient, getUserId } from '@/server/auth'
import { saveTradesAction } from '@/server/database'
import { prisma } from '@/lib/prisma'
import { defaultDailySyncTime } from '@/lib/daily-sync-schedule'
import {
  decryptConnectionToken,
  encryptConnectionToken,
  hasConnectionTokenEncryptionKey,
} from '@/lib/connection-token-crypto'
import { toDecryptedConnectionViews } from '@/lib/connection-view'
import { invalidateConnectionsPageCache } from '@/app/[locale]/dashboard/connections/data'
import { upsertAccountsForNumbers } from '@/server/connections'
import { getTickDetails } from '@/server/tick-details'
import {
  connectAndListAccounts,
  fetchAccountBalances,
  fetchAvailableSystems,
  fetchFillsForAccounts,
} from '@/lib/rithmic-protocol/client'
import type { RithmicProtocolAccountBalance } from '@/lib/rithmic-protocol/types'
import {
  invalidateThrottledFetch,
  withThrottledFetch,
} from '@/lib/rithmic-protocol/fetch-throttle'
import {
  buildLedgerSeenIndex,
  canonicalLedgerFillIds,
  confirmedDistinctMarkers,
  deriveTradesFromFillLedger,
  planManualFillSyncEffects,
  retiredManualFillIds,
} from '@/lib/rithmic-protocol/fill-ledger'
import {
  deleteUnannotatedPhantomProtocolTrades,
  loadRithmicProtocolFills,
  upsertRithmicProtocolFills,
} from '@/lib/rithmic-protocol/fill-ledger-store'
import { buildTradesFromRithmicFills } from '@/lib/rithmic-protocol/fills-to-trades'
import { sessionCarryOvers } from '@/lib/rithmic-protocol/dedupe-fills'
import {
  gatewayUri as gatewayUriFor,
  getDefaultRithmicProtocolGateway,
  getFallbackSystems,
  listSelectableRithmicProtocolGateways,
  resolveGateway,
  type RithmicProtocolEnvironment,
} from '@/lib/rithmic-protocol/systems'
import type {
  RithmicProtocolActionResult,
  RithmicProtocolStoredCredentials,
  RithmicProtocolTradesResult,
} from './rithmic-protocol-types'
import { serverActor, trustedUserId, type TrustedActor } from "@/lib/api/server-actor"
import { scopeProtocolAccountIds } from '@/lib/rithmic-protocol/scope-accounts'
import {
  type ProtocolSyncLockGuard,
  protocolAccountLockKeys,
  withProtocolSyncLock,
} from '@/lib/rithmic-protocol/sync-lock'

export type RithmicProtocolSyncOptions = TrustedActor & {
  connectionId?: string
  /** When set, only these trading accounts are fetched and saved. */
  accountNumbers?: string[]
  /** Leave Connection.lastSyncedAt untouched (admin rebuilds). */
  skipConnectionStamp?: boolean
}

const SERVICE = 'rithmic-protocol'
/** Fallback lookback when a legacy connection has no `historyStartDate`. */
const DEFAULT_LOOKBACK_DAYS = Math.max(
  1,
  Number(process.env.RITHMIC_PROTOCOL_HISTORY_LOOKBACK_DAYS ?? '30'),
)

const HISTORY_START_MIN = '2013-01-01'

function parseHistoryStartDate(value: string): string | null {
  const trimmed = value.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  const today = new Date()
  const todayUtc = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  )
  if (date.getTime() > todayUtc.getTime()) return null
  const min = new Date(`${HISTORY_START_MIN}T00:00:00.000Z`)
  if (date.getTime() < min.getTime()) return null
  return trimmed
}

const logger = {
  info: (message: string) => console.log(`[RITHMIC-PROTOCOL] ${message}`),
  warn: (message: string) => console.warn(`[RITHMIC-PROTOCOL] ${message}`),
  error: (message: string, error?: unknown) =>
    console.error(
      `[RITHMIC-PROTOCOL] ${message}`,
      error instanceof Error ? error.message : error ?? '',
    ),
}

function parseStoredCredentials(
  tokenField: string,
): RithmicProtocolStoredCredentials | null {
  try {
    const parsed = JSON.parse(tokenField) as RithmicProtocolStoredCredentials
    if (!parsed.username || !parsed.password || !parsed.systemName) {
      return null
    }
    // Connect point comes from the stored id (legacy rows only stored the URI);
    // anything unknown falls back to the deployment default.
    const gateway = resolveGateway(parsed.gatewayId ?? parsed.gatewayUri)
    return {
      ...parsed,
      gatewayId: gateway.id,
      gatewayUri: gatewayUriFor(gateway),
    }
  } catch {
    return null
  }
}

/** Connect points a user may pick from (production regions + UAT on dev). */
export async function listRithmicProtocolGateways(): Promise<{
  gateways: Array<{
    id: string
    label: string
    environment: RithmicProtocolEnvironment
  }>
  defaultGatewayId: string
}> {
  return {
    gateways: listSelectableRithmicProtocolGateways().map(
      ({ id, label, environment }) => ({ id, label, environment }),
    ),
    defaultGatewayId: getDefaultRithmicProtocolGateway().id,
  }
}

/**
 * Pre-login: ask the chosen connect point for its system names
 * (Rithmic 01, Rithmic Paper Trading, Rithmic Test, …).
 * Falls back to a static list if the probe fails.
 */
export async function listRithmicProtocolSystems(gatewayId?: string): Promise<{
  systems: string[]
  gatewayId: string
  gatewayUri: string
}> {
  const gateway = resolveGateway(gatewayId)
  const gatewayUri = gatewayUriFor(gateway)
  try {
    const systems = await fetchAvailableSystems(gatewayUri, Date.now() + 5_000)
    if (systems.systems.length > 0) {
      return { systems: systems.systems, gatewayId: gateway.id, gatewayUri }
    }
  } catch (error) {
    const failure = classifyConnectionError(error)
    logger.warn(`System list failed gateway=${gateway.id} errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
  }
  return {
    systems: getFallbackSystems(gateway.id),
    gatewayId: gateway.id,
    gatewayUri,
  }
}

export async function authenticateRithmicProtocol(
  username: string,
  password: string,
  systemName: string,
  historyStartDate: string,
  gatewayId?: string,
  options?: TrustedActor & { sourceUi?: 'connect_view' | 'credentials_manager' },
): Promise<RithmicProtocolActionResult> {
  let userId: string | undefined
  let step: ConnectionStep = 'credentials_submit'
  const gateway = resolveGateway(typeof gatewayId === 'string' ? gatewayId : undefined)
  const resolvedUri = gatewayUriFor(gateway)
  const normalizedSystemName = typeof systemName === 'string' ? systemName.trim() : ''
  const analytics = {
    gateway_id: gateway.id,
    gateway_label: gateway.label,
    environment: gateway.environment,
    system_name: getFallbackSystems(gateway.id).find((name) => name === normalizedSystemName),
    source_ui: options?.sourceUi === 'connect_view' || options?.sourceUi === 'credentials_manager'
      ? options.sourceUi : undefined,
  }

  try {
    userId = trustedUserId(options) ?? (await getUserId())
    if (!userId) throw new ConnectionError('USER_NOT_AUTHENTICATED', 'SESSION_MISSING')

    const normalizedHistoryStart = typeof historyStartDate === 'string' && parseHistoryStartDate(historyStartDate)
    if (!normalizedHistoryStart) {
      throw new ConnectionError('HISTORY_START_REQUIRED', 'INVALID_HISTORY_START')
    }
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password.trim() || !normalizedSystemName) {
      throw new ConnectionError('INVALID_CREDENTIALS', 'CREDENTIALS_REQUIRED')
    }
    if (!hasConnectionTokenEncryptionKey()) {
      throw new ConnectionError('MISSING_APP_CONFIG', 'ENCRYPTION_KEY_MISSING', 'storage')
    }

    const probe = await fetchAvailableSystems(resolvedUri, Date.now() + 5_000).catch((error) => {
      const failure = classifyConnectionError(error)
      logger.warn(`System-info probe failed gateway=${gateway.id} errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
      return { systems: [] as string[], peerAddress: undefined }
    })
    analytics.system_name = probe.systems.find((name) => name === normalizedSystemName) ?? analytics.system_name

    const result = await connectAndListAccounts({
      gatewayUri: resolvedUri,
      systemName: normalizedSystemName,
      username,
      password,
      pinAddress: probe.peerAddress,
      deadlineMs: Date.now() + 25_000,
    })

    if (result.accounts.length === 0) {
      throw new ConnectionError('NO_ACCOUNTS', 'RITHMIC_EMPTY_ACCOUNTS', 'account_fetch')
    }

    const accountIds = result.accounts.map((a) => a.accountId)
    const stored: RithmicProtocolStoredCredentials = {
      username,
      password,
      systemName: normalizedSystemName,
      gatewayId: gateway.id,
      gatewayUri: resolvedUri,
      accountIds,
      accounts: result.accounts.map((a) => ({
        accountId: a.accountId,
        fcmId: a.fcmId,
        ibId: a.ibId,
      })),
      fcmId: result.fcmId,
      ibId: result.ibId,
      uniqueUserId: result.uniqueUserId,
      historyStartDate: normalizedHistoryStart,
    }

    step = 'storage'
    await persistRithmicProtocolCredentials(userId, JSON.stringify(stored), username, accountIds)
    await captureServerConnection(userId, SERVICE, step, analytics)

    return {
      success: true,
      accountCount: accountIds.length,
      message: 'Connected',
    }
  } catch (error) {
    const failure = classifyConnectionError(error, step)
    logger.warn(
      `authenticateRithmicProtocol failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode} gateway=${gateway.id}`,
    )
    if (userId) await captureServerConnection(userId, SERVICE, failure.step ?? step, analytics, failure.code)
    return { error: failure.code }
  }
}

/**
 * Writes credentials for an already-resolved user. Kept module-private so the
 * exported action can never be handed a caller-supplied userId.
 */
async function persistRithmicProtocolCredentials(
  userId: string,
  tokenJson: string,
  accountId: string,
  accountNumbers: string[] = [],
) {
  const encryptedToken = encryptConnectionToken(tokenJson)

  const connection = await prisma.$transaction(async (tx) => {
    const row = await tx.connection.upsert({
      where: {
        userId_service_externalId: {
          userId,
          service: SERVICE,
          externalId: accountId,
        },
      },
      update: {
        token: encryptedToken,
        lastSyncedAt: new Date(),
        includedFeeTypes: undefined,
      },
      create: {
        userId,
        service: SERVICE,
        externalId: accountId,
        token: encryptedToken,
        lastSyncedAt: new Date(),
        dailySyncTime: defaultDailySyncTime(),
      },
    })
    await upsertAccountsForNumbers(userId, accountNumbers, row.id, tx)
    return row
  })

  await invalidateConnectionsPageCache(userId)
  // Credentials or account lists just changed — the throttled balances must not
  // keep serving the pre-change snapshot for the rest of its TTL.
  invalidateThrottledFetch(userId)
  return connection
}

/**
 * Cache listed trading-account IDs on an existing Connection without treating
 * the write as a sync. Balance reads must not bump `lastSyncedAt` or invalidate
 * the connections page — that would report the connection as just-synced in
 * the Connections UI. Updates by `connection.id` so a username/externalId
 * mismatch cannot create a second row.
 */
async function persistListedProtocolAccountIds(
  userId: string,
  connectionId: string,
  tokenJson: string,
) {
  const encryptedToken = encryptConnectionToken(tokenJson)
  await prisma.connection.updateMany({
    where: {
      id: connectionId,
      userId,
      service: SERVICE,
    },
    data: {
      token: encryptedToken,
    },
  })
}

export async function storeRithmicProtocolToken(
  tokenJson: string,
  accountId: string,
  options?: TrustedActor,
) {
  const userId = trustedUserId(options) ?? (await getUserId())
  if (!userId) throw new Error('Not authenticated')

  return persistRithmicProtocolCredentials(userId, tokenJson, accountId)
}

export async function getRithmicProtocolToken(accountId: string) {
  const userId = await getUserId()
  if (!userId) {
    return { error: 'USER_NOT_AUTHENTICATED' as const }
  }

  const row = await prisma.connection.findUnique({
    where: {
      userId_service_externalId: {
        userId,
        service: SERVICE,
        externalId: accountId,
      },
    },
  })

  if (!row?.token) {
    return { error: 'NO_TOKEN_RECONNECT' as const }
  }

  const storedTokenJson = decryptConnectionToken(row.token)
  if (!storedTokenJson) {
    return { error: 'NO_TOKEN_RECONNECT' as const }
  }

  return { storedTokenJson, lastSyncedAt: row.lastSyncedAt, connectionId: row.id }
}

export async function removeRithmicProtocolToken(accountId: string) {
  const userId = await getUserId()
  if (!userId) {
    return { error: 'USER_NOT_AUTHENTICATED' as const }
  }

  await prisma.connection.deleteMany({
    where: {
      userId,
      service: SERVICE,
      externalId: accountId,
    },
  })

  await invalidateConnectionsPageCache(userId)
  // Drop cached Solde values so the next accounts-widget fetch cannot keep
  // serving balances for the connection that was just removed.
  invalidateThrottledFetch(userId)

  return { success: true as const }
}

export async function getRithmicProtocolSynchronizations() {
  try {
    const userId = await getUserId()
    if (!userId) {
      return { error: 'USER_NOT_AUTHENTICATED' as const }
    }

    const synchronizations = await prisma.connection.findMany({
      where: { userId, service: SERVICE },
      orderBy: { updatedAt: 'desc' },
    })

    return { synchronizations: toDecryptedConnectionViews(synchronizations) }
  } catch (error) {
    logger.error('getRithmicProtocolSynchronizations failed', error)
    return { error: 'LOAD_SYNCHRONIZATIONS_FAILED' as const }
  }
}

export type RithmicProtocolBalancesResult =
  | {
      success: true
      hasConnections: boolean
      balances: RithmicProtocolAccountBalance[]
      linkedAccountNumbers: string[]
      errors: string[]
      /** ISO timestamp of the gateway session these balances came from. */
      fetchedAt?: string
      /** True when served from the throttle cache instead of a new session. */
      fromCache?: boolean
    }
  | {
      success: false
      error: string
      hasConnections?: boolean
      balances?: RithmicProtocolAccountBalance[]
      linkedAccountNumbers?: string[]
    }

/** Automatic fetches (accounts widget mount) reuse a value younger than this. */
const BALANCES_CACHE_TTL_MS = 60_000
/** Floor between gateway sessions, including user-initiated refreshes. */
const BALANCES_MIN_REFRESH_MS = 15_000
/** Wall-clock budget across every connection, so N connections stay bounded. */
const BALANCES_TOTAL_BUDGET_MS = 45_000
/** Below this, a connection has no useful time left to log in and snapshot. */
const BALANCES_MIN_CONNECTION_BUDGET_MS = 5_000

async function fetchRithmicProtocolBalances(
  userId: string,
): Promise<RithmicProtocolBalancesResult> {
  try {
    const connections = await prisma.connection.findMany({
      where: { userId, service: SERVICE },
      select: {
        id: true,
        externalId: true,
        token: true,
        accounts: { select: { number: true } },
      },
      orderBy: { updatedAt: 'desc' },
    })

    if (connections.length === 0) {
      return {
        success: true,
        hasConnections: false,
        balances: [],
        linkedAccountNumbers: [],
        errors: [],
      }
    }

    const balancesByAccountId = new Map<string, RithmicProtocolAccountBalance>()
    const linkedAccountNumbers = new Set<string>()
    const errors: string[] = []
    const deadline = Date.now() + BALANCES_TOTAL_BUDGET_MS

    for (const connection of connections) {
      const remainingMs = deadline - Date.now()
      if (remainingMs < BALANCES_MIN_CONNECTION_BUDGET_MS) {
        errors.push(`${connection.externalId}: skipped (balance budget spent)`)
        continue
      }

      if (!connection.token) {
        errors.push(`${connection.externalId}: missing credentials`)
        continue
      }

      let tokenJson: string | null
      try {
        tokenJson = decryptConnectionToken(connection.token)
      } catch (error) {
        errors.push(
          `${connection.externalId}: decrypt failed (${
            error instanceof Error ? error.message : String(error)
          })`,
        )
        continue
      }

      if (!tokenJson) {
        errors.push(`${connection.externalId}: empty credentials`)
        continue
      }

      const credentials = parseStoredCredentials(tokenJson)
      if (!credentials) {
        errors.push(`${connection.externalId}: invalid stored credentials`)
        continue
      }

      let accountIds =
        credentials.accountIds && credentials.accountIds.length > 0
          ? [...credentials.accountIds]
          : connection.accounts.map((account) => account.number).filter(Boolean)

      try {
        if (accountIds.length === 0) {
          const listed = await connectAndListAccounts({
            gatewayUri: credentials.gatewayUri,
            systemName: credentials.systemName,
            username: credentials.username,
            password: credentials.password,
          })
          accountIds = listed.accounts.map((account) => account.accountId)
          credentials.accountIds = accountIds
          credentials.fcmId = listed.fcmId ?? credentials.fcmId
          credentials.ibId = listed.ibId ?? credentials.ibId
          await persistListedProtocolAccountIds(
            userId,
            connection.id,
            JSON.stringify(credentials),
          )
        }

        for (const accountId of accountIds) {
          linkedAccountNumbers.add(accountId)
        }

        if (accountIds.length === 0) {
          errors.push(`${connection.externalId}: no trading accounts`)
          continue
        }

        const { balances } = await fetchAccountBalances({
          gatewayUri: credentials.gatewayUri,
          systemName: credentials.systemName,
          username: credentials.username,
          password: credentials.password,
          fcmId: credentials.fcmId,
          ibId: credentials.ibId,
          accountIds,
          deadlineMs: Math.max(0, deadline - Date.now()),
        })

        for (const balance of balances) {
          balancesByAccountId.set(balance.account_id, balance)
          linkedAccountNumbers.add(balance.account_id)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(
          `getRithmicProtocolBalancesAction failed for ${connection.externalId}`,
          error,
        )
        errors.push(`${connection.externalId}: ${message}`)
      }
    }

    return {
      success: true,
      hasConnections: true,
      balances: [...balancesByAccountId.values()],
      linkedAccountNumbers: [...linkedAccountNumbers],
      errors,
    }
  } catch (error) {
    logger.error('getRithmicProtocolBalancesAction failed', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'BALANCES_FETCH_FAILED',
    }
  }
}

/**
 * Live Solde Rithmic via Protocol PnL plant, using stored connection credentials.
 *
 * Every real fetch opens a WebSocket and performs a PNL_PLANT login, so results
 * are throttled per user: the accounts widget can mount as often as it likes,
 * and `force` (the refresh button) still cannot reopen the socket faster than
 * BALANCES_MIN_REFRESH_MS.
 */
export async function getRithmicProtocolBalancesAction(
  options: { force?: boolean } = {},
): Promise<RithmicProtocolBalancesResult> {
  try {
    const userId = await getUserId()
    if (!userId) {
      return { success: false, error: 'USER_NOT_AUTHENTICATED' }
    }

    const { value, fromCache, fetchedAt } = await withThrottledFetch({
      key: userId,
      force: options.force === true,
      ttlMs: BALANCES_CACHE_TTL_MS,
      minRefreshMs: BALANCES_MIN_REFRESH_MS,
      // Hard failures (auth, unexpected throw) stay uncached so the next mount
      // can retry. A success carrying per-connection `errors` is still cached:
      // the TTL bounds the staleness, and retrying a down gateway on every
      // mount is the storm this throttle exists to prevent.
      shouldCache: (result) => result.success,
      fetch: () => fetchRithmicProtocolBalances(userId),
    })

    if (!value.success) return value

    return {
      ...value,
      fromCache,
      fetchedAt: new Date(fetchedAt).toISOString(),
    }
  } catch (error) {
    logger.error('getRithmicProtocolBalancesAction failed', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'BALANCES_FETCH_FAILED',
    }
  }
}

export async function updateRithmicProtocolDailySyncTimeAction(
  accountId: string,
  utcTimeString: string | null,
) {
  try {
    const userId = await getUserId()
    if (!userId) {
      return { success: false as const, error: 'USER_NOT_AUTHENTICATED' }
    }

    await prisma.connection.update({
      where: {
        userId_service_externalId: {
          userId,
          service: SERVICE,
          externalId: accountId,
        },
      },
      data: {
        // Clearing the interval keeps a single active schedule per connection.
        syncIntervalMinutes: null,
        dailySyncTime: utcTimeString ? new Date(utcTimeString) : null,
      },
    })

    return { success: true as const }
  } catch (error) {
    logger.error('updateRithmicProtocolDailySyncTimeAction failed', error)
    return { success: false as const, error: 'UPDATE_SYNC_TIME_FAILED' }
  }
}

export async function getRithmicProtocolTrades(
  initialTokenJson: string,
  options?: RithmicProtocolSyncOptions,
): Promise<RithmicProtocolTradesResult> {
  const syncStats = {
    tradingAccounts: 0,
    rawFills: 0,
    fillsAfterDedup: 0,
    closedTrades: 0,
    openTradesSkipped: 0,
    savedCount: 0,
    fetchFailures: 0,
    droppedByReason: {} as Record<string, number>,
  }

  try {
    const credentials = parseStoredCredentials(initialTokenJson)
    if (!credentials) {
      return { error: 'INVALID_STORED_CREDENTIALS', syncStats }
    }

    let userId = trustedUserId(options)
    if (!userId) {
      const supabase = await createClient()
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser()
      if (authError || !user) {
        return { error: 'USER_NOT_AUTHENTICATED', syncStats }
      }
      userId = user.id
    }
    if (!userId) {
      return { error: 'USER_NOT_AUTHENTICATED', syncStats }
    }

    const accountIds =
      credentials.accountIds && credentials.accountIds.length > 0
        ? credentials.accountIds
        : []

    // Re-list accounts when none cached
    let resolvedAccountIds = accountIds
    if (resolvedAccountIds.length === 0) {
      const listed = await connectAndListAccounts({
        gatewayUri: credentials.gatewayUri,
        systemName: credentials.systemName,
        username: credentials.username,
        password: credentials.password,
      })
      resolvedAccountIds = listed.accounts.map((a) => a.accountId)
      credentials.accountIds = resolvedAccountIds
      credentials.accounts = listed.accounts.map((a) => ({
        accountId: a.accountId,
        fcmId: a.fcmId,
        ibId: a.ibId,
      }))
      credentials.fcmId = listed.fcmId ?? credentials.fcmId
      credentials.ibId = listed.ibId ?? credentials.ibId
      await persistRithmicProtocolCredentials(
        userId,
        JSON.stringify(credentials),
        credentials.username,
      )
    }

    const scoped = scopeProtocolAccountIds(
      resolvedAccountIds,
      options?.accountNumbers,
    )
    if ('error' in scoped) {
      return { error: scoped.error, syncStats }
    }
    resolvedAccountIds = scoped.accountIds

    syncStats.tradingAccounts = resolvedAccountIds.length
    if (resolvedAccountIds.length === 0) {
      return { processedTrades: [], savedCount: 0, tradesCount: 0, syncStats }
    }

    // Attach trading accounts to the Connection on every sync so accounts that
    // only appear during fill processing (or that were created before linking)
    // leave the standalone bucket. Callers that already hold the row (the
    // daily-sync cron) pass its id so a username/externalId mismatch can't
    // silently skip the linking.
    let connectionId = options?.connectionId
    if (!connectionId) {
      const connection = await prisma.connection.findUnique({
        where: {
          userId_service_externalId: {
            userId,
            service: SERVICE,
            externalId: credentials.username,
          },
        },
        select: { id: true },
      })
      connectionId = connection?.id
    }
    if (connectionId) {
      await upsertAccountsForNumbers(userId, resolvedAccountIds, connectionId)
      // Invalidate now so the links show up even if the fill fetch below fails.
      await invalidateConnectionsPageCache(userId)
    } else {
      logger.warn(
        `No ${SERVICE} connection found for externalId=${credentials.username}; trading accounts will stay standalone`,
      )
    }

    const runLockedSync = async (
      guard: ProtocolSyncLockGuard,
    ): Promise<RithmicProtocolTradesResult> => {
    logger.info(
      `Fetching fills for ${resolvedAccountIds.length} accounts (from ${credentials.historyStartDate ?? `${DEFAULT_LOOKBACK_DAYS}d lookback`}, ≤30d windows)`,
    )

    const storedFills = await loadRithmicProtocolFills({
      userId,
      accountNumbers: resolvedAccountIds,
    })
    const seen = buildLedgerSeenIndex(storedFills)

    guard.throwIfLost()
    const { rawFills, uniqueUserId, commissionRates, fillStats } =
      await fetchFillsForAccounts({
        gatewayUri: credentials.gatewayUri,
        systemName: credentials.systemName,
        username: credentials.username,
        password: credentials.password,
        fcmId: credentials.fcmId,
        ibId: credentials.ibId,
        accountIds: resolvedAccountIds,
        accounts: credentials.accounts,
        historyStartDate: credentials.historyStartDate,
        lookbackDays: DEFAULT_LOOKBACK_DAYS,
        seenIdentityKeys: seen.identityKeys,
      })
    guard.throwIfLost()

    const accountRows = await prisma.account.findMany({
      where: { userId, number: { in: resolvedAccountIds } },
      select: { id: true, number: true },
    })
    const accountIdByNumber = new Map(
      accountRows.map((account) => [account.number, account.id]),
    )

    guard.throwIfLost()
    const ledgerWrite = await upsertRithmicProtocolFills({
      userId,
      fills: rawFills,
      stored: storedFills,
      accountIdByNumber,
      connectionId,
    })
    const prepared = deriveTradesFromFillLedger(storedFills, rawFills)
    const manualEffects = planManualFillSyncEffects(prepared)
    const fifoFills = manualEffects.fifoFills
    // Orders both sources reported, reconciled to one version per basket
    // (whether or not the versions differed), are routine and only counted. A
    // per-date disagreement means rows without a basketId where history did
    // not restate live — worth a warning.
    const ordersReconciled = prepared.historyDecisions.filter(
      (decision) => decision.basketId,
    ).length
    const historySuperseded = prepared.historyDecisions.filter(
      (decision) => !decision.basketId && decision.kept === 'live',
    )
    for (const decision of historySuperseded) {
      logger.warn(
        `history disagrees with live fills; kept live account=${decision.accountId} ` +
          `symbol=${decision.symbol} tradeDate=${decision.tradeDate} ` +
          `history=${decision.historyFills} live=${decision.liveFills} ` +
          `historyBackfilled=${decision.historyBackfilled}`,
      )
    }
    const sessionCarries = sessionCarryOvers(fifoFills)
    // The ledger spans months; log only the most recent carries so a long
    // swing history does not flood every sync.
    const recentCarries = [...sessionCarries]
      .sort((left, right) => right.tradeDate.localeCompare(left.tradeDate))
      .slice(0, 5)
    for (const carry of recentCarries) {
      logger.warn(
        `position carried past session account=${carry.accountId} symbol=${carry.symbol} ` +
          `tradeDate=${carry.tradeDate} net=${carry.net} — check for a missing or double-counted fill if this was not a swing hold`,
      )
    }

    syncStats.rawFills = fillStats.received
    syncStats.fillsAfterDedup = prepared.stats.afterDedup
    syncStats.droppedByReason = {
      ...prepared.stats.dropped,
      already_in_ledger: fillStats.skippedAlreadySeen + ledgerWrite.skipped,
      ledger_inserted: ledgerWrite.inserted,
      ledger_updated: ledgerWrite.updated,
      ...manualEffects.droppedByReason,
      ...(ordersReconciled > 0 ? { orders_reconciled: ordersReconciled } : {}),
      ...(historySuperseded.length > 0
        ? { history_superseded_by_live: historySuperseded.length }
        : {}),
      ...(sessionCarries.length > 0 ? { session_carry: sessionCarries.length } : {}),
    }

    const tickDetails = await getTickDetails()
    const tickBySymbol = new Map(
      tickDetails.map((t) => [
        t.ticker.toUpperCase(),
        { tickSize: t.tickSize, tickValue: t.tickValue },
      ]),
    )

    const { trades, openSkipped, skipped } = buildTradesFromRithmicFills(
      fifoFills,
      userId,
      tickBySymbol,
      commissionRates,
    )
    for (const [reason, count] of Object.entries(skipped)) {
      syncStats.droppedByReason[reason] =
        (syncStats.droppedByReason[reason] ?? 0) + count
    }
    syncStats.closedTrades = trades.length
    syncStats.openTradesSkipped = openSkipped
    const commissionZeroCount = trades.filter((trade) => !trade.commission).length

    const logSyncSummary = (saved: number) => {
      syncStats.savedCount = saved
      // First result line — keep this ahead of any extra per-sync chatter so
      // production log truncation still leaves the histogram.
      logger.info(
        `sync summary unique_user_id=${uniqueUserId ?? credentials.uniqueUserId ?? '(none)'} ` +
          `fillsReceived=${syncStats.rawFills} afterDedup=${syncStats.fillsAfterDedup} ` +
          `dropped=${JSON.stringify(syncStats.droppedByReason)} ` +
          `closed=${syncStats.closedTrades} openSkipped=${syncStats.openTradesSkipped} ` +
          `saved=${saved} commissionZero=${commissionZeroCount}`,
      )
    }

    // Stamped before saving: the fills were fetched, so the connection has synced
    // even when every trade turns out to be a duplicate. Leaving it unstamped made
    // the daily-sync cron re-run this connection on every tick. Admin rebuilds
    // leave the row alone.
    if (!options?.skipConnectionStamp) {
      await prisma.connection.updateMany({
        where: {
          userId,
          service: SERVICE,
          externalId: credentials.username,
        },
        data: { lastSyncedAt: new Date() },
      })
    }

    // saveTradesAction links every account number it sees on the trades to this
    // Connection, so accounts that only appear on fills are covered too.
    guard.throwIfLost()
    const saveResult =
      trades.length > 0
        ? await saveTradesAction(trades, { ...serverActor(userId), connectionId })
        : null

    // Invalidate after the save so the trade-derived account links are picked
    // up, including on the duplicate/error results that return early below.
    await invalidateConnectionsPageCache(userId)

    let savedCount = 0
    if (saveResult) {
      // Re-syncs overlap on purpose. DUPLICATE_TRADES and NO_TRADES_ADDED
      // (commission-only backfill) are successful no-ops, not failed imports.
      if (
        saveResult.error &&
        saveResult.error !== 'NO_TRADES_ADDED' &&
        saveResult.error !== 'DUPLICATE_TRADES'
      ) {
        logSyncSummary(0)
        return {
          error: 'SAVE_TRADES_FAILED',
          errorParams: { detail: String(saveResult.error) },
          syncStats,
        }
      }
      savedCount = saveResult.numberOfTradesAdded
    }

    guard.throwIfLost()
    const ledgerFills = [...storedFills, ...rawFills]
    const phantoms = await deleteUnannotatedPhantomProtocolTrades({
      userId,
      accountNumbers: resolvedAccountIds,
      derivedTrades: trades,
      ledgerFillIds: canonicalLedgerFillIds(ledgerFills),
      retiredFillIds: retiredManualFillIds(ledgerFills),
      distinctPlantIdByManualFillId: confirmedDistinctMarkers(ledgerFills),
      retainAccountNumbers: manualEffects.retainAccountNumbers,
    })
    if (phantoms.removed > 0) {
      syncStats.droppedByReason.phantoms_removed = phantoms.removed
      logger.info(
        `Removed ${phantoms.removed} unannotated ${SERVICE} overnight phantom trade(s)`,
      )
    }
    if (phantoms.retiredManualTradesKept > 0) {
      syncStats.droppedByReason.retired_manual_trade_kept =
        phantoms.retiredManualTradesKept
    }
    if (phantoms.distinctManualTradesKept > 0) {
      syncStats.droppedByReason.distinct_manual_trade_kept =
        phantoms.distinctManualTradesKept
      logger.info(
        `Kept ${phantoms.distinctManualTradesKept} annotated ${SERVICE} trade(s) beside a confirm-distinct plant fill`,
      )
    }

    logSyncSummary(savedCount)

    return {
      processedTrades: trades,
      savedCount,
      tradesCount: trades.length,
      syncStats,
    }
    }

    return await withProtocolSyncLock(
      protocolAccountLockKeys(userId, resolvedAccountIds),
      runLockedSync,
    )
  } catch (error) {
    logger.error('getRithmicProtocolTrades failed', error)
    return {
      error: 'SYNC_FAILED',
      errorParams: {
        reason: error instanceof Error ? error.message : 'Unknown error',
      },
      syncStats,
    }
  }
}
