import { PLANS_WINDOW_MS } from "@/lib/black-friday-promo";
import { isBlackFridayStripPath } from "@/lib/black-friday-strip-path";
import { LOCALES } from "@/lib/locales";

/**
 * Inline boot script for the landing layout. It reads the clock only in the
 * browser, before first paint, so prerender stays clock-free and the fixed
 * header can reserve --promo-banner-height without a layout jump.
 */
export const BLACK_FRIDAY_STRIP_BOOT_SCRIPT = `(function(){
  try {
    var path = location.pathname || "/";
    var locales = ${JSON.stringify([...LOCALES])};
    for (var i = 0; i < locales.length; i++) {
      var prefix = "/" + locales[i];
      if (path === prefix || path.indexOf(prefix + "/") === 0) {
        path = path.slice(prefix.length) || "/";
        break;
      }
    }
    if (path.length > 1 && path.charAt(path.length - 1) === "/") {
      path = path.slice(0, -1);
    }
    if (path !== "/" && path !== "/trading-journal/futures") return;
    var now = Date.now();
    if (now < ${PLANS_WINDOW_MS.startMs} || now >= ${PLANS_WINDOW_MS.endExclusiveMs}) return;
    document.documentElement.setAttribute("data-bf-strip", "1");
  } catch (e) {}
})();`;

/** Test helper: the boot script's window must match getBlackFridayDisplay. */
export const BLACK_FRIDAY_STRIP_BOOT_WINDOW_MS = {
  startMs: PLANS_WINDOW_MS.startMs,
  endExclusiveMs: PLANS_WINDOW_MS.endExclusiveMs,
} as const;

export function bootScriptRecognizesPath(pathname: string): boolean {
  return isBlackFridayStripPath(pathname);
}
