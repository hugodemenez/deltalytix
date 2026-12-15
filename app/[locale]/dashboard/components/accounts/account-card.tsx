'use client'

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { cn } from "@/lib/utils"
import { useCurrentLocale, useI18n } from "@/locales/client"
import { formatDailyLoss } from "@/lib/daily-loss"
import { TradeProgressChart } from "./trade-progress-chart"
import { Account } from "@/context/data-provider"
import { WidgetSize } from '../../types/dashboard'
import { Loader2 } from "lucide-react"

interface AccountCardProps {
  account: Account
  onClick?: () => void
  size?: WidgetSize
  layout?: 'default' | 'carousel'
  rithmicBalance?: number | null
  rithmicBalanceLoading?: boolean
  showRithmicBalance?: boolean
}

export function AccountCard({
  account,
  onClick,
  size = 'large',
  layout = 'default',
  rithmicBalance = null,
  rithmicBalanceLoading = false,
  showRithmicBalance = false,
}: AccountCardProps) {
  const t = useI18n()
  const dailyLoss = formatDailyLoss(account, useCurrentLocale())
  
  // Extract metrics from account (computed server-side)
  const metrics = account.metrics
  const isConfigured = metrics?.isConfigured ?? false
  const currentBalance = metrics?.currentBalance ?? account.startingBalance ?? 0
  const remainingToTarget = metrics?.remainingToTarget ?? 0
  const progress = metrics?.progress ?? 0
  const drawdownProgress = metrics?.drawdownProgress ?? 0
  const remainingLoss = metrics?.remainingLoss ?? 0

  const isCarouselLayout = layout === 'carousel'
  const showChart = size === 'large' || size === 'extra-large'
  const accountLabel = account.propfirm
    ? `${account.propfirm} (${account.number})`
    : account.number || t('propFirm.card.unnamedAccount')

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onClick) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onClick()
    }
  }

  return (
    <Card
      className={cn(
        "flex flex-col cursor-pointer hover:border-primary/50 transition-colors shadow-xs hover:shadow-md",
        isCarouselLayout
          ? "h-full w-full max-w-full min-h-0"
          : size === 'small' || size === 'small-long'
            ? "w-72"
            : "w-96"
      )}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? t("accounts.card.openAccount", { accountName: accountLabel }) : undefined}
      onClick={onClick}
      onKeyDown={handleKeyDown}
    >
      <CardHeader className={cn(
        "flex-none pb-2",
        size === 'small' || size === 'small-long' ? "p-2" : "p-3"
      )}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0 w-full">
            <div className="truncate w-full">
              <CardTitle className={cn(
                "truncate flex items-center gap-2 w-full",
                size === 'small' || size === 'small-long' ? "text-xs" : "text-sm"
              )}>

                <div className="flex w-full justify-between min-w-0">
                  <span className="truncate">{account.propfirm || t('propFirm.card.unnamedAccount')}</span>
                  {
                    account.nextPaymentDate && (
                      <div className={cn(
                        "self-center ml-2 shrink-0",
                        size === 'small' || size === 'small-long' ? "text-xs" : "text-xs",
                        Math.floor((new Date(account.nextPaymentDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)) < 5 ? 'text-red-500 blink' : 'text-muted-foreground'
                      )}>
                        {Math.floor((new Date(account.nextPaymentDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))}
                        {t('propFirm.card.daysBeforeNextPayment')}
                      </div>
                    )
                  }
                </div>
              </CardTitle>
              <p className={cn(
                "text-muted-foreground truncate",
                size === 'small' || size === 'small-long' ? "text-xs" : "text-xs"
              )}>
                {account.number}
              </p>
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className={cn(
        "flex-1 pt-0",
        isCarouselLayout
          ? "flex min-h-0 flex-col overflow-hidden p-3"
          : size === 'small' || size === 'small-long'
            ? "p-2 space-y-1.5"
            : "p-3 space-y-2"
      )}>
        <div className="flex justify-between items-baseline">
          <span className={cn(
            "text-muted-foreground",
            size === 'small' || size === 'small-long' ? "text-xs" : "text-sm"
          )}>{t('propFirm.card.balance')}</span>
          <span className={cn(
            "font-semibold truncate ml-2",
            size === 'small' || size === 'small-long' ? "text-sm" : "text-base"
          )}>${currentBalance.toFixed(2)}</span>
        </div>
        {dailyLoss && (
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{t('propFirm.configurator.fields.dailyLoss')}</span>
            <span className="text-right font-medium">{dailyLoss}</span>
          </div>
        )}
        {showRithmicBalance && (
          <div className="flex justify-between items-baseline">
            <span className={cn(
              "text-muted-foreground",
              size === 'small' || size === 'small-long' ? "text-xs" : "text-xs"
            )}>{t('propFirm.card.rithmicBalance')}</span>
            {rithmicBalanceLoading ? (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('propFirm.card.rithmicBalanceLoading')}
              </span>
            ) : rithmicBalance != null ? (
              <span className={cn(
                "font-medium truncate ml-2",
                size === 'small' || size === 'small-long' ? "text-xs" : "text-sm"
              )}>{Number.isFinite(rithmicBalance) ? `$${rithmicBalance.toFixed(2)}` : "—"}</span>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </div>
        )}
        {isConfigured ? (
          <div className={cn(
            isCarouselLayout
              ? "flex min-h-0 flex-1 flex-col gap-2"
              : size === 'small' || size === 'small-long'
                ? "space-y-1.5"
                : "space-y-2"
          )}>
            {/* Trade Progress Chart - only show for larger sizes */}
            {showChart && account.payouts && (
              <TradeProgressChart
                account={account}
                fillHeight={isCarouselLayout}
              />
            )}

            {/* Profit Target Section */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">{t('propFirm.card.remainingToTarget')}</span>
                <span>${remainingToTarget.toFixed(2)}</span>
              </div>
              <Progress
                value={progress}
                className={cn(
                  size === 'small' || size === 'small-long' ? "h-1" : "h-1.5"
                )}
                indicatorClassName={cn(
                  "transition-colors duration-300",
                  "bg-[hsl(var(--chart-6))]",
                  progress <= 20 ? "opacity-20" :
                    progress <= 40 ? "opacity-40" :
                      progress <= 60 ? "opacity-60" :
                        progress <= 80 ? "opacity-80" :
                          "opacity-100"
                )}
              />
            </div>

            {/* Drawdown Section */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">{t('propFirm.card.drawdown')}</span>
                <span className={cn(
                  "font-medium",
                  remainingLoss > account.drawdownThreshold * 0.5 ? "text-success" :
                    remainingLoss > account.drawdownThreshold * 0.2 ? "text-warning" : "text-destructive"
                )}>
                  {remainingLoss > 0
                    ? t('propFirm.card.remainingLoss', { amount: remainingLoss.toFixed(2) })
                    : t('propFirm.card.drawdownBreached')}
                </span>
              </div>
              <Progress
                value={drawdownProgress}
                className={cn(
                  size === 'small' || size === 'small-long' ? "h-1" : "h-1.5"
                )}
                indicatorClassName={cn(
                  "transition-colors duration-300",
                  "bg-destructive",
                  drawdownProgress <= 20 ? "opacity-20" :
                    drawdownProgress <= 40 ? "opacity-40" :
                      drawdownProgress <= 60 ? "opacity-60" :
                        drawdownProgress <= 80 ? "opacity-80" :
                          "opacity-100"
                )}
              />
            </div>

            {/* Consistency Section - only show for larger sizes */}
            {metrics && (size === 'large' || size === 'extra-large') && (
              <div className="space-y-1 pt-2 border-t">
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">{t('propFirm.card.consistency')}</span>
                  <span className={cn(
                    "font-medium",
                    !metrics.hasProfitableData ? "text-muted-foreground italic" :
                      (metrics.isConsistent || account.consistencyPercentage === 100) ? "text-success" : "text-destructive"
                  )}>
                    {!metrics.hasProfitableData ? t('propFirm.status.unprofitable') :
                      (metrics.isConsistent || account.consistencyPercentage === 100) ? t('propFirm.status.consistent') : t('propFirm.status.inconsistent')}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{t('propFirm.card.maxAllowedDailyProfit')}</span>
                  <span>${metrics.maxAllowedDailyProfit?.toFixed(2) || '-'}</span>
                </div>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{t('propFirm.card.highestDailyProfit')}</span>
                  <span>${metrics.highestProfitDay?.toFixed(2) || '-'}</span>
                </div>
                
                {/* Trading Days Section */}
                {metrics && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{t('propFirm.card.tradingDays')}</span>
                    <span className={cn(
                      "font-medium",
                      metrics.validTradingDays === metrics.totalTradingDays ? "text-success" : "text-warning"
                    )}>
                      {metrics.validTradingDays}/{metrics.totalTradingDays}
                      {account.minPnlToCountAsDay && account.minPnlToCountAsDay > 0 && (
                        <span className="ml-1 text-xs opacity-75">
                          (≥${account.minPnlToCountAsDay})
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className={cn(
            "text-muted-foreground text-center pt-2",
            size === 'small' || size === 'small-long' ? "text-xs" : "text-sm"
          )}>
            {t('propFirm.card.needsConfiguration')}
          </p>
        )}
      </CardContent>
    </Card>
  )
} 