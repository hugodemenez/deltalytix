import { create } from "zustand"
import { persist, createJSONStorage } from "zustand/middleware"
import {
  DEFAULT_TRADE_GROUPING_CONFIG,
  normalizeTradeGroupingConfig,
  type TradeGroupingConfig,
  type TradeGroupingMode,
} from "@/types/trade-grouping"

type TradeGroupingStore = {
  config: TradeGroupingConfig
  setMode: (mode: TradeGroupingMode) => void
  setWindowSeconds: (windowSeconds: number) => void
  setRespectManualGroups: (respectManualGroups: boolean) => void
  setConfig: (config: Partial<TradeGroupingConfig>) => void
  reset: () => void
}

export const useTradeGroupingStore = create<TradeGroupingStore>()(
  persist(
    (set) => ({
      config: DEFAULT_TRADE_GROUPING_CONFIG,

      setMode: (mode) =>
        set((state) => ({
          config: normalizeTradeGroupingConfig({ ...state.config, mode }),
        })),

      setWindowSeconds: (windowSeconds) =>
        set((state) => ({
          config: normalizeTradeGroupingConfig({
            ...state.config,
            windowSeconds,
          }),
        })),

      setRespectManualGroups: (respectManualGroups) =>
        set((state) => ({
          config: normalizeTradeGroupingConfig({
            ...state.config,
            respectManualGroups,
          }),
        })),

      setConfig: (config) =>
        set((state) => ({
          config: normalizeTradeGroupingConfig({ ...state.config, ...config }),
        })),

      reset: () => set({ config: DEFAULT_TRADE_GROUPING_CONFIG }),
    }),
    {
      name: "deltalytix-trade-grouping-store",
      storage: createJSONStorage(() => localStorage),
      merge: (persistedState, currentState) => {
        const persisted = (
          persistedState as Partial<TradeGroupingStore> | undefined
        )?.config
        return {
          ...currentState,
          ...(persistedState as object),
          config: persisted
            ? normalizeTradeGroupingConfig(persisted)
            : currentState.config,
        }
      },
    },
  ),
)
