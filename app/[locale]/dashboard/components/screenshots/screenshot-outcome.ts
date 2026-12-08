import type { TradeOutcome } from '@/types/breakeven'

/** Badge + P&L colour classes per outcome, shared by tiles and the lightbox. */
export const OUTCOME_BADGE_CLASSES: Record<TradeOutcome, string> = {
  win: 'border-transparent bg-green-100 text-green-800 dark:bg-green-500/20 dark:text-green-300',
  loss: 'border-transparent bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300',
  breakeven:
    'border-transparent bg-muted text-muted-foreground dark:bg-muted dark:text-muted-foreground',
}

export const OUTCOME_PNL_CLASSES: Record<TradeOutcome, string> = {
  win: 'text-green-600 dark:text-green-400',
  loss: 'text-red-600 dark:text-red-400',
  breakeven: 'text-muted-foreground',
}

export function outcomeLabelKey(outcome: TradeOutcome) {
  return `dashboard.screenshots.outcome.${outcome}` as const
}

export function formatNetPnl(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: 'exceptZero',
  }).format(value)
}
