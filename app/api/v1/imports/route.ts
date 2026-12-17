import { NextRequest, NextResponse } from "next/server"
import { authenticateApiRequest } from "@/lib/api/auth"
import { apiError } from "@/lib/api/errors"
import { aiNormalizeTrades } from "@/lib/api/ai-import"
import { withPublicApiRequestLog } from "@/lib/api/with-request-log"
import {
  getPlatformParser,
  SUPPORTED_IMPORT_PLATFORMS,
} from "@/lib/import-parsers"
import { parseTabularFile } from "@/lib/import-parsers/parse-file"
import { capturePostHogEvent } from "@/lib/posthog-server"
import { asFileImportPlatform, fileImportEventProperties } from "@/lib/import/file-import-events"
import { saveTradesCore } from "@/lib/trades/save-trades-core"
import type { Trade } from "@/prisma/generated/prisma/client"

export const maxDuration = 60

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
/** AI import costs one model call per 50 rows; keep it inside maxDuration. */
const MAX_AI_IMPORT_ROWS = 500

async function postHandler(request: NextRequest) {
  const auth = await authenticateApiRequest(request, ["imports:write"])
  if (!auth.ok) return auth.response

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return apiError(400, "invalid_multipart", "Expected multipart/form-data body")
  }

  const file = form.get("file")
  const type = String(form.get("type") || "")
  const accountNumber = String(form.get("accountNumber") || "")

  if (!(file instanceof File)) {
    return apiError(400, "validation_error", "file is required")
  }
  if (!accountNumber) {
    return apiError(400, "validation_error", "accountNumber is required")
  }
  if (!type) {
    return apiError(400, "validation_error", "type is required")
  }

  const parser = getPlatformParser(type)
  const platform = type === "ai" ? "csv-ai" : parser ? asFileImportPlatform(type) : undefined
  const recordImport = async (
    event: "import_started" | "import_failed" | "import_completed",
    details?: Parameters<typeof fileImportEventProperties>[1],
  ) => {
    if (!platform) return
    await capturePostHogEvent({
      distinctId: auth.auth.userId,
      event,
      properties: fileImportEventProperties(platform, details),
    })
  }
  await recordImport("import_started")

  const filename = file.name || "upload.csv"
  const lower = filename.toLowerCase()
  if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx") && !lower.endsWith(".xls")) {
    await recordImport("import_failed", { step: "parse", code: "PARSE_FAILED" })
    return apiError(400, "validation_error", "file must be .csv or .xlsx")
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    await recordImport("import_failed", { step: "parse", code: "PARSE_FAILED" })
    return apiError(
      400,
      "validation_error",
      `file must be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`,
    )
  }

  let parsed
  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    parsed = await parseTabularFile(buffer, filename)
  } catch (error) {
    await recordImport("import_failed", { step: "parse", code: "PARSE_FAILED" })
    return apiError(
      400,
      "parse_error",
      "Failed to parse uploaded file",
      error instanceof Error ? error.message : String(error),
    )
  }

  let trades: Trade[] = []

  if (type === "ai") {
    if (parsed.objects.length > MAX_AI_IMPORT_ROWS) {
      await recordImport("import_failed", { step: "mapping", code: "MAPPING_FAILED" })
      return apiError(
        400,
        "validation_error",
        `AI import accepts at most ${MAX_AI_IMPORT_ROWS} rows per file; split the file or use a platform type`,
      )
    }
    try {
      trades = await aiNormalizeTrades({
        headers: parsed.headers,
        objects: parsed.objects,
        accountNumber,
      })
    } catch (error) {
      await recordImport("import_failed", { step: "mapping", code: "MAPPING_FAILED" })
      return apiError(
        502,
        "ai_import_failed",
        "AI import failed to normalize trades",
        error instanceof Error ? error.message : String(error),
      )
    }
  } else {
    if (!parser) {
      return apiError(
        422,
        "unsupported_platform",
        `Import type "${type}" is not supported`,
        { supported: ["ai", ...SUPPORTED_IMPORT_PLATFORMS] },
      )
    }
    try {
      trades = parser(parsed.headers, parsed.rows, accountNumber).map((trade) => ({
        ...trade,
        accountNumber: trade.accountNumber || accountNumber,
        userId: auth.auth.userId,
      }))
    } catch (error) {
      await recordImport("import_failed", { step: "mapping", code: "MAPPING_FAILED" })
      return apiError(
        400,
        "parse_error",
        `Failed to read the file as a ${type} export`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  if (trades.length === 0) {
    await recordImport("import_failed", { step: "mapping", code: "NO_TRADES" })
    return NextResponse.json({
      imported: 0,
      duplicates: 0,
      total: 0,
      accountNumber,
    })
  }

  const result = await saveTradesCore(trades, { userId: auth.auth.userId, fileImportPlatform: platform })
  if (result.error === "DATABASE_ERROR") {
    await recordImport("import_failed", { step: "save", code: "STORAGE_FAILED" })
    return apiError(500, "database_error", "Failed to save imported trades", result.details)
  }
  if (result.error === "INVALID_DATA") {
    await recordImport("import_failed", { step: "save", code: "NO_TRADES" })
    return apiError(400, "validation_error", "Imported trades have invalid data", result.details)
  }

  const imported = result.numberOfTradesAdded
  await recordImport("import_completed", { tradeCount: imported })
  const total = trades.length
  return NextResponse.json({
    imported,
    duplicates: total - imported,
    total,
    accountNumber,
  })
}

export const POST = withPublicApiRequestLog(postHandler)
