import posthog from 'posthog-js'
import { connectionEventProperties, type ConnectionPlatform } from './connection-event-properties'
import type { ConnectionErrorCode, ConnectionStep } from './connection-errors'
import { fileImportEventProperties, type FileImportPlatform, type FileImportError, type FileImportStep } from './import/file-import-events'

function canCapture() {
  if (!process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN) return false
  if (typeof window === 'undefined') return false
  return posthog.is_capturing()
}

export function captureConnectionAddClicked(service: ConnectionPlatform) {
  if (!canCapture()) return
  posthog.capture('connection_add_clicked', { service, platform: service, source: 'connections_page' })
}

export function captureConnectionCreated(
  platform: ConnectionPlatform,
  step: ConnectionStep,
  context?: Parameters<typeof connectionEventProperties>[2],
) {
  if (!canCapture()) return
  posthog.capture('connection_created', connectionEventProperties(platform, step, context))
}

export function captureConnectionFailed(
  platform: ConnectionPlatform,
  step: ConnectionStep,
  code: ConnectionErrorCode,
  context?: Parameters<typeof connectionEventProperties>[2],
) {
  if (!canCapture()) return
  posthog.capture('connection_failed', connectionEventProperties(platform, step, context, code))
}

export function captureConnectionCsvFallbackClicked(platform: ConnectionPlatform, code: ConnectionErrorCode) {
  if (!canCapture()) return
  posthog.capture('connection_csv_fallback_clicked', { platform, error_code: code })
}

export function captureImportStarted(platform: FileImportPlatform) {
  if (!canCapture()) return
  posthog.capture('import_started', fileImportEventProperties(platform))
}

export function captureImportCompleted(platform: FileImportPlatform, tradeCount: number) {
  if (!canCapture()) return
  posthog.capture('import_completed', fileImportEventProperties(platform, { tradeCount }))
}

export function captureImportFailed(platform: FileImportPlatform, step: FileImportStep, code: FileImportError) {
  if (!canCapture()) return
  posthog.capture('import_failed', fileImportEventProperties(platform, { step, code }))
}
