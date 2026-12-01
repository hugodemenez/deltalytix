import { LOCALES } from "@/lib/locales";

/**
 * Landing and futures journal pages, with or without a locale prefix.
 * Pricing already shows the offer on the cards, so it is left out on purpose.
 */
export function isBlackFridayStripPath(pathname: string): boolean {
  let path = pathname || "/";
  for (const locale of LOCALES) {
    const prefix = `/${locale}`;
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length) || "/";
      break;
    }
  }
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path === "/" || path === "/trading-journal/futures";
}
