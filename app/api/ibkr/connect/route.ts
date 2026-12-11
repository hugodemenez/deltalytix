import { NextRequest, NextResponse } from 'next/server'
import { connectIbkrFlexAccount } from '@/app/[locale]/dashboard/components/import/ibkr/sync/actions'
import { jsonError } from '@/lib/api/json-error'
import { classifyConnectionError } from '@/lib/connection-errors'
import { IbkrErrorCode } from '@/lib/ibkr-flex-errors'

/** Flex may take several polling requests to finish generating the report. */
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const input = typeof body?.input === 'string' ? body.input : ''

  try {
    const result = await connectIbkrFlexAccount(input)

    if (!result.success) {
      return jsonError({
        code: result.connectionCode === 'STORAGE_FAILED' ? 'internal_error' : 'bad_request',
        message: result.error ?? IbkrErrorCode.UNKNOWN,
        hint: 'Check the Flex Query settings or import a statement.',
        details: [
          { field: 'connection_code', message: result.connectionCode ?? 'UNKNOWN' },
          ...Object.entries(result.errorParams ?? {}).map(([field, value]) => ({ field, message: String(value) })),
        ],
        request,
      })
    }

    return NextResponse.json({
      success: true,
      accountId: result.accountId,
      stats: result.stats,
      savedCount: result.savedCount ?? 0,
      tradesCount: result.tradesCount ?? 0,
      message: result.error,
      connectionCode: result.connectionCode,
      errorParams: result.errorParams,
    })
  } catch (error) {
    const failure = classifyConnectionError(error)
    console.error(`IBKR connection failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    return jsonError({
      code: 'internal_error',
      message: IbkrErrorCode.UNKNOWN,
      hint: 'Try connecting again or import a statement.',
      request,
    })
  }
}
