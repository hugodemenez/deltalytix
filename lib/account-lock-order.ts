/**
 * Shared lock order for Account.number.
 *
 * JavaScript's default string comparison and PostgreSQL `ORDER BY number
 * COLLATE "C"` agree on UTF-8/ASCII byte order, which is what Tradovate and
 * other broker account numbers use. Mixing JS `.sort()` with a locale
 * collation can lock the same rows in opposite orders (e.g. "Z100" vs "a100")
 * and deadlock.
 */
export function compareAccountNumbersForLock(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function sortAccountNumbersForLock(
  numbers: readonly string[],
): string[] {
  return [...numbers].sort(compareAccountNumbersForLock)
}
