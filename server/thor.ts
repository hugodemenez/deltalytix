'use server'

import { createClient, getUserId } from './auth'
import { classifyConnectionError, ConnectionError, type ConnectionErrorCode } from '@/lib/connection-errors'
import { captureServerConnection } from '@/lib/connection-analytics-server'
import { encryptConnectionToken, hasConnectionTokenEncryptionKey } from '@/lib/connection-token-crypto'
import { invalidateConnectionsPageCache } from '@/app/[locale]/dashboard/connections/data'
import { revalidatePath } from 'next/cache'
import crypto from 'crypto'
import { prisma } from '@/lib/prisma'

export async function generateThorToken(): Promise<{ token?: string; error?: ConnectionErrorCode }> {
  let authUserId: string
  try {
    authUserId = await getUserId()
  } catch (error) {
    const failure = classifyConnectionError(error)
    const code = failure.code === 'UNKNOWN' ? 'USER_NOT_AUTHENTICATED' : failure.code
    console.warn(`[THOR] Token setup failed errorCode=${code} upstreamCode=${failure.upstreamCode}`)
    return { error: code }
  }

  const context = { environment: 'live' }
  try {
    if (!hasConnectionTokenEncryptionKey()) {
      throw new ConnectionError('MISSING_APP_CONFIG', 'ENCRYPTION_KEY_MISSING')
    }

    const token = crypto.randomBytes(32).toString('hex')
    const encryptedToken = encryptConnectionToken(token)
    const lastSyncedAt = new Date()
    const userId = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { auth_user_id: authUserId },
        data: { thorToken: token },
        select: { id: true },
      })
      const key = { userId: user.id, service: 'thor', externalId: 'default' }
      const fields = { token: encryptedToken, lastSyncedAt, environment: context.environment }
      await tx.connection.upsert({
        where: { userId_service_externalId: key },
        update: fields,
        create: { ...key, ...fields },
      })
      return user.id
    })

    await invalidateConnectionsPageCache(userId)
    revalidatePath('/dashboard')
    revalidatePath('/dashboard/connections')
    await captureServerConnection(authUserId, 'thor', 'storage', context)
    return { token }
  } catch (error) {
    const failure = classifyConnectionError(error, 'storage')
    console.warn(`[THOR] Token setup failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    await captureServerConnection(authUserId, 'thor', 'storage', context, failure.code)
    return { error: failure.code }
  }
}

export async function getThorToken() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()

  if (authError || !user) {
    throw new Error('Unauthorized')
  }

  try {
    const userData = await prisma.user.findUnique({
      where: {
        auth_user_id: user.id
      },
      select: {
        thorToken: true
      }
    })

    return { token: userData?.thorToken }
  } catch (error) {
    console.error('Failed to get Thor token:', error)
    return { error: 'Failed to get token' }
  }
} 