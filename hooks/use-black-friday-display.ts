"use client";

import { useLayoutEffect, useState } from "react";
import {
  getBlackFridayDisplay,
  nextBlackFridayBoundary,
  type BlackFridayDisplay,
} from "@/lib/black-friday-promo";

/** Browsers clamp setTimeout to 2^31-1 ms. Recheck if the boundary is further out. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Active Black Friday offer, evaluated on the client so prerender never
 * reads the clock. useLayoutEffect applies it before paint to avoid a
 * layout jump on the landing strip. Re-reads at the next Paris boundary
 * and when the tab is shown again, so the offer can appear or leave
 * without a redeploy.
 */
export function useBlackFridayDisplay(): BlackFridayDisplay | null | undefined {
  // undefined = not yet evaluated on the client; null = evaluated, no offer.
  const [display, setDisplay] = useState<BlackFridayDisplay | null | undefined>(
    undefined,
  );

  useLayoutEffect(() => {
    let timer = 0;

    const apply = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setDisplay(getBlackFridayDisplay(now) ?? null);
      const next = nextBlackFridayBoundary(now);
      if (!next) return;
      const delay = Math.min(
        Math.max(next.getTime() - now.getTime(), 0),
        MAX_TIMEOUT_MS,
      );
      timer = window.setTimeout(apply, delay);
    };

    apply();

    const onVisible = () => {
      if (document.visibilityState === "visible") apply();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return display;
}
