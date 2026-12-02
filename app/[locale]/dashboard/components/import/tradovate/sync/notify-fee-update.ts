'use client'

import { toast } from 'sonner'
import type { useI18n } from '@/locales/client'

export type TradovateFeeUpdateResult = {
  success: boolean
  error?: string
  updatedCommissions?: number
  alreadyCorrect?: number
  keptCurrentFees?: number
  recomputeError?: string
}

export function notifyTradovateFeeConfigResult(
  t: ReturnType<typeof useI18n>,
  result: Pick<TradovateFeeUpdateResult, 'keptCurrentFees' | 'recomputeError'>,
  options?: { showSuccess?: boolean },
) {
  const showSuccess = options?.showSuccess !== false
  if (result.recomputeError) {
    toast.error(t('tradovateSync.multiAccount.feeRecomputeError'))
  } else if (showSuccess) {
    toast.success(t('tradovateSync.multiAccount.feeConfigUpdated'))
  }

  const kept = result.keptCurrentFees ?? 0
  if (kept === 1) {
    toast.message(t('tradovateSync.multiAccount.olderTradeKeepsCurrentFees'))
  } else if (kept > 1) {
    toast.message(
      t('tradovateSync.multiAccount.olderTradesKeepCurrentFees', { count: kept }),
    )
  }
}
