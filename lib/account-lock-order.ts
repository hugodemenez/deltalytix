/**
 * Shared lock order for Account.number.
 *
 * Matches PostgreSQL `ORDER BY number COLLATE "C"` (UTF-8 byte order).
 * JavaScript UTF-16 comparison disagrees for some Unicode names
 * (e.g. "😀" vs "Ａ"), which can deadlock a multi-account import with
 * a disconnect or relink.
 */
const utf8 = new TextEncoder()

export function compareAccountNumbersForLock(a: string, b: string): number {
  const left = utf8.encode(a)
  const right = utf8.encode(b)
  const len = Math.min(left.length, right.length)
  for (let i = 0; i < len; i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!
  }
  return left.length - right.length
}

export function sortAccountNumbersForLock(
  numbers: readonly string[],
): string[] {
  return [...numbers].sort(compareAccountNumbersForLock)
}
