import 'server-only'
import { connectionEventProperties, type ConnectionPlatform } from './connection-event-properties'
import { type ConnectionErrorCode, type ConnectionStep } from './connection-errors'
import { capturePostHogEvent } from './posthog-server'

export async function captureServerConnection(
  userId: string,
  platform: ConnectionPlatform,
  step: ConnectionStep,
  context?: Parameters<typeof connectionEventProperties>[2],
  code?: ConnectionErrorCode,
) {
  try {
    await capturePostHogEvent({
      distinctId: userId,
      event: code ? 'connection_failed' : 'connection_created',
      properties: connectionEventProperties(platform, step, context, code),
    })
  } catch {
    console.warn(`[${platform}] Connection telemetry unavailable`)
  }
}
