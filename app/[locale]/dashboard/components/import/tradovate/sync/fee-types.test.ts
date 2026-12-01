import { describe, expect, it } from 'vitest'
import {
  ALL_INCLUDED_FEE_TYPES,
  DEFAULT_INCLUDED_FEE_TYPES,
  TRADOVATE_FEE_EXAMPLE,
  TRADOVATE_FEE_EXAMPLE_FILL,
  TRADOVATE_FEE_TYPE_KEYS,
  fillFeeCoversIncludedTypes,
  getTotalFeeFromFillFee,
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

