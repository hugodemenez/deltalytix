'use client'

import dynamic from 'next/dynamic'
import { useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { captureConnectionCsvFallbackClicked } from '@/lib/connection-analytics'
import type { ConnectionErrorCode } from '@/lib/connection-errors'
import type { ConnectionPlatform } from '@/lib/connection-event-properties'
import { connectionCsvFallbacks } from '@/lib/import/connection-csv-fallback'
import { useI18n } from '@/locales/client'

const ImportButton = dynamic(() => import('../import-button'))

export function ConnectionCsvFallback({
  platform,
  code,
  message,
}: {
  platform: ConnectionPlatform
  code: ConnectionErrorCode
  message?: string
}) {
  const t = useI18n() as (key: string) => string
  const [open, setOpen] = useState(false)
  const { importer, instructions } = connectionCsvFallbacks[platform]
  const isRithmic = platform === 'rithmic-protocol' || platform === 'rithmic'
  const rithmicHint = isRithmic && (code === 'BROKER_PERMISSION_DENIED' || code === 'INVALID_CREDENTIALS')

  return (
    <>
      <Alert className="space-y-3 rounded-sm">
        <AlertTitle>{message ?? t(`connectionFallback.errors.${code}`)}</AlertTitle>
        <AlertDescription className="space-y-2">
          {rithmicHint && <p>{t('connectionFallback.rithmicCredentials')}</p>}
          <ul className="list-disc space-y-1 pl-4">
            {instructions.map((key) => <li key={key}>{t(key)}</li>)}
          </ul>
        </AlertDescription>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            captureConnectionCsvFallbackClicked(platform, code)
            setOpen(true)
          }}
        >
          {t(importer === 'ibkr-pdf-import' ? 'connectionFallback.importStatement' : 'connectionFallback.importCsv')}
        </Button>
      </Alert>
      {open && <ImportButton open={open} onOpenChange={setOpen} initialType={importer} hideTrigger />}
    </>
  )
}
