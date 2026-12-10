'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useSearchParams } from 'next/navigation'
import { ChevronDown, Loader2, Settings, Trash2 } from 'lucide-react'
import { useCurrentLocale, useI18n } from '@/locales/client'
import { cn } from '@/lib/utils'
import {
  nextIntervalOccurrence,
  syncScheduleMode,
} from '@/lib/connection-sync-schedule'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { captureConnectionCreated, captureConnectionFailed } from '@/lib/connection-analytics'
import { asConnectionErrorCode, classifyConnectionError, type ConnectionErrorCode } from '@/lib/connection-errors'
import { ConnectionCsvFallback } from '@/app/[locale]/dashboard/components/import/components/connection-csv-fallback'
import {
  deleteConnectionAction,
  type ConnectionStatus,
  type ConnectionsPageConnection,
  type ConnectionsPageData,
  type ConnectionService,
} from '../actions'
import { supportsDailySync } from '../daily-sync-services'
import { SyncSchedulePicker } from './sync-schedule-picker'
import {
  handleTradovateCallback,
  initiateTradovateOAuth,
  type TradovateEnvironment,
} from '@/app/[locale]/dashboard/components/import/tradovate/sync/actions'
import { useTradovateSyncStore } from '@/store/tradovate-sync-store'
import { useTradovateSyncContext } from '@/context/tradovate-sync-context'
import { useDxFeedSyncContext } from '@/context/dxfeed-sync-context'
import { useIbkrSyncContext } from '@/context/ibkr-sync-context'
import { useRithmicSyncContext } from '@/context/rithmic-sync-context'
import { useRithmicProtocolSyncContext } from '@/context/rithmic-protocol-sync-context'
import { useIgSyncContext } from '@/context/ig-sync-context'
import { toast } from 'sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { ServiceMonochromeLogo } from '@/components/monochrome-logo'
import {
  excludeWeekendBlockedConnections,
  isRithmicWeekendDowntime,
  RITHMIC_WEEKEND_UNAVAILABLE,
  RITHMIC_WEEKEND_WARNING_KEY,
  RITHMIC_WEEKEND_WARNING_SHORT_KEY,
} from '@/lib/rithmic-weekend'
import { useConnectionsRefresh } from './connections-refresh'
import { TradovateFeeConfigDialog } from './tradovate-fee-config-dialog'
import { TradovateFeeExamplePicker } from './tradovate-fee-example-picker'
import {
  DEFAULT_INCLUDED_FEE_TYPES,
  includedFeeTypesForDialog,
  includedFeeTypesForExampleChoice,
  shouldPromptTradovateFeeExample,
  shouldShowTradovateFeeSettings,
  type TradovateFeeExampleChoice,
} from '@/app/[locale]/dashboard/components/import/tradovate/sync/fee-types'

// One shape for every status, so a row does not reflow when a connection breaks.
const statusActionClassName =
  'inline-flex h-8 items-center justify-center gap-2 rounded-sm border border-black/20 bg-transparent px-3 text-sm font-medium transition-[opacity,transform,background-color] duration-150 hover:bg-black/5 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40 dark:border-white/20 dark:hover:bg-white/5'

// Same footprint, no affordance — nothing to do but report the state.
const statusBadgeClassName =
  'inline-flex h-8 items-center gap-2 px-1 text-sm text-black/55 dark:text-white/55'

const SERVICE_SECTIONS: {
  service: ConnectionService
  labelKey: string
}[] = [
  { service: 'rithmic', labelKey: 'connections.sections.rithmic' },
  {
    service: 'rithmic-protocol',
    labelKey: 'connections.sections.rithmicProtocol',
  },
  { service: 'tradovate', labelKey: 'connections.sections.tradovate' },
  { service: 'dxfeed', labelKey: 'connections.sections.dxfeed' },
  { service: 'ibkr', labelKey: 'connections.sections.ibkr' },
  { service: 'ig', labelKey: 'connections.sections.ig' },
  { service: 'thor', labelKey: 'connections.sections.thor' },
]

// Accounts shown inline under a connection before the "show more" toggle.
const VISIBLE_ACCOUNTS = 1

// Providers whose hosted connections can be synced on demand from this page.
const SYNCABLE_SERVICES = new Set<string>([
  'rithmic',
  'rithmic-protocol',
  'tradovate',
  'dxfeed',
  'ibkr',
  'ig',
])

const iconButtonClassName =
  'inline-flex h-8 w-8 items-center justify-center rounded-sm text-black/45 transition-[opacity,transform,background-color,color] duration-150 hover:bg-black/5 hover:text-black active:scale-[0.96] dark:text-white/45 dark:hover:bg-white/5 dark:hover:text-white'

function formatRelative(date: Date | string | null | undefined, fallback: string) {
  if (!date) return fallback
  const d = typeof date === 'string' ? new Date(date) : date
  if (Number.isNaN(d.getTime())) return fallback
  return d.toLocaleString()
}

// Fixed-width, locale-ordered date (zero-padded day/month, 4-digit year) so
// every "Last trade" label has the same length and rows stay visually aligned.
function formatTradeDate(date: string | null | undefined, locale: string) {
  if (!date) return null
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d)
}

/**
 * Account rows:
 * - Mobile: account number, then one meta row — last trade (left) · trades (right).
 * - sm+: shared subgrid — account | trade count | last trade (same row).
 * Trade counts stay right-aligned with tabular-nums for quick comparison.
 *
 * `continuation` keeps the leading separator: the revealed accounts render as a
 * second list (its own animated panel) but must read as one continuous table.
 */
function AccountTradeList({
  accounts,
  locale,
  density = 'compact',
  continuation = false,
}: {
  accounts: Array<{
    id: string
    number: string
    tradeCount: number
    lastTradeDate: string | null
  }>
  locale: string
  density?: 'compact' | 'standalone'
  continuation?: boolean
}) {
  const t = useI18n()
  const compact = density === 'compact'
  const metaClassName = cn(
    'whitespace-nowrap text-black/45 dark:text-white/45 tabular-nums',
    !compact && 'text-sm'
  )

  return (
    <ul
      className={cn(
        'grid grid-cols-1',
        'sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-4',
        !compact &&
          'border-y border-black/10 dark:border-white/10'
      )}
    >
      {accounts.map((account) => {
        const lastTrade = formatTradeDate(account.lastTradeDate, locale)
        const tradeCountLabel =
          account.tradeCount === 1
            ? t('connections.tradeCount.one', { count: 1 })
            : t('connections.tradeCount.other', {
                count: account.tradeCount,
              })

        return (
          <li
            key={account.id}
            className={cn(
              'grid grid-cols-1 gap-y-1 border-t border-black/10 dark:border-white/10',
              !continuation && 'first:border-t-0',
              'sm:col-span-full sm:grid-cols-subgrid sm:items-baseline',
              compact ? 'py-3 text-sm' : 'py-6 md:py-8'
            )}
          >
            <span
              className={cn(
                'min-w-0 break-all tracking-tight sm:truncate sm:break-normal',
                compact
                  ? 'font-medium'
                  : 'text-xl font-normal md:text-2xl'
              )}
            >
              {account.number}
            </span>
            <div className="flex min-w-0 items-baseline justify-between gap-3 sm:contents">
              <span
                className={cn(
                  metaClassName,
                  'order-2 text-right sm:order-1 sm:justify-self-end'
                )}
              >
                {tradeCountLabel}
              </span>
              <span
                className={cn(
                  metaClassName,
                  'order-1 sm:order-2 sm:justify-self-end'
                )}
              >
                {lastTrade
                  ? t('connections.lastTrade', { date: lastTrade })
                  : null}
              </span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function getNextDailySyncAt(
  dailySyncTime: Date | string | null | undefined
): Date | null {
  if (!dailySyncTime) return null
  const source =
    typeof dailySyncTime === 'string' ? new Date(dailySyncTime) : dailySyncTime
  if (Number.isNaN(source.getTime())) return null

  const now = new Date()
  const next = new Date()
  next.setHours(source.getHours(), source.getMinutes(), 0, 0)
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1)
  }
  return next
}

function formatCountdown(next: Date, nowMs: number): string {
  const ms = Math.max(0, next.getTime() - nowMs)
  const totalMinutes = Math.floor(ms / (1000 * 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}



/**
 * Status and its remedy in a single control: the dot reports the state, the
 * label offers the one action that state allows — sync while healthy, reconnect
 * once broken. A connection with nothing to trigger degrades to a plain badge.
 */
function ConnectionStatusAction({
  status,
  syncFailed,
  canSync,
  syncing,
  reconnecting,
  syncUnavailableReason,
  onSync,
  onReconnect,
}: {
  status: ConnectionStatus
  syncFailed: boolean
  canSync: boolean
  syncing: boolean
  reconnecting: boolean
  /** Weekend Rithmic downtime — connection is fine; sync is not offered. */
  syncUnavailableReason?: string | null
  onSync: () => void
  onReconnect: () => void
}) {
  const t = useI18n()
  // Downtime only replaces Sync while the connection itself is healthy.
  const weekendUnavailable =
    Boolean(syncUnavailableReason) && status === 'connected' && !syncFailed
  const isError = syncFailed || status !== 'connected'
  const statusLabel = weekendUnavailable
    ? syncUnavailableReason!
    : syncFailed
      ? t('connections.status.syncFailed')
      : isError
        ? t('connections.status.error')
        : t('connections.status.connected')

  const dot = (
    <span
      className={cn(
        'h-2 w-2 shrink-0 rounded-full',
        isError ? 'bg-red-500' : weekendUnavailable ? 'bg-amber-500' : 'bg-emerald-500'
      )}
      aria-hidden
    />
  )

  if (isError) {
    return (
      <button
        type="button"
        className={statusActionClassName}
        title={statusLabel}
        disabled={reconnecting}
        onClick={onReconnect}
      >
        {reconnecting ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : (
          dot
        )}
        {/* The dot is the only visual carrier of status — name it for AT. */}
        <span className="sr-only">{statusLabel}, </span>
        {t('connections.reconnect')}
      </button>
    )
  }

  if (!canSync) {
    return (
      <span className={statusBadgeClassName} title={statusLabel}>
        {dot}
        {statusLabel}
      </span>
    )
  }

  const syncButton = (
    <button
      type="button"
      className={statusActionClassName}
      title={statusLabel}
      disabled={syncing || weekendUnavailable}
      data-testid={weekendUnavailable ? 'connection-sync-weekend' : undefined}
      onClick={onSync}
    >
      {syncing ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
      ) : (
        dot
      )}
      <span className="sr-only">{statusLabel}, </span>
      {weekendUnavailable
        ? t(RITHMIC_WEEKEND_WARNING_SHORT_KEY)
        : t('connections.sync.now')}
    </button>
  )

  // Native disabled + pointer-events-none hides the button title; wrap so
  // hover still explains why Sync is unavailable.
  if (weekendUnavailable) {
    return <span title={statusLabel}>{syncButton}</span>
  }

  return syncButton
}

function ConnectionRow({
  connection,
  onChanged,
}: {
  connection: ConnectionsPageConnection
  onChanged: () => void
}) {
  const t = useI18n()
  const locale = useCurrentLocale()
  const [showAllAccounts, setShowAllAccounts] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [syncFailed, setSyncFailed] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  // Countdown must not SSR with Date.now() — minute boundaries cause hydration mismatches.
  const [nowMs, setNowMs] = useState<number | null>(null)
  const { openConnect } = useConnectionsRefresh()
  const tradovateStore = useTradovateSyncStore()
  const {
    accounts: tradovateAccounts,
    performSyncForAccount: syncTradovate,
    updateIncludedFeeTypesForAccount,
  } = useTradovateSyncContext()
  const [feeConfigOpen, setFeeConfigOpen] = useState(false)
  const [feeExampleOpen, setFeeExampleOpen] = useState(false)
  const [savingFees, setSavingFees] = useState(false)
  const feeExampleShouldSyncRef = useRef(false)
  const feeExampleOpenedAtRef = useRef(0)

  const openFeeExamplePicker = (shouldSync: boolean) => {
    feeExampleShouldSyncRef.current = shouldSync
    feeExampleOpenedAtRef.current = Date.now()
    window.setTimeout(() => setFeeExampleOpen(true), 50)
  }
  const showFeeSettings = shouldShowTradovateFeeSettings(connection.service)
  const tradovateAccount = tradovateAccounts.find(
    (account) => account.accountId === connection.accountId
  )
  const rawIncludedFeeTypes =
    tradovateAccount !== undefined
      ? tradovateAccount.includedFeeTypes
      : connection.includedFeeTypes
  const needsFeeExample = shouldPromptTradovateFeeExample(
    connection.service,
    rawIncludedFeeTypes
  )
  const dialogFeeTypes = includedFeeTypesForDialog(rawIncludedFeeTypes)
  const { performSyncForAccount: syncDxFeed } = useDxFeedSyncContext()
  const { performSyncForAccount: syncIbkr } = useIbkrSyncContext()
  const {
    performSyncForAccount: syncRithmicProtocol,
    isAccountSyncing: isRithmicProtocolSyncing,
  } = useRithmicProtocolSyncContext()
  const {
    performSyncForAccount: syncIg,
    isAccountSyncing: isIgSyncing,
  } = useIgSyncContext()
  const protocolSyncing =
    connection.service === 'rithmic-protocol' &&
    isRithmicProtocolSyncing(connection.accountId)
  const igContextSyncing =
    connection.service === 'ig' && isIgSyncing(connection.accountId)
  const rowSyncing = protocolSyncing || igContextSyncing || syncing
  // Red = expired/missing auth, or the last sync attempt failed.
  const needsReconnect = syncFailed || connection.status !== 'connected'
  // Rithmic and Thor sync from their own flows, not from this row.
  const canSyncRow =
    connection.service === 'tradovate' ||
    connection.service === 'dxfeed' ||
    connection.service === 'ibkr' ||
    connection.service === 'rithmic-protocol' ||
    connection.service === 'ig'

  const canSchedule = supportsDailySync(connection.service)
  const scheduleMode = syncScheduleMode({
    syncIntervalMinutes: connection.syncIntervalMinutes,
    dailySyncTime: connection.dailySyncTime,
  })
  // A recurring cadence counts down to its next occurrence, so it needs `nowMs`;
  // a daily time does not move between ticks.
  const nextSyncAt = useMemo(() => {
    if (scheduleMode === 'interval') {
      // `nowMs` lands with the first client tick — same reason the countdown
      // itself waits for it rather than reading the clock while rendering.
      if (nowMs == null || !connection.syncIntervalMinutes) return null
      return nextIntervalOccurrence(
        connection.syncIntervalMinutes,
        new Date(nowMs)
      )
    }
    if (scheduleMode === 'daily') {
      return getNextDailySyncAt(connection.dailySyncTime)
    }
    return null
  }, [
    connection.dailySyncTime,
    connection.syncIntervalMinutes,
    nowMs,
    scheduleMode,
  ])

  useEffect(() => {
    if (!canSchedule || scheduleMode === 'off') return
    const updateTime = () => setNowMs(Date.now())
    const frame = requestAnimationFrame(updateTime)
    const interval = window.setInterval(updateTime, 60_000)
    return () => {
      cancelAnimationFrame(frame)
      window.clearInterval(interval)
    }
  }, [canSchedule, scheduleMode])

  const persistTradovateFees = useCallback(
    async (includedFeeTypes: Record<string, boolean>) => {
      const result = await updateIncludedFeeTypesForAccount(
        connection.accountId,
        includedFeeTypes
      )
      if (!result.success) {
        toast.error(
          result.error || t('tradovateSync.multiAccount.feeConfigUpdateError')
        )
        return false
      }
      onChanged()
      return true
    },
    [connection.accountId, onChanged, t, updateIncludedFeeTypesForAccount]
  )

  const weekendBlocked = isRithmicWeekendDowntime(connection.service)

  const handleSync = useCallback(async () => {
    if (isRithmicWeekendDowntime(connection.service)) {
      toast.message(t(RITHMIC_WEEKEND_WARNING_KEY))
      return
    }
    const usesLocalSyncState =
      connection.service !== 'rithmic-protocol' && connection.service !== 'ig'
    if (usesLocalSyncState) setSyncing(true)
    try {
      let result: { success?: boolean; message?: string } | void
      if (connection.service === 'tradovate') {
        result = await syncTradovate(connection.accountId)
      } else if (connection.service === 'dxfeed') {
        result = await syncDxFeed(connection.accountId)
      } else if (connection.service === 'ibkr') {
        result = await syncIbkr(connection.accountId)
      } else if (connection.service === 'rithmic-protocol') {
        // Loading/error feedback comes from Protocol sync context (row spinner).
        result = await syncRithmicProtocol(connection.accountId)
      } else if (connection.service === 'ig') {
        result = await syncIg(connection.accountId)
      } else {
        toast.message(t('connections.sync.manualOnly'))
        return
      }
      if (result && result.success === false) {
        if (
          result.message === RITHMIC_WEEKEND_UNAVAILABLE ||
          isRithmicWeekendDowntime(connection.service)
        ) {
          toast.message(t(RITHMIC_WEEKEND_WARNING_KEY))
          return
        }
        setSyncFailed(true)
        if (usesLocalSyncState) {
          toast.error(t('connections.sync.failed'))
        }
        return
      }
      setSyncFailed(false)
      onChanged()
    } catch (error) {
      console.error(error)
      if (isRithmicWeekendDowntime(connection.service)) {
        toast.message(t(RITHMIC_WEEKEND_WARNING_KEY))
        return
      }
      setSyncFailed(true)
      if (usesLocalSyncState) {
        toast.error(t('connections.sync.failed'))
      }
    } finally {
      if (usesLocalSyncState) setSyncing(false)
    }
  }, [
    connection,
    onChanged,
    syncDxFeed,
    syncIbkr,
    syncIg,
    syncRithmicProtocol,
    syncTradovate,
    t,
  ])

  const requestSync = useCallback(() => {
    if (needsFeeExample) {
      openFeeExamplePicker(true)
      return
    }
    void handleSync()
  }, [handleSync, needsFeeExample])

  const handleFeeExampleChoose = useCallback(
    async (choice: TradovateFeeExampleChoice) => {
      feeExampleShouldSyncRef.current = false
      const persisted = await persistTradovateFees(
        includedFeeTypesForExampleChoice(choice)
      )
      setFeeExampleOpen(false)
      if (persisted) {
        toast.success(t('tradovateSync.multiAccount.feeConfigUpdated'))
        // Always resync after a fee choice, including the "Set fees" link
        // that previously opened the picker with shouldSync=false.
        await handleSync()
      }
    },
    [handleSync, persistTradovateFees, t]
  )

  const handleFeeExampleDismiss = useCallback(async () => {
    // The opening click can bubble as an outside dismiss. Ignore that.
    if (Date.now() - feeExampleOpenedAtRef.current < 400) {
      setFeeExampleOpen(true)
      return
    }
    feeExampleShouldSyncRef.current = false
    setFeeExampleOpen(false)
    // Fallback: keep commission-only and do not ask again, then resync
    // so existing fill-pair commissions match the persisted selection.
    const persisted = await persistTradovateFees({ ...DEFAULT_INCLUDED_FEE_TYPES })
    if (persisted) await handleSync()
  }, [handleSync, persistTradovateFees])

  const handleFeeConfigSave = useCallback(
    async (includedFeeTypes: Record<string, boolean>) => {
      setSavingFees(true)
      try {
        const persisted = await persistTradovateFees(includedFeeTypes)
        if (persisted) {
          toast.success(t('tradovateSync.multiAccount.feeConfigUpdated'))
          setFeeConfigOpen(false)
          // Re-sync so existing fill-pair commissions pick up the new selection.
          await handleSync()
        }
      } finally {
        setSavingFees(false)
      }
    },
    [handleSync, persistTradovateFees, t]
  )

  const [reconnectFailure, setReconnectFailure] = useState<ConnectionErrorCode | null>(null)

  const handleReconnect = useCallback(async () => {
    // Tradovate can re-auth in place via OAuth without opening the add sheet.
    if (connection.service === 'tradovate') {
      setReconnecting(true)
      setReconnectFailure(null)
      const environment: TradovateEnvironment =
        connection.environment === 'live' ? 'live' : 'demo'
      try {
        tradovateStore.setEnvironment(environment)
        const result = await initiateTradovateOAuth(environment)
        if (result.error || !result.authUrl || !result.state) {
          const { code } = classifyConnectionError(result.error)
          captureConnectionFailed('tradovate', 'oauth_start', code, { environment })
          setReconnectFailure(code)
          return
        }
        tradovateStore.setOAuthState(result.state)
        sessionStorage.setItem('tradovate_oauth_state', result.state)
        sessionStorage.setItem(
          'tradovate_oauth_pending',
          JSON.stringify({
            environment,
            externalId: connection.accountId,
          })
        )
        window.location.href = result.authUrl
      } catch (error) {
        const { code } = classifyConnectionError(error)
        captureConnectionFailed('tradovate', 'oauth_start', code, { environment })
        setReconnectFailure(code)
      } finally {
        setReconnecting(false)
      }
      return
    }

    openConnect(connection.service as ConnectionService, {
      service: connection.service as ConnectionService,
      accountId: connection.accountId,
      displayName: connection.displayName,
      environment: connection.environment,
    })
  }, [connection, openConnect, tradovateStore])

  const handleDelete = useCallback(async () => {
    setDeleting(true)
    try {
      const result = await deleteConnectionAction(connection.id)
      if ('error' in result) {
        toast.error(t('connections.deleteFailed'))
        return
      }
      toast.success(t('connections.deleted'))
      setDeleteOpen(false)
      onChanged()
    } catch (error) {
      console.error(error)
      toast.error(t('connections.deleteFailed'))
    } finally {
      setDeleting(false)
    }
  }, [connection.id, onChanged, t])

  // Split rather than slice: the overflow accounts stay mounted inside the
  // collapsed panel so revealing them can animate instead of popping in.
  const leadAccounts = connection.accounts.slice(0, VISIBLE_ACCOUNTS)
  const overflowAccounts = connection.accounts.slice(VISIBLE_ACCOUNTS)

  return (
    <div
      className="t-acc py-6 md:py-8"
      data-open={showAllAccounts ? 'true' : 'false'}
    >
      <div>
        {/* Title row: name, then the status action and delete on one line.
            Wrapping is a safety net for long broker names only — the status
            control keeps a fixed footprint, so rows normally stay single-line. */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {/* `flex-auto` bases the wrap decision on the name's own width: it
              shares the line while it fits, takes a full line when it does not,
              and only truncates when even a full line is too narrow. */}
          <div className="min-w-0 flex-auto truncate text-xl font-normal tracking-tight md:text-2xl">
            {connection.displayName}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <ConnectionStatusAction
              status={connection.status}
              syncFailed={syncFailed}
              canSync={canSyncRow}
              syncing={rowSyncing}
              reconnecting={reconnecting}
              syncUnavailableReason={
                weekendBlocked ? t(RITHMIC_WEEKEND_WARNING_KEY) : null
              }
              onSync={() => requestSync()}
              onReconnect={() => void handleReconnect()}
            />
            {showFeeSettings && (
              <button
                type="button"
                data-testid="tradovate-fee-settings"
                data-needs-fee-example={needsFeeExample ? 'true' : 'false'}
                data-included-fee-types={
                  rawIncludedFeeTypes == null
                    ? 'null'
                    : JSON.stringify(rawIncludedFeeTypes)
                }
                className={iconButtonClassName}
                aria-label={t('tradovateSync.multiAccount.configureFees')}
                onClick={() => setFeeConfigOpen(true)}
              >
                <Settings className="h-4 w-4" strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              className={iconButtonClassName}
              aria-label={t('connections.delete')}
              disabled={deleting}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>
        <p className="mt-1 text-sm text-black/55 dark:text-white/55">
          {connection.loginLabel ? (
            <>
              <span className="truncate">{connection.loginLabel}</span>
              {' · '}
            </>
          ) : null}
          {t('connections.lastSynced', {
            time: formatRelative(
              connection.lastSyncedAt,
              t('connections.neverSynced')
            ),
          })}
          {needsFeeExample && (
            <>
              {' · '}
              <button
                type="button"
                data-testid="tradovate-fee-example-open"
                className="text-black/55 underline-offset-2 transition-colors duration-150 hover:text-black hover:underline dark:text-white/55 dark:hover:text-white"
                onClick={() => openFeeExamplePicker(true)}
              >
                {t('tradovateSync.multiAccount.feeExample.setFees')}
              </button>
            </>
          )}
          {/* A countdown to the next sync is noise while the connection is
              broken — nothing will sync until it is reconnected. */}
          {canSchedule && !needsReconnect && (
            <>
              {' · '}
              <SyncSchedulePicker
                connectionId={connection.id}
                scheduleMode={scheduleMode}
                intervalMinutes={connection.syncIntervalMinutes}
                dailySyncTime={connection.dailySyncTime}
                locale={locale}
                label={
                  nextSyncAt && nowMs != null
                    ? t('connections.nextSyncIn', {
                        time: formatCountdown(nextSyncAt, nowMs),
                      })
                    : t('connections.nextSyncSchedule')
                }
                onChanged={onChanged}
              />
            </>
          )}
          {' · '}
          {connection.accounts.length === 1
            ? t('connections.accountCount.one', { count: 1 })
            : t('connections.accountCount.other', {
                count: connection.accounts.length,
              })}
        </p>
      </div>
      {/* No empty state: the meta line above already reads "0 accounts". */}
      {connection.accounts.length > 0 && (
        <div className="mt-2">
          <AccountTradeList
            accounts={leadAccounts}
            locale={locale}
            density="compact"
          />
          {overflowAccounts.length > 0 && (
            <>
              {/* Toggle sits above the panel it controls: the revealed rows push
                  the page down, not the button, so it stays under the pointer
                  through repeated clicks. */}
              <button
                type="button"
                aria-expanded={showAllAccounts}
                className="mt-1 flex w-full items-center gap-1 py-2 text-left text-sm text-black/55 transition-colors duration-150 hover:text-black dark:text-white/55 dark:hover:text-white"
                onClick={() => setShowAllAccounts((v) => !v)}
              >
                {showAllAccounts
                  ? t('connections.showFewerAccounts')
                  : overflowAccounts.length === 1
                    ? t('connections.showMoreAccounts.one', { count: 1 })
                    : t('connections.showMoreAccounts.other', {
                        count: overflowAccounts.length,
                      })}
                <ChevronDown
                  className="t-acc-chevron h-4 w-4"
                  strokeWidth={1.75}
                  aria-hidden
                />
              </button>
              <div className="t-acc-panel">
                <div className="t-acc-panel-inner">
                  {/* Spacing goes inside the clipped box — padding on the box
                      itself survives the collapse and leaves a dead gap. */}
                  <div className="pt-3">
                    <AccountTradeList
                      accounts={overflowAccounts}
                      locale={locale}
                      density="compact"
                      continuation
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {reconnectFailure && (
        <div className="mt-3">
          <ConnectionCsvFallback platform="tradovate" code={reconnectFailure} />
        </div>
      )}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent className="rounded-sm border-black/10 dark:border-white/10">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-normal tracking-tight">
              {t('connections.deleteConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-black/55 dark:text-white/55">
              {t('connections.deleteConfirmDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-sm" disabled={deleting}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-sm bg-red-600 text-white hover:bg-red-600/90"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault()
                void handleDelete()
              }}
            >
              {deleting ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              {t('connections.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {showFeeSettings && (
        <>
          <TradovateFeeConfigDialog
            open={feeConfigOpen}
            accountLabel={connection.displayName}
            initialFeeTypes={dialogFeeTypes}
            saving={savingFees}
            onOpenChange={setFeeConfigOpen}
            onSave={handleFeeConfigSave}
          />
          <TradovateFeeExamplePicker
            open={feeExampleOpen}
            onOpenChange={setFeeExampleOpen}
            onChoose={handleFeeExampleChoose}
            onDismiss={handleFeeExampleDismiss}
          />
        </>
      )}

    </div>
  )
}

type TradovateOAuthPending = {
  environment: 'demo' | 'live'
  /** Existing connection being reconnected — skeleton replaces that row. */
  externalId?: string
  /** After callback: hide this id from the list until pending clears (same slot). */
  resolvedExternalId?: string
}

const CONNECTIONS_PAGE_CACHE_KEY = 'connections_page_cache_v1'

function reviveDate(value: unknown): Date | null {
  if (value == null) return null
  if (value instanceof Date) return value
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

function reviveConnectionsPageData(parsed: ConnectionsPageData): ConnectionsPageData {
  return {
    connections: (parsed.connections ?? []).map((connection) => ({
      ...connection,
      createdAt: reviveDate(connection.createdAt) ?? new Date(0),
      updatedAt: reviveDate(connection.updatedAt) ?? new Date(0),
      lastSyncedAt: reviveDate(connection.lastSyncedAt) ?? new Date(0),
      tokenExpiresAt: reviveDate(connection.tokenExpiresAt),
      dailySyncTime: reviveDate(connection.dailySyncTime),
      accounts: (connection.accounts ?? []).map((account) => ({
        ...account,
        groupId: account.groupId ?? null,
        createdAt: reviveDate(account.createdAt) ?? new Date(0),
      })),
    })),
    standaloneAccounts: (parsed.standaloneAccounts ?? []).map((account) => ({
      ...account,
      groupId: account.groupId ?? null,
      createdAt: reviveDate(account.createdAt) ?? new Date(0),
    })),
  }
}

/**
 * Client refresh via JSON API (not a server action).
 * Avoids Next.js "An unexpected response was received from the server" when
 * action POSTs receive HTML during Instant Navigations / HMR / redirects.
 */
async function fetchConnectionsPageData(): Promise<ConnectionsPageData> {
  const response = await fetch('/api/connections/page-data', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  })
  if (!response.ok) {
    throw new Error(`CONNECTIONS_LOAD_FAILED:${response.status}`)
  }
  const json = (await response.json()) as ConnectionsPageData | { error?: string }
  if (!json || typeof json !== 'object' || !('connections' in json)) {
    throw new Error('CONNECTIONS_LOAD_FAILED:invalid_payload')
  }
  return reviveConnectionsPageData(json)
}

function writeConnectionsPageCache(data: ConnectionsPageData) {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.setItem(CONNECTIONS_PAGE_CACHE_KEY, JSON.stringify(data))
  } catch {
    // quota / private mode — ignore
  }
}

function readOAuthPendingFromSession(
  searchParams: URLSearchParams
): TradovateOAuthPending | null {
  if (typeof window === 'undefined') return null
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  if (!code || !state) return null

  let pending: TradovateOAuthPending = {
    environment: state.split('.')[0] === 'live' ? 'live' : 'demo',
  }
  try {
    const raw = sessionStorage.getItem('tradovate_oauth_pending')
    if (raw === 'demo' || raw === 'live') {
      pending = { environment: raw }
    } else if (raw) {
      const parsed = JSON.parse(raw) as {
        environment?: string
        externalId?: string
      }
      pending = {
        environment: parsed.environment === 'live' ? 'live' : 'demo',
        externalId: parsed.externalId || undefined,
      }
    }
  } catch {
    // keep state-derived env
  }
  return pending
}

function PendingTradovateConnectionRow({ title }: { title?: string }) {
  const t = useI18n()
  return (
    <div className="w-full py-6 md:py-8" aria-busy="true" aria-live="polite">
      {/* Mirrors ConnectionRow: name on the left, status control on the right. */}
      <div className="flex min-w-0 items-center gap-4">
        <div className="min-w-0 flex-1 truncate text-xl font-normal tracking-tight md:text-2xl">
          {title || t('connections.oauth.tradovate.connecting')}
        </div>
        <span className={cn(statusBadgeClassName, 'shrink-0')}>
          <span
            className="h-2 w-2 shrink-0 motion-safe:animate-pulse rounded-full bg-amber-500"
            aria-hidden
          />
          {t('connections.oauth.tradovate.connecting')}
        </span>
      </div>
      <p className="mt-1 text-sm text-black/55 dark:text-white/55">
        {t('connections.oauth.tradovate.connectingHint')}
      </p>
      <div className="mt-3 space-y-2">
        <Skeleton className="h-3 w-48 rounded-sm bg-black/10 dark:bg-white/10" />
        <Skeleton className="h-3 w-32 rounded-sm bg-black/10 dark:bg-white/10" />
      </div>
    </div>
  )
}

function TypeSection({
  service,
  label,
  connections,
  onChanged,
  oauthPending,
}: {
  service: ConnectionService
  label: string
  connections: ConnectionsPageConnection[]
  onChanged: () => void
  oauthPending?: TradovateOAuthPending | null
}) {
  const replacingId =
    oauthPending?.externalId || oauthPending?.resolvedExternalId || null
  const hasInPlacePending =
    !!replacingId &&
    connections.some(
      (c) => c.externalId === replacingId || c.accountId === replacingId
    )
  // New connection: reserve a slot at the end (matches createdAt sort) to avoid CLS.
  const showTrailingPending = !!oauthPending && !hasInPlacePending

  return (
    <section className="space-y-2">
      <div className="flex items-center gap-4">
        <h2 className="flex items-center gap-3 text-xl font-normal tracking-tight md:text-2xl">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center md:h-8 md:w-8">
            <ServiceMonochromeLogo
              service={service}
              alt=""
              size={32}
              className="h-7 w-7 md:h-8 md:w-8"
            />
          </span>
          {label}
        </h2>
      </div>
      <div className="divide-y divide-black/10 border-y border-black/10 dark:divide-white/10 dark:border-white/10">
        {connections.map((connection) => {
          const isReplacing =
            !!replacingId &&
            (connection.externalId === replacingId ||
              connection.accountId === replacingId)
          if (isReplacing && oauthPending) {
            return (
              <PendingTradovateConnectionRow
                key={`pending-${connection.id}`}
                title={connection.displayName}
              />
            )
          }
          return (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              onChanged={onChanged}
            />
          )
        })}
        {showTrailingPending && oauthPending ? (
          <PendingTradovateConnectionRow key="pending-tradovate-new" />
        ) : null}
      </div>
    </section>
  )
}

function subscribeToTradovateHydration(listener: () => void) {
  return useTradovateSyncStore.persist?.onFinishHydration(listener) ?? (() => {})
}

function isTradovateStoreHydrated() {
  return useTradovateSyncStore.persist?.hasHydrated() ?? true
}

/**
 * Connections list body — streamed/cached behind Suspense.
 * Page chrome (title, actions) lives in `ConnectionsPageChrome` outside that boundary.
 */
export function ConnectionsPageClient({
  initialData,
}: {
  initialData: ConnectionsPageData
}) {
  const t = useI18n()
  const locale = useCurrentLocale()
  const searchParams = useSearchParams()
  const tradovateStore = useTradovateSyncStore()
  const { register, setSyncAll } = useConnectionsRefresh()
  // Seeded from cached RSC (`CachedConnectionsPage`) — warm cache skips the
  // list Suspense skeleton; this client state is already hydrated on first paint.
  const [data, setData] = useState<ConnectionsPageData | null>(initialData)
  const [oauthPending, setOauthPending] = useState<TradovateOAuthPending | null>(
    null
  )
  const [oauthFailure, setOAuthFailure] = useState<ConnectionErrorCode | null>(null)
  const oauthCallbackHandled = useRef(false)
  const oauthResultHandled = useRef(false)
  const [syncingAll, setSyncingAll] = useState(false)
  const {
    loadAccounts: loadTradovate,
    performSyncForAccount: syncTradovate,
    updateIncludedFeeTypesForAccount: updateTradovateFees,
  } = useTradovateSyncContext()
  const [syncAllFeeExampleOpen, setSyncAllFeeExampleOpen] = useState(false)
  const syncAllFeeExampleOpenedAtRef = useRef(0)
  const {
    loadAccounts: loadDxFeed,
    performSyncForAccount: syncDxFeed,
  } = useDxFeedSyncContext()
  const { performSyncForAccount: syncIbkr } = useIbkrSyncContext()
  const { performSyncForCredential: syncRithmic } = useRithmicSyncContext()
  const { performSyncForAccount: syncRithmicProtocol } =
    useRithmicProtocolSyncContext()
  const { performSyncForAccount: syncIg } = useIgSyncContext()
  const tradovateStoreReady = useSyncExternalStore(
    subscribeToTradovateHydration,
    isTradovateStoreHydrated,
    () => false,
  )

  const dataRef = useRef(data)
  useEffect(() => {
    dataRef.current = data
  }, [data])

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    try {
      const next = await fetchConnectionsPageData()
      setData(next)
      writeConnectionsPageCache(next)
      await Promise.allSettled([loadTradovate(), loadDxFeed()])
    } catch (error) {
      console.error(error)
      // Soft refresh / post-mutation refresh: keep RSC-seeded rows. Only surface
      // loadFailed when the page has nothing useful to show.
      if (!opts?.quiet) {
        const current = dataRef.current
        const hasRows =
          (current?.connections.length ?? 0) > 0 ||
          (current?.standaloneAccounts.length ?? 0) > 0
        if (!hasRows) {
          toast.error(t('connections.loadFailed'))
        }
      }
    }
  }, [loadDxFeed, loadTradovate, t])

  useEffect(() => {
    const timer = window.setTimeout(() => void load({ quiet: true }), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  useEffect(() => {
    return register(() => {
      void load({ quiet: true })
    })
  }, [load, register])

  // The server checks the state against the authenticated session cookie.
  // Browser storage only reserves the correct row during the redirect.
  useEffect(() => {
    const code = searchParams.get('code')
    const state = searchParams.get('state')
    const providerError = searchParams.get('error')
    if (!code && !providerError) return
    if (!tradovateStoreReady || oauthCallbackHandled.current) return
    oauthCallbackHandled.current = true

    const pendingMeta = readOAuthPendingFromSession(searchParams) ?? {
      environment: state?.split('.')[0] === 'live' ? 'live' : 'demo',
    } satisfies TradovateOAuthPending
    const { environment } = pendingMeta
    setOAuthFailure(null)
    setOauthPending(pendingMeta)

    const finish = () => {
      tradovateStore.clearOAuthState()
      try {
        sessionStorage.removeItem('tradovate_oauth_state')
        sessionStorage.removeItem('tradovate_oauth_pending')
      } catch {
        // Storage can be disabled. The server verifies the cookie.
      }
      window.history.replaceState(null, '', window.location.pathname)
      setOauthPending(null)
    }

    const run = async () => {
      try {
        if (providerError || !code || !state) {
          const failure = providerError === 'access_denied' ? 'OAUTH_DENIED'
            : providerError ? 'TOKEN_EXCHANGE_FAILED' : 'OAUTH_STATE_INVALID'
          captureConnectionFailed('tradovate', 'oauth_callback', failure, { environment })
          setOAuthFailure(failure)
          return
        }

        const result = await handleTradovateCallback(code, state)
        if (result.error) {
          setOAuthFailure(asConnectionErrorCode(result.error) ?? 'UNKNOWN')
          return
        }

        if (result.accountId) {
          setOauthPending({ ...pendingMeta, resolvedExternalId: result.accountId })
        }
        toast.success(t('connections.oauth.tradovate.success'))
        const [refreshed] = await Promise.allSettled([
          fetchConnectionsPageData(), loadTradovate(), loadDxFeed(),
        ])
        if (refreshed.status === 'fulfilled') {
          setData(refreshed.value)
          writeConnectionsPageCache(refreshed.value)
        }
      } catch (error) {
        const { code: failure } = classifyConnectionError(error)
        captureConnectionFailed('tradovate', 'oauth_callback', failure, { environment })
        setOAuthFailure(failure)
      } finally {
        finish()
      }
    }

    void run()
  }, [loadDxFeed, loadTradovate, searchParams, t, tradovateStore, tradovateStoreReady])

  useEffect(() => {
    if (oauthResultHandled.current || searchParams.get('oauth') !== 'tradovate') return
    if (searchParams.has('code') || searchParams.has('error')) return
    oauthResultHandled.current = true

    const timer = window.setTimeout(() => {
      const result = searchParams.get('result')
      if (result === 'success') {
        toast.success(t('connections.oauth.tradovate.success'))
        captureConnectionCreated('tradovate', 'storage', { legacy_oauth_bridge: true })
      } else if (result === 'error') {
        const failure = asConnectionErrorCode(searchParams.get('reason')) ?? 'UNKNOWN'
        captureConnectionFailed('tradovate', 'oauth_callback', failure, { legacy_oauth_bridge: true })
        setOAuthFailure(failure)
      }

      window.history.replaceState(null, '', window.location.pathname)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      oauthResultHandled.current = false
    }
  }, [searchParams, t])

  const byService = useMemo(() => {
    const map = new Map<string, ConnectionsPageConnection[]>()
    for (const section of SERVICE_SECTIONS) {
      map.set(section.service, [])
    }
    for (const connection of data?.connections ?? []) {
      const list = map.get(connection.service) ?? []
      list.push(connection)
      map.set(connection.service, list)
    }
    return map
  }, [data])

  const activeSections = useMemo(
    () =>
      SERVICE_SECTIONS.filter((section) => {
        if (section.service === 'tradovate' && oauthPending) return true
        return (byService.get(section.service)?.length ?? 0) > 0
      }),
    [byService, oauthPending]
  )

  // Every hosted connection that can be synced on demand, across all providers.
  const syncableConnections = useMemo(
    () =>
      (data?.connections ?? []).filter((connection) =>
        SYNCABLE_SERVICES.has(connection.service)
      ),
    [data]
  )

  const unsetTradovateConnections = useMemo(
    () =>
      (data?.connections ?? []).filter((connection) =>
        shouldPromptTradovateFeeExample(
          connection.service,
          connection.includedFeeTypes
        )
      ),
    [data]
  )

  const persistFeesForUnsetTradovate = useCallback(
    async (includedFeeTypes: Record<string, boolean>) => {
      let failed = 0
      let succeeded = 0
      for (const connection of unsetTradovateConnections) {
        try {
          const result = await updateTradovateFees(
            connection.accountId,
            includedFeeTypes
          )
          if (!result.success) failed += 1
          else succeeded += 1
        } catch {
          failed += 1
        }
      }
      // Refresh even after a partial save so the next picker no longer
      // treats successfully configured accounts as unset.
      if (succeeded > 0) await load({ quiet: true })
      if (failed > 0) {
        toast.error(t('tradovateSync.multiAccount.feeConfigUpdateError'))
        return false
      }
      return true
    },
    [load, t, unsetTradovateConnections, updateTradovateFees]
  )

  const weekdaySyncableConnections = useMemo(
    () => excludeWeekendBlockedConnections(syncableConnections),
    [syncableConnections]
  )
  const weekendSyncAllBlocked =
    syncableConnections.length > 0 && weekdaySyncableConnections.length === 0

  const runSyncAll = useCallback(async () => {
    if (weekdaySyncableConnections.length === 0) {
      if (syncableConnections.length > 0) {
        toast.message(t(RITHMIC_WEEKEND_WARNING_KEY))
      }
      return
    }

    setSyncingAll(true)
    let failed = 0
    try {
      for (const connection of weekdaySyncableConnections) {
        try {
          let result: { success?: boolean; message?: string } | void
          if (connection.service === 'tradovate') {
            result = await syncTradovate(connection.accountId)
          } else if (connection.service === 'dxfeed') {
            result = await syncDxFeed(connection.accountId)
          } else if (connection.service === 'ibkr') {
            result = await syncIbkr(connection.accountId)
          } else if (connection.service === 'rithmic-protocol') {
            result = await syncRithmicProtocol(connection.accountId)
          } else if (connection.service === 'ig') {
            result = await syncIg(connection.accountId)
          } else {
            result = await syncRithmic(connection.accountId)
          }
          if (result && result.success === false) {
            if (
              result.message === RITHMIC_WEEKEND_UNAVAILABLE ||
              isRithmicWeekendDowntime(connection.service)
            ) {
              continue
            }
            failed += 1
          }
        } catch (error) {
          console.error(error)
          failed += 1
        }
      }

      if (failed > 0) {
        toast.error(t('connections.sync.failed'))
      } else {
        toast.success(t('connections.sync.allDone'))
      }
      await load()
    } finally {
      setSyncingAll(false)
    }
  }, [
    load,
    syncDxFeed,
    syncIbkr,
    syncIg,
    syncRithmic,
    syncRithmicProtocol,
    syncTradovate,
    syncableConnections.length,
    t,
    weekdaySyncableConnections,
  ])

  const handleSyncAll = useCallback(async () => {
    if (syncableConnections.length === 0) return
    if (weekdaySyncableConnections.length === 0) {
      toast.message(t(RITHMIC_WEEKEND_WARNING_KEY))
      return
    }
    if (unsetTradovateConnections.length > 0) {
      syncAllFeeExampleOpenedAtRef.current = Date.now()
      window.setTimeout(() => setSyncAllFeeExampleOpen(true), 50)
      return
    }
    await runSyncAll()
  }, [
    runSyncAll,
    syncableConnections.length,
    t,
    unsetTradovateConnections.length,
    weekdaySyncableConnections.length,
  ])

  const handleSyncAllFeeExampleChoose = useCallback(
    async (choice: TradovateFeeExampleChoice) => {
      const persisted = await persistFeesForUnsetTradovate(
        includedFeeTypesForExampleChoice(choice)
      )
      setSyncAllFeeExampleOpen(false)
      if (!persisted) return
      toast.success(t('tradovateSync.multiAccount.feeConfigUpdated'))
      await load({ quiet: true })
      await runSyncAll()
    },
    [load, persistFeesForUnsetTradovate, runSyncAll, t]
  )

  const handleSyncAllFeeExampleDismiss = useCallback(async () => {
    if (Date.now() - syncAllFeeExampleOpenedAtRef.current < 400) {
      setSyncAllFeeExampleOpen(true)
      return
    }
    setSyncAllFeeExampleOpen(false)
    const persisted = await persistFeesForUnsetTradovate({
      ...DEFAULT_INCLUDED_FEE_TYPES,
    })
    if (!persisted) return
    await load({ quiet: true })
    await runSyncAll()
  }, [load, persistFeesForUnsetTradovate, runSyncAll])

  // Publish the action so the page chrome can render "Sync all" alongside the
  // other header actions (this list streams in behind its own Suspense boundary).
  useEffect(() => {
    if (syncableConnections.length === 0) {
      setSyncAll(null)
      return
    }
    setSyncAll({
      syncing: syncingAll,
      run: () => void handleSyncAll(),
      unavailableReason: weekendSyncAllBlocked
        ? t(RITHMIC_WEEKEND_WARNING_KEY)
        : undefined,
    })
    return () => setSyncAll(null)
  }, [
    handleSyncAll,
    setSyncAll,
    syncableConnections.length,
    syncingAll,
    t,
    weekendSyncAllBlocked,
  ])

  return (
    <div className="space-y-14 md:space-y-16">
      {oauthFailure && <ConnectionCsvFallback platform="tradovate" code={oauthFailure} />}
      {activeSections.map((section) => (
        <TypeSection
          key={section.service}
          service={section.service}
          label={t(section.labelKey as 'connections.sections.rithmic')}
          connections={byService.get(section.service) ?? []}
          onChanged={() => void load({ quiet: true })}
          oauthPending={
            section.service === 'tradovate' ? oauthPending : null
          }
        />
      ))}

      {activeSections.length === 0 && !oauthPending && (
        <p className="border-y border-black/10 py-10 text-sm text-black/45 dark:border-white/10 dark:text-white/45">
          {t('connections.noConnectionsYet')}
        </p>
      )}

      <TradovateFeeExamplePicker
        open={syncAllFeeExampleOpen}
        onOpenChange={setSyncAllFeeExampleOpen}
        onChoose={handleSyncAllFeeExampleChoose}
        onDismiss={handleSyncAllFeeExampleDismiss}
      />

      {(data?.standaloneAccounts.length ?? 0) > 0 && (
        <section className="space-y-2">
          <div>
            <h2 className="text-xl font-normal tracking-tight md:text-2xl">
              {t('connections.sections.standalone')}
            </h2>
            <p className="mt-1 text-sm text-black/55 dark:text-white/55">
              {t('connections.standaloneHint')}
            </p>
          </div>
          <AccountTradeList
            accounts={data!.standaloneAccounts}
            locale={locale}
            density="standalone"
          />
        </section>
      )}
    </div>
  )
}
