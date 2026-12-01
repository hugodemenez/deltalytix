import { describe, expect, it } from 'vitest'
import {
  ALL_INCLUDED_FEE_TYPES,
  DEFAULT_INCLUDED_FEE_TYPES,
  TRADOVATE_FEE_EXAMPLE,
  TRADOVATE_FEE_EXAMPLE_FILL,
  TRADOVATE_FEE_TYPE_KEYS,
  buildTradovateFeeBreakdown,
  commissionFromFeeBreakdown,
  fillFeeCoversIncludedTypes,
  getTotalFeeFromFillFee,
  mergeTradovateFeeBreakdowns,
  includedFeeTypesForDialog,
  includedFeeTypesForExampleChoice,
  isTradovateFeePreferenceUnset,
  resolveTradovateIncludedFeeTypes,
  tradovateFeePreferencesEqual,
  shouldPromptTradovateFeeExample,
  shouldShowTradovateFeeSettings,
  tradovateConnectionRowControls,
} from './fee-types'

describe('includedFeeTypesForExampleChoice', () => {
  it('maps commission-only to the default commission line', () => {
    expect(includedFeeTypesForExampleChoice('commission-only')).toEqual(
      DEFAULT_INCLUDED_FEE_TYPES
    )
    expect(includedFeeTypesForExampleChoice('commission-only').commission).toBe(
      true
    )
    for (const key of TRADOVATE_FEE_TYPE_KEYS) {
      if (key === 'commission') continue
      expect(includedFeeTypesForExampleChoice('commission-only')[key]).toBe(
        false
      )
    }
  })

  it('maps all-fees to every Tradovate fee line', () => {
    expect(includedFeeTypesForExampleChoice('all-fees')).toEqual(
      ALL_INCLUDED_FEE_TYPES
    )
    for (const key of TRADOVATE_FEE_TYPE_KEYS) {
      expect(includedFeeTypesForExampleChoice('all-fees')[key]).toBe(true)
    }
  })

  it('returns a copy so callers cannot mutate the shared default', () => {
    const commissionOnly = includedFeeTypesForExampleChoice('commission-only')
    commissionOnly.exchangeFee = true
    expect(DEFAULT_INCLUDED_FEE_TYPES.exchangeFee).toBe(false)
  })
})

describe('illustrative MNQ ×3 example totals', () => {
  it('commission-only is $2.34 and all-in is $5.70', () => {
    expect(
      getTotalFeeFromFillFee(
        TRADOVATE_FEE_EXAMPLE_FILL,
        includedFeeTypesForExampleChoice('commission-only')
      )
    ).toBeCloseTo(2.34, 2)
    expect(
      getTotalFeeFromFillFee(
        TRADOVATE_FEE_EXAMPLE_FILL,
        includedFeeTypesForExampleChoice('all-fees')
      )
    ).toBeCloseTo(5.7, 2)
    expect(TRADOVATE_FEE_EXAMPLE.instrument).toBe('MNQ')
    expect(TRADOVATE_FEE_EXAMPLE.quantity).toBe(3)
  })
})

describe('isTradovateFeePreferenceUnset', () => {
  it('treats null, undefined, and empty objects as unset', () => {
    expect(isTradovateFeePreferenceUnset(null)).toBe(true)
    expect(isTradovateFeePreferenceUnset(undefined)).toBe(true)
    expect(isTradovateFeePreferenceUnset({})).toBe(true)
  })

  it('treats an explicit commission-only save as set', () => {
    expect(isTradovateFeePreferenceUnset(DEFAULT_INCLUDED_FEE_TYPES)).toBe(
      false
    )
    expect(isTradovateFeePreferenceUnset(ALL_INCLUDED_FEE_TYPES)).toBe(false)
  })
})

describe('tradovate connection fee settings control', () => {
  it('is present on Tradovate rows and opens fee config', () => {
    expect(shouldShowTradovateFeeSettings('tradovate')).toBe(true)
    expect(tradovateConnectionRowControls('tradovate')).toEqual({
      showFeeSettings: true,
      feeSettingsOpens: 'fee-config',
    })
  })

  it('is absent on other brokers', () => {
    for (const service of ['rithmic', 'dxfeed', 'ibkr', 'ig', 'thor']) {
      expect(shouldShowTradovateFeeSettings(service)).toBe(false)
      expect(tradovateConnectionRowControls(service)).toEqual({
        showFeeSettings: false,
        feeSettingsOpens: null,
      })
    }
  })

  it('prompts the example picker only for Tradovate with unset fees', () => {
    expect(shouldPromptTradovateFeeExample('tradovate', null)).toBe(true)
    expect(
      shouldPromptTradovateFeeExample('tradovate', DEFAULT_INCLUDED_FEE_TYPES)
    ).toBe(false)
    expect(shouldPromptTradovateFeeExample('dxfeed', null)).toBe(false)
  })
})

describe('resolveTradovateIncludedFeeTypes', () => {
  it('normalizes an unset {} preference to commission-only', () => {
    expect(resolveTradovateIncludedFeeTypes({})).toEqual(DEFAULT_INCLUDED_FEE_TYPES)
    expect(
      getTotalFeeFromFillFee(TRADOVATE_FEE_EXAMPLE_FILL, {})
    ).toBeCloseTo(2.34, 2)
  })

  it('still writes zero when every fee type is explicitly disabled', () => {
    const allDisabled = Object.fromEntries(
      TRADOVATE_FEE_TYPE_KEYS.map((key) => [key, false])
    ) as typeof DEFAULT_INCLUDED_FEE_TYPES
    expect(isTradovateFeePreferenceUnset(allDisabled)).toBe(false)
    expect(resolveTradovateIncludedFeeTypes(allDisabled)).toEqual(allDisabled)
    expect(getTotalFeeFromFillFee(TRADOVATE_FEE_EXAMPLE_FILL, allDisabled)).toBe(0)
  })

  it('treats boolean true as every fee line', () => {
    expect(tradovateFeePreferencesEqual(true, ALL_INCLUDED_FEE_TYPES)).toBe(true)
    expect(
      getTotalFeeFromFillFee(TRADOVATE_FEE_EXAMPLE_FILL, true)
    ).toBeCloseTo(5.7, 2)
  })
})

describe('fillFeeCoversIncludedTypes', () => {
  it('rejects a fee row that omits a selected field', () => {
    expect(
      fillFeeCoversIncludedTypes(
        { commission: 0.39 },
        DEFAULT_INCLUDED_FEE_TYPES,
      )
    ).toBe(true)
    expect(
      fillFeeCoversIncludedTypes(
        { exchangeFee: 0.25 },
        DEFAULT_INCLUDED_FEE_TYPES,
      )
    ).toBe(false)
  })

  it('treats an explicit zero as authoritative', () => {
    expect(
      fillFeeCoversIncludedTypes({ commission: 0 }, DEFAULT_INCLUDED_FEE_TYPES)
    ).toBe(true)
    const allDisabled = Object.fromEntries(
      TRADOVATE_FEE_TYPE_KEYS.map((key) => [key, false])
    ) as typeof DEFAULT_INCLUDED_FEE_TYPES
    expect(fillFeeCoversIncludedTypes({}, allDisabled)).toBe(true)
  })
})

describe('includedFeeTypesForDialog', () => {
  it('does not turn on commission when only another fee line is stored', () => {
    const dialog = includedFeeTypesForDialog({ exchangeFee: true })
    expect(dialog.exchangeFee).toBe(true)
    expect(dialog.commission).toBe(false)
    expect(
      getTotalFeeFromFillFee(
        { commission: 0.39, exchangeFee: 0.25 },
        dialog,
      )
    ).toBeCloseTo(0.25, 2)
  })

  it('uses commission-only for an unset preference', () => {
    expect(includedFeeTypesForDialog({})).toEqual(DEFAULT_INCLUDED_FEE_TYPES)
  })
})


describe('buildTradovateFeeBreakdown', () => {
  it('sums both legs and scales by fill-pair quantity', () => {
    const breakdown = buildTradovateFeeBreakdown({
      buy: { commission: 0.78, exchangeFee: 0.5, clearingFee: 0.6, nfaFee: 0.02 },
      buyFillQty: 2,
      sell: { commission: 0.78, exchangeFee: 0.5, clearingFee: 0.6, nfaFee: 0.02 },
      sellFillQty: 2,
      pairQty: 1,
    })
    expect(breakdown).toEqual({
      commission: 0.78,
      exchangeFee: 0.5,
      clearingFee: 0.6,
      nfaFee: 0.02,
    })
  })

  it('keeps only fee lines present on both fills', () => {
    expect(
      buildTradovateFeeBreakdown({
        buy: { commission: 0.39, exchangeFee: 0.25 },
        buyFillQty: 1,
        sell: { commission: 0.39 },
        sellFillQty: 1,
        pairQty: 1,
      })
    ).toEqual({ commission: 0.78 })
  })

  it('rounds the selected total once, matching sync, even with unequal fill quantities', () => {
    const buy = { commission: 0.39, exchangeFee: 0.25, clearingFee: 0.2, nfaFee: 0.02 }
    const sell = { commission: 0.39, exchangeFee: 0.25, clearingFee: 0.2, nfaFee: 0.02 }
    const buyFillQty = 3
    const sellFillQty = 2
    const pairQty = 1
    const types = {
      commission: true,
      exchangeFee: true,
      clearingFee: true,
      nfaFee: true,
      brokerageFee: false,
      orderRoutingFee: false,
    }
    const breakdown = buildTradovateFeeBreakdown({
      buy,
      buyFillQty,
      sell,
      sellFillQty,
      pairQty,
    })
    const syncTotal = Number(
      (
        (getTotalFeeFromFillFee(buy, types) / buyFillQty) * pairQty +
        (getTotalFeeFromFillFee(sell, types) / sellFillQty) * pairQty
      ).toFixed(2)
    )
    expect(commissionFromFeeBreakdown(breakdown, types)).toBe(syncTotal)
  })

  it('returns null when neither fill has fee amounts', () => {
    expect(
      buildTradovateFeeBreakdown({
        buy: null,
        buyFillQty: 1,
        sell: {},
        sellFillQty: 1,
        pairQty: 1,
      })
    ).toBeNull()
  })
})

describe('commissionFromFeeBreakdown', () => {
  const full = {
    commission: 0.78,
    exchangeFee: 0.56,
    clearingFee: 0.5,
    nfaFee: 0.06,
    brokerageFee: 0,
    orderRoutingFee: 0,
  }

  it('sums all selected lines for all-fees', () => {
    expect(commissionFromFeeBreakdown(full, ALL_INCLUDED_FEE_TYPES)).toBe(1.9)
  })

  it('returns commission only when that is the selection', () => {
    expect(commissionFromFeeBreakdown(full, DEFAULT_INCLUDED_FEE_TYPES)).toBe(
      0.78
    )
  })

  it('returns null when a selected line is missing, instead of treating it as 0', () => {
    expect(
      commissionFromFeeBreakdown(
        { commission: 0.78, exchangeFee: 0.56 },
        ALL_INCLUDED_FEE_TYPES
      )
    ).toBeNull()
  })

  it('returns 0 when no fee types are selected and a breakdown is present', () => {
    const none = {
      commission: false,
      exchangeFee: false,
      clearingFee: false,
      nfaFee: false,
      brokerageFee: false,
      orderRoutingFee: false,
    }
    expect(commissionFromFeeBreakdown(full, none)).toBe(0)
    expect(commissionFromFeeBreakdown(null, none)).toBeNull()
    expect(
      commissionFromFeeBreakdown({ exchangeFee: 9 }, none),
    ).toBeNull()
  })
})

describe('mergeTradovateFeeBreakdowns', () => {
  it('never drops stored keys when the incoming fetch is partial', () => {
    expect(
      mergeTradovateFeeBreakdowns(
        { commission: 0.78, exchangeFee: 0.56, clearingFee: 0.5 },
        { commission: 0.78 }
      )
    ).toEqual({ commission: 0.78, exchangeFee: 0.56, clearingFee: 0.5 })
  })

  it('keeps the stored breakdown when the incoming sync has none', () => {
    expect(
      mergeTradovateFeeBreakdowns({ commission: 0.78 }, null)
    ).toEqual({ commission: 0.78 })
  })
})
