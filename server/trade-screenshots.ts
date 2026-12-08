'use server'

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/prisma/generated/prisma/client'
import {
  freePlanEntryDateCutoff,
  INLINE_SCREENSHOT_DATA_URL_PATTERN,
  MAX_SCREENSHOT_DATA_URL_BYTES,
  MAX_TRADE_SCREENSHOTS,
  toTradeScreenshotTrade,
  type TradeScreenshotSourceRow,
  type TradeScreenshotsResult,
} from '@/lib/trade-screenshots'
import { getUserId } from './auth'
import { getSubscriptionDetails } from './subscription'

const MAX_SCREENSHOT_URL_LENGTH = 2048

/** Lists the signed-in user's screenshots within their plan's trade window. */
export async function getTradeScreenshotsAction(): Promise<TradeScreenshotsResult> {
  const userId = await getUserId()
  const subscription = await getSubscriptionDetails()
  const cutoff = subscription?.isActive ? null : freePlanEntryDateCutoff()

  // Use the images array when present, preserving its slot indices. Legacy
  // columns apply only to empty or NULL arrays. Inline data stays in PostgreSQL.
  // The nested CASE keeps oversized payloads out of regex validation and hashing.
  const rows = await prisma.$queryRaw<TradeScreenshotSourceRow[]>(Prisma.sql`
    SELECT
      t."id", t."groupId", t."instrument", t."entryDate", t."timeInPosition",
      t."pnl", t."commission", t."quantity", t."side", t."accountNumber",
      t."accountId", listed.screenshots
    FROM "public"."Trade" AS t
    JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'slot', candidate.slot,
        'source', CASE WHEN NOT candidate.is_inline THEN candidate.value END,
        'revision', CASE
          WHEN candidate.is_inline AND octet_length(candidate.value) <= ${MAX_SCREENSHOT_DATA_URL_BYTES}
          THEN CASE WHEN candidate.value COLLATE "C" ~* ${INLINE_SCREENSHOT_DATA_URL_PATTERN}
            THEN md5(candidate.value)
          END
        END
      ) ORDER BY candidate.position) AS screenshots
      FROM (
        SELECT slots.*, kind.is_inline
        FROM (
          SELECT 'a' || (image.position - 1) AS slot, image.value, image.position
          FROM unnest(t."images") WITH ORDINALITY AS image(value, position)
          UNION ALL
          SELECT legacy.slot, legacy.value, legacy.position
          FROM (VALUES ('l1', t."imageBase64", 1), ('l2', t."imageBase64Second", 2))
            AS legacy(slot, value, position)
          WHERE COALESCE(cardinality(t."images"), 0) = 0
        ) AS slots
        CROSS JOIN LATERAL (
          SELECT lower(substr(slots.value, 1, 5) COLLATE "C") = 'data:' AS is_inline
        ) AS kind
        WHERE slots.value <> ''
          AND CASE WHEN kind.is_inline THEN slots.position <= 1000
            ELSE char_length(slots.value) <= ${MAX_SCREENSHOT_URL_LENGTH}
          END
        ORDER BY slots.position
        LIMIT ${MAX_TRADE_SCREENSHOTS}
      ) AS candidate
    ) AS listed ON listed.screenshots IS NOT NULL
    WHERE t."userId" = ${userId}
      AND (cardinality(t."images") > 0 OR t."imageBase64" IS NOT NULL OR t."imageBase64Second" IS NOT NULL)
      ${cutoff ? Prisma.sql`AND t."entryDate" >= ${cutoff}` : Prisma.empty}
    ORDER BY t."entryDate" DESC
  `)

  const trades = rows.flatMap((row) => {
    const trade = toTradeScreenshotTrade(row)
    return trade ? [trade] : []
  })
  return { trades }
}
