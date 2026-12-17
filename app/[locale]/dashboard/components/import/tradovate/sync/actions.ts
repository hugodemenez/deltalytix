'use server'

import { cookies } from 'next/headers'
import { classifyConnectionError, connectionHttpError, ConnectionError, type ConnectionStep } from '@/lib/connection-errors'
import { captureServerConnection } from '@/lib/connection-analytics-server'
import { createClient } from '@/server/auth'
import { saveTradesAction } from '@/server/database'
import type { Trade, TickDetails, Prisma } from '@/prisma/generated/prisma/client'
import crypto from 'crypto'
import { generateDeterministicTradeId } from '@/lib/trade-id-utils'
import {
  TRADOVATE_TRADE_TAG,
  tradovateFillPairKey,
  tradovateRoundTripFillIds,
  tradovateSideFromBuyFirst,
} from '@/lib/tradovate/identity'
import { getTickDetails } from '@/server/tick-details'
import { prisma } from '@/lib/prisma'
import { defaultDailySyncTime } from '@/lib/daily-sync-schedule'
import { upsertAccountsForNumbers } from '@/server/connections'
import { invalidateConnectionsPageCache } from '@/app/[locale]/dashboard/connections/data'

import { formatTimestamp, formatDateToTimestamp } from '@/lib/date-utils'
import { createTradeWithDefaults } from '@/lib/trade-factory'
import { getUserId } from '@/server/auth'
import { capturePostHogEvent } from '@/lib/posthog-server'
import {
  decryptConnectionToken,
  encryptConnectionToken,
  hasConnectionTokenEncryptionKey,
} from '@/lib/connection-token-crypto'
import { serverActor, trustedUserId, type TrustedActor } from "@/lib/api/server-actor"
import {
  type TradovateApiHosts,
  type TradovateEnvInput,
  TRADOVATE_OAUTH_AUTHORIZE_ORIGIN,
  hostsAfterAuthResponse,
  normalizeHostContext,
  normalizeTradovateEnvironment,
  parseTradovateApiHosts,
  tradovateTradingRestBaseUrl,
  withTradovateHost,
} from '@/lib/tradovate/api-hosts'
import { tradovateFetch } from '@/lib/tradovate/fetch'

export type { TradovateApiHosts }
export type { TradovateEnvironment } from '@/lib/tradovate/api-hosts'

// Helper function to format dates in the required format: 2025-06-05T08:38:40+00:00
function formatDateForAPI(date: Date): string {
  return formatDateToTimestamp(date)
}


// Helper function to format duration in a readable format (e.g., "1min 34sec")
function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}sec`
  }
  
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  
  if (remainingSeconds === 0) {
    return `${minutes}min`
  }
  
  return `${minutes}min ${remainingSeconds}sec`
}

// Environment variables for Tradovate OAuth
const TRADOVATE_CLIENT_ID = process.env.TRADOVATE_CLIENT_ID
const TRADOVATE_CLIENT_SECRET = process.env.TRADOVATE_CLIENT_SECRET
const TRADOVATE_REDIRECT_URI = process.env.TRADOVATE_REDIRECT_URI
const OAUTH_STATE_COOKIE_PREFIX = 'tradovate_oauth_state'

function oauthStateDigest(userId: string, state: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([userId, state])).digest('hex')
}

function tradovateConnectFailure(error: unknown, step: ConnectionStep, environment: TradovateEnvironment) {
  const failure = classifyConnectionError(error, step)
  logger.warn(`Connection failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode} step=${step} environment=${environment}`)
  return { error: failure.code, step }
}

// Debug mode configuration - enabled in development or when explicitly set
const DEBUG_MODE = process.env.NODE_ENV === 'development' || process.env.TRADOVATE_DEBUG === 'true'

// Logger utility for conditional logging
const logger = {
  debug: (message: string, data?: unknown) => {
    if (DEBUG_MODE) {
      console.log(`[TRADOVATE-DEBUG] ${message}`, data)
    }
  },
  info: (message: string, data?: unknown) => {
    console.log(`[TRADOVATE] ${message}`, data)
  },
  warn: (message: string, error?: unknown) => {
    console.warn(`[TRADOVATE] ${message}`, error)
  },
  error: (message: string, error?: unknown) => {
    console.error(`[TRADOVATE] ${message}`, error)
  }
}


type TradovateEnvironment = import('@/lib/tradovate/api-hosts').TradovateEnvironment

// OAuth authorization stays on the shared trader origin. REST/WebSocket API
// hosts come from auth-returned `apiHosts`, with the historical demo/live map
// as fallback when that object is omitted (errors, MFA, older sessions).
function getApiBaseUrl(environment: TradovateEnvInput = 'demo'): string {
  return tradovateTradingRestBaseUrl(environment)
}

function normalizeEnvironment(value: unknown): TradovateEnvironment {
  return normalizeTradovateEnvironment(value)
}

// The OAuth state is encoded as `${environment}.${randomHex}` so the environment
// chosen at initiation survives the redirect and is recoverable in the callback.
function encodeOAuthState(environment: TradovateEnvironment, nonce: string): string {
  return `${environment}.${nonce}`
}

function decodeEnvironmentFromState(state: string): TradovateEnvironment {
  const prefix = typeof state === 'string' ? state.split('.')[0] : undefined
  return normalizeEnvironment(prefix)
}

interface TradovateAccount {
  id: number
  name: string
  nickname: string
  accountType: string
  active: boolean
  clearingHouse: string
  riskCategoryId: number
  autoLiqProfileId: number
  marginCalculationType: string
  legalStatus: string
  nickname2?: string
}

interface TradovateTokenResponse {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  scope: string
  /** Present on current NT auth responses; optional on errors/MFA. */
  apiHosts?: unknown
  api_hosts?: unknown
}

interface TradovateOAuthResult {
  accessToken?: string
  refreshToken?: string
  expiresAt?: string
  error?: string
  step?: ConnectionStep
  authUrl?: string
  state?: string
  accountId?: string
  /** True when a Connection row was upserted even though OAuth setup failed. */
  connectionRegistered?: boolean
}

type TradovateAuthMe = {
  errorText?: string
  userId?: number
  name?: string
  fullName?: string
  email?: string
  organizationName?: string
}


// Tradovate Contract data structure
interface TradovateContract {
  id: number
  name: string
  symbol: string
  description?: string
}

// Tradovate Fill Fee data structure
interface TradovateFillFee {
  id: number
  clearingFee: number
  clearingCurrencyId: number
  exchangeFee: number
  exchangeCurrencyId: number
  nfaFee: number
  nfaCurrencyId: number
  brokerageFee: number
  brokerageCurrencyId: number
  commission: number
  commissionCurrencyId: number
  orderRoutingFee: number
  orderRoutingCurrencyId: number
}

// Tradovate Fill Pair data structure (from fillPair/list endpoint)
interface TradovateFillPair {
  id: number
  positionId: number
  buyFillId: number
  sellFillId: number
  qty: number
  buyPrice: number
  sellPrice: number
  active: boolean
}

interface TradovateFill {
  id: number
  orderId: number
  contractId: number
  timestamp: string
  qty: number
}

interface TradovateOrder {
  id: number
  accountId: number
}

// Combined fill data with details and commission
interface Fill {
  details: TradovateFill
  commission: number
  /** True when a broker fee record was found for this fill (amount may still be 0). */
  hasFeeRecord: boolean
}

import {
  DEFAULT_INCLUDED_FEE_TYPES,
  fillFeeCoversIncludedTypes,
  getTotalFeeFromFillFee,
  resolveTradovateIncludedFeeTypes,
  tradovateFeePreferencesEqual,
  type TradovateIncludedFeeTypes,
} from './fee-types'


interface TradovateTradesResult {
  processedTrades?: Trade[]
  savedCount?: number
  ordersCount?: number
  error?: string
}

// Helper function to fetch contract details
async function getContractById(accessToken: string, contractId: number, environment: TradovateEnvInput = 'demo'): Promise<TradovateContract | null> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const params = new URLSearchParams({ id: String(contractId) }).toString()
    const response = await tradovateFetch(`${apiBaseUrl}/v1/contract/item?${params}`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    if (!response.ok) {
      console.warn(`Failed to fetch contract ${contractId}:`, response.status, response.statusText)
      return null
    }
    
    return await response.json()
  } catch (error) {
    console.warn(`Error fetching contract ${contractId}:`, error)
    return null
  }
}

// Helper function to fetch multiple fill fees by IDs in batch with fallback
async function getFillFeesByIds(accessToken: string, fillIds: number[], environment: TradovateEnvInput = 'demo'): Promise<TradovateFillFee[]> {
  try {
    if (fillIds.length === 0) return []

    const apiBaseUrl = getApiBaseUrl(environment)
    const BATCH_SIZE = 5 // Limit batch size to 5 IDs at a time
    
    const fees: TradovateFillFee[] = []
    
    // Process in batches of 5 IDs
    for (let i = 0; i < fillIds.length; i += BATCH_SIZE) {
      const batch = fillIds.slice(i, i + BATCH_SIZE)
      
      try {
        // Use GET with comma-separated IDs as per Tradovate API docs
        const idsParam = batch.join(',')
        const response = await tradovateFetch(`${apiBaseUrl}/v1/fillFee/items?ids=${idsParam}`, {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Accept': 'application/json'
          }
        })
        
        if (response.ok) {
          const batchFees = await response.json()
          if (Array.isArray(batchFees)) {
            fees.push(...batchFees)
          }
        } else {
          logger.warn(`Batch fill fees request failed (${response.status}), falling back to individual requests for batch`)
          // Fallback to individual requests for this batch
          const batchPromises = batch.map(async (fillId) => {
            try {
              const fee = await getFillFeeById(accessToken, fillId, environment)
              return fee
            } catch (error) {
              logger.warn(`Failed to fetch fill fee ${fillId}:`, error)
              return null
            }
          })
          
          const batchResults = await Promise.all(batchPromises)
          fees.push(...batchResults.filter(fee => fee !== null) as TradovateFillFee[])
        }
      } catch (batchError) {
        logger.warn(`Batch fill fees request error, falling back to individual requests for batch:`, batchError)
        // Fallback to individual requests for this batch
        const batchPromises = batch.map(async (fillId) => {
          try {
            const fee = await getFillFeeById(accessToken, fillId, environment)
            return fee
          } catch (error) {
            logger.warn(`Failed to fetch fill fee ${fillId}:`, error)
            return null
          }
        })
        
        const batchResults = await Promise.all(batchPromises)
        fees.push(...batchResults.filter(fee => fee !== null) as TradovateFillFee[])
      }
      
      // Small delay between batches to respect rate limits
      if (i + BATCH_SIZE < fillIds.length) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    
    return fees
  } catch (error) {
    logger.warn(`Error fetching fill fees:`, error)
    return []
  }
}

// Helper function to fetch fill fees (kept for backward compatibility)
async function getFillFeeById(accessToken: string, fillId: number, environment: TradovateEnvInput = 'demo'): Promise<TradovateFillFee | null> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const params = new URLSearchParams({ id: String(fillId) }).toString()
    const response = await tradovateFetch(`${apiBaseUrl}/v1/fillFee/item?${params}`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    if (!response.ok) {
      logger.warn(`Failed to fetch fill fee ${fillId}:`, { status: response.status, statusText: response.statusText })
      return null
    }
    
    return await response.json()
  } catch (error) {
    logger.warn(`Error fetching fill fee ${fillId}:`, error)
    return null
  }
}

// Helper function to fetch fill pairs
async function getFillPairs(accessToken: string, environment: TradovateEnvInput = 'demo'): Promise<TradovateFillPair[]> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const response = await tradovateFetch(`${apiBaseUrl}/v1/fillPair/list`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    if (!response.ok) {
      console.warn(`Failed to fetch fill pairs:`, response.status, response.statusText)
      return []
    }
    
    const fillPairs = await response.json()
    return Array.isArray(fillPairs) ? fillPairs : []
  } catch (error) {
    console.warn(`Error fetching fill pairs:`, error)
    return []
  }
}

// Helper function to fetch multiple fills by IDs in batch with fallback
async function getFillsByIds(accessToken: string, fillIds: number[], environment: TradovateEnvInput = 'demo'): Promise<TradovateFill[]> {
  console.warn('getFillsByIds')
  try {
    if (fillIds.length === 0) return []

    const apiBaseUrl = getApiBaseUrl(environment)
    const BATCH_SIZE = 5 // Limit batch size to 5 IDs at a time
    
    const fills: TradovateFill[] = []
    
    // Process in batches of 5 IDs
    for (let i = 0; i < fillIds.length; i += BATCH_SIZE) {
      const batch = fillIds.slice(i, i + BATCH_SIZE)
      
      console.warn('batch', JSON.stringify(batch))
      try {
        // Use GET with comma-separated IDs as per Tradovate API docs
        const idsParam = batch.join(',')
        const response = await tradovateFetch(`${apiBaseUrl}/v1/fill/items?ids=${idsParam}`, {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Accept': 'application/json'
          }
        })
        
        if (response.ok) {
          const batchFills = await response.json()
          if (Array.isArray(batchFills)) {
            fills.push(...batchFills)
          }
        } else {
          logger.warn(`Batch fills request failed (${response.status}), falling back to individual requests for batch`)
          // Fallback to individual requests for this batch
          const batchPromises = batch.map(async (fillId) => {
            try {
              const fill = await getFillById(accessToken, fillId, environment)
              return fill
            } catch (error) {
              logger.warn(`Failed to fetch fill ${fillId}:`, error)
              return null
            }
          })
          
          const batchResults = await Promise.all(batchPromises)
          fills.push(...batchResults.filter(fill => fill !== null))
        }
      } catch (batchError) {
        logger.warn(`Batch fills request error, falling back to individual requests for batch:`, batchError)
        // Fallback to individual requests for this batch
        const batchPromises = batch.map(async (fillId) => {
          try {
            // This is going to spam API calls so we don't do it
            // const fill = await getFillById(accessToken, fillId)
            return null
          } catch (error) {
            logger.warn(`Failed to fetch fill ${fillId}:`, error)
            return null
          }
        })
        
        const batchResults = await Promise.all(batchPromises)
        fills.push(...batchResults.filter(fill => fill !== null))
      }
      
      // Small delay between batches to respect rate limits
      if (i + BATCH_SIZE < fillIds.length) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    
    return fills
  } catch (error) {
    logger.warn(`Error fetching fills:`, error)
    return []
  }
}

// Helper function to fetch individual fill details (kept for backward compatibility)
async function getFillById(accessToken: string, fillId: number, environment: TradovateEnvInput = 'demo'): Promise<TradovateFill | null> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const params = new URLSearchParams({ id: String(fillId) }).toString()
    const response = await tradovateFetch(`${apiBaseUrl}/v1/fill/item?${params}`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    if (!response.ok) {
      logger.warn(`Failed to fetch fill ${fillId}:`, { status: response.status, statusText: response.statusText })
      return null
    }
    
    return await response.json()
  } catch (error) {
    logger.warn(`Error fetching fill ${fillId}:`, error)
    return null
  }
}

// Helper function to fetch multiple orders by IDs in batch with fallback
async function getOrdersByIds(accessToken: string, orderIds: number[], environment: TradovateEnvInput = 'demo'): Promise<TradovateOrder[]> {
  try {
    if (orderIds.length === 0) return []

    const apiBaseUrl = getApiBaseUrl(environment)
    console.warn('getOrdersByIds', JSON.stringify(orderIds))
    const BATCH_SIZE = 5 // Limit batch size to 5 IDs at a time
    
    const orders: TradovateOrder[] = []
    
    // Process in batches of 5 IDs
    for (let i = 0; i < orderIds.length; i += BATCH_SIZE) {
      const batch = orderIds.slice(i, i + BATCH_SIZE)
      console.warn('batch orders', JSON.stringify(batch))
      
      try {
        // Use GET with comma-separated IDs as per Tradovate API docs
        const idsParam = batch.join(',')
        const response = await tradovateFetch(`${apiBaseUrl}/v1/order/items?ids=${idsParam}`, {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Accept': 'application/json'
          }
        })
        
        if (response.ok) {
          const batchOrders = await response.json()
          if (Array.isArray(batchOrders)) {
            orders.push(...batchOrders)
          }
        } else {
          logger.warn(`Batch orders request failed (${response.status}), falling back to individual requests for batch`)
          // Fallback to individual requests for this batch
          const batchPromises = batch.map(async (orderId) => {
            try {
              // This is going to spam API calls so we don't do it
              // const order = await getOrderById(accessToken, orderId)
              return null
            } catch (error) {
              logger.warn(`Failed to fetch order ${orderId}:`, error)
              return null
            }
          })
          
          const batchResults = await Promise.all(batchPromises)
          orders.push(...batchResults.filter(order => order !== null))
        }
      } catch (batchError) {
        logger.warn(`Batch orders request error, falling back to individual requests for batch:`, batchError)
        // Fallback to individual requests for this batch
        const batchPromises = batch.map(async (orderId) => {
          try {
            const order = await getOrderById(accessToken, orderId, environment)
            return order
          } catch (error) {
            logger.warn(`Failed to fetch order ${orderId}:`, error)
            return null
          }
        })
        
        const batchResults = await Promise.all(batchPromises)
        orders.push(...batchResults.filter(order => order !== null))
      }
      
      // Small delay between batches to respect rate limits
      if (i + BATCH_SIZE < orderIds.length) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    
    return orders
  } catch (error) {
    logger.warn(`Error fetching orders:`, error)
    return []
  }
}

// Helper function to fetch order details by orderId (kept for backward compatibility)
async function getOrderById(accessToken: string, orderId: number, environment: TradovateEnvInput = 'demo'): Promise<TradovateOrder | null> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const params = new URLSearchParams({ id: String(orderId) }).toString()
    const response = await tradovateFetch(`${apiBaseUrl}/v1/order/item?${params}`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    if (!response.ok) {
      logger.warn(`Failed to fetch order ${orderId}:`, { status: response.status, statusText: response.statusText })
      return null
    }
    
    return await response.json()
  } catch (error) {
    logger.warn(`Error fetching order ${orderId}:`, error)
    return null
  }
}

// Tradovate API response types
interface TradovateUser {
  id: number
  name: string
  timestamp: string
  email: string
  status: string
  professional: boolean
  organizationId: number
  introducingPartnerId: number
}

interface TradovateUserListResponse {
  errorText?: string
  data?: TradovateUser[]
}

export async function getTradovateUsername(accessToken: string, environment: TradovateEnvInput = 'demo'): Promise<string> {
  const apiBaseUrl = getApiBaseUrl(environment)
  const response = await tradovateFetch(`${apiBaseUrl}/v1/user/list`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    }
  })

  if (!response.ok) {
    throw new Error(`Failed to fetch user list: ${response.status} ${response.statusText}`)
  }

  const data: TradovateUserListResponse = await response.json()
  
  if (data.errorText) {
    throw new Error(`Tradovate API error: ${data.errorText}`)
  }

  if (!data.data || data.data.length === 0) {
    throw new Error('No user data found in response')
  }

  // Return the name of the first user (assuming single user account)
  const user = data.data[0]
  if (!user.name) {
    throw new Error('User name not found in response')
  }

  console.log('getTradovateAccountId response:', data)
  return user.name
}


export async function initiateTradovateOAuth(
  requestedEnvironment: TradovateEnvironment = 'demo'
): Promise<TradovateOAuthResult> {
  const environment = normalizeEnvironment(requestedEnvironment)
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.id) throw new ConnectionError('USER_NOT_AUTHENTICATED', 'SESSION_MISSING')

    if (!TRADOVATE_CLIENT_ID || !TRADOVATE_CLIENT_SECRET || !TRADOVATE_REDIRECT_URI || !hasConnectionTokenEncryptionKey()) {
      throw new ConnectionError('MISSING_APP_CONFIG', 'TRADOVATE_OAUTH_CONFIG_MISSING')
    }

    const state = encodeOAuthState(environment, crypto.randomBytes(32).toString('hex'))
    const authUrl = new URL(`${TRADOVATE_OAUTH_AUTHORIZE_ORIGIN}/oauth`)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', TRADOVATE_CLIENT_ID)
    authUrl.searchParams.set('redirect_uri', TRADOVATE_REDIRECT_URI)
    authUrl.searchParams.set('scope', 'read write')
    authUrl.searchParams.set('state', state)

    const jar = await cookies()
    jar.set(`${OAUTH_STATE_COOKIE_PREFIX}_${state}`, oauthStateDigest(user.id, state), {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    })
    return { authUrl: authUrl.toString(), state }
  } catch (error) {
    return tradovateConnectFailure(error, 'oauth_start', environment)
  }
}

async function fetchTradovateAuthMe(
  accessToken: string,
  apiBaseUrl: string,
  label: string
): Promise<TradovateAuthMe | null> {
  try {
    const response = await tradovateFetch(`${apiBaseUrl}/v1/auth/me`, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })
    if (!response.ok) {
      logger.warn('Tradovate auth/me failed', {
        label,
        status: response.status,
      })
      return null
    }
    const me = (await response.json()) as TradovateAuthMe
    if (me.errorText) {
      logger.warn('Tradovate auth/me errorText', { label })
      return me // return with errorText so caller can decide to retry live
    }
    return me
  } catch (error) {
    tradovateConnectFailure(error, 'account_fetch', normalizeEnvironment(label))
    return null
  }
}

async function getTradovateAuthMe(
  accessToken: string,
  environment: TradovateEnvInput = 'demo'
): Promise<TradovateAuthMe | null> {
  const ctx = normalizeHostContext(environment)
  const primary = await fetchTradovateAuthMe(
    accessToken,
    getApiBaseUrl(ctx),
    ctx.environment
  )
  if (primary && !primary.errorText) {
    return primary
  }

  // Demo OAuth tokens often require auth/me on the live host. This used to fire
  // only when the error text named `live.tradovateapi.com`; a migrated org gets
  // its own hostname in that message, so retry whenever the demo attempt failed.
  if (ctx.environment !== 'demo') {
    return null
  }

  const liveMe = await fetchTradovateAuthMe(
    accessToken,
    getApiBaseUrl({ environment: 'live', apiHosts: ctx.apiHosts }),
    'live-fallback'
  )
  if (liveMe && !liveMe.errorText) {
    return liveMe
  }
  return null
}

async function getFirstTradovateAccountName(
  accessToken: string,
  environment: TradovateEnvInput
): Promise<string | null> {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    const response = await tradovateFetch(`${apiBaseUrl}/v1/account/list`, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })
    if (!response.ok) return null
    const accounts = (await response.json()) as TradovateAccount[]
    if (!Array.isArray(accounts) || accounts.length === 0) return null
    return (
      accounts[0]?.name?.trim() ||
      accounts[0]?.nickname?.trim() ||
      (accounts[0]?.id != null ? `tradovate-account-${accounts[0].id}` : null)
    )
  } catch {
    return null
  }
}

export async function getPropfirmName(accessToken: string, environment: TradovateEnvInput = 'demo'): Promise<string> {
  const apiBaseUrl = getApiBaseUrl(environment)
  try {
    const response = await tradovateFetch(`${apiBaseUrl}/v1/organization/list`, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })
    if (response.ok) {
      const organizations = await response.json()
      const name = Array.isArray(organizations) ? organizations[0]?.name : undefined
      if (typeof name === 'string' && name.trim()) return name
    } else {
      logger.warn('organization/list failed', {
        status: response.status,
        errorCode: connectionHttpError(response.status) ?? 'BROKER_REJECTED',
      })
    }
  } catch (error) {
    logger.warn('organization/list failed', { errorCode: classifyConnectionError(error).code })
  }

  const me = await getTradovateAuthMe(accessToken, environment)
  // Organization is optional. Skip Tradovate's generic "TDV" label — not useful as a title.
  const orgFromMe = typeof me?.organizationName === 'string' ? me.organizationName.trim() : ''
  const meaningfulOrg =
    orgFromMe && orgFromMe.toUpperCase() !== 'TDV' ? orgFromMe : ''
  if (meaningfulOrg) {
    return meaningfulOrg
  }

  // Prefer a stable per-user key over email/name in the connection title.
  if (me?.userId != null) {
    return `tradovate-user-${me.userId}`
  }

  const fromAccount = await getFirstTradovateAccountName(accessToken, environment)
  if (fromAccount) {
    return fromAccount
  }

  return 'Tradovate'
}

export async function handleTradovateCallback(code: string, state: string): Promise<TradovateOAuthResult> {
  const environment = decodeEnvironmentFromState(state)
  let step: ConnectionStep = 'oauth_callback'
  let userId: string | undefined
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.id) throw new ConnectionError('USER_NOT_AUTHENTICATED', 'SESSION_MISSING')
    userId = user.id

    if (typeof code !== 'string' || !code || typeof state !== 'string' || !/^(demo|live)\.[a-f0-9]{64}$/.test(state)) {
      throw new ConnectionError('OAUTH_STATE_INVALID', 'OAUTH_STATE_MISMATCH')
    }
    const jar = await cookies()
    const cookieName = `${OAUTH_STATE_COOKIE_PREFIX}_${state}`
    const digest = oauthStateDigest(user.id, state)
    if (jar.get(cookieName)?.value === digest) {
      jar.delete(cookieName)
    } else if (jar.get(OAUTH_STATE_COOKIE_PREFIX)?.value === digest) {
      // Allow authorizations started just before deployment to finish.
      jar.delete(OAUTH_STATE_COOKIE_PREFIX)
    } else {
      throw new ConnectionError('OAUTH_STATE_INVALID', 'OAUTH_STATE_MISMATCH')
    }

    step = 'token_exchange'
    if (!TRADOVATE_CLIENT_ID || !TRADOVATE_CLIENT_SECRET || !TRADOVATE_REDIRECT_URI || !hasConnectionTokenEncryptionKey()) {
      throw new ConnectionError('MISSING_APP_CONFIG', 'TRADOVATE_OAUTH_CONFIG_MISSING')
    }

    // First hop still uses the shared env host; `apiHosts` is not known yet.
    const apiBaseUrl = getApiBaseUrl(environment)
    
    // Hosts are unknown until this responds, so the first hop uses the shared
    // host and may be redirected. Note where it lands in case the body omits
    // `apiHosts`.
    const redirected: { host: string | null } = { host: null }
    const tokenResponse = await tradovateFetch(`${apiBaseUrl}/auth/oauthtoken`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${Buffer.from(`${TRADOVATE_CLIENT_ID}:${TRADOVATE_CLIENT_SECRET}`).toString('base64')}`
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: TRADOVATE_REDIRECT_URI,
        client_id: TRADOVATE_CLIENT_ID
      })
    }, {
      label: 'oauthtoken',
      onHostRedirect: (host) => { redirected.host = host },
    })

    const tokens = await tokenResponse.json().catch(() => null) as
      (TradovateTokenResponse & { error?: string; 'p-ticket'?: string; 'p-captcha'?: boolean }) | null
    if (tokens?.['p-captcha']) throw new ConnectionError('CAPTCHA_REQUIRED', 'TRADOVATE_CAPTCHA')
    if (tokens?.['p-ticket']) throw new ConnectionError('RATE_LIMITED', 'TRADOVATE_PENALTY_TICKET')
    if (!tokenResponse.ok) {
      const httpCode = connectionHttpError(tokenResponse.status)
      throw new ConnectionError(
        httpCode === 'RATE_LIMITED' || httpCode === 'BROKER_TIMEOUT' ? httpCode : 'TOKEN_EXCHANGE_FAILED',
        `TRADOVATE_HTTP_${tokenResponse.status}`,
      )
    }
    if (!tokens?.access_token || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
      throw new ConnectionError('TOKEN_EXCHANGE_FAILED', 'TRADOVATE_INVALID_TOKEN_RESPONSE')
    }

    const expiresAt = formatDateForAPI(new Date(Date.now() + tokens.expires_in * 1000))
    const apiHosts = hostsAfterAuthResponse(
      redirected.host ? withTradovateHost(null, 'trading', environment, redirected.host) : null,
      tokens,
    )
    step = 'account_fetch'
    const propfirm = await getPropfirmName(tokens.access_token, { environment, apiHosts })
    const { accounts, resolvedEnvironment, failure, unavailableEnvironments } =
      await getTradovateAccountsFromBothEnvironments(tokens.access_token, environment, apiHosts)
    if (!accounts.length) {
      throw failure ?? new ConnectionError('NO_ACCOUNTS', 'TRADOVATE_EMPTY_ACCOUNTS')
    }

    step = 'storage'
    const connection = await persistTradovateToken(
      user.id, tokens.access_token, expiresAt, resolvedEnvironment, propfirm, apiHosts,
      accounts.map(tradovateAccountLabel), unavailableEnvironments,
    )
    await invalidateConnectionsPageCache(user.id)
    await captureServerConnection(user.id, 'tradovate', step, { environment: connection.environment })

    return { accountId: connection.externalId, connectionRegistered: true }
  } catch (error) {
    const result = tradovateConnectFailure(error, step, environment)
    if (userId) await captureServerConnection(userId, 'tradovate', step, { environment }, result.error)
    return result
  }
}

// New function using Tradovate's renewAccessToken endpoint
export async function renewTradovateAccessToken(
  accessToken: string,
  environmentInput: TradovateEnvInput = 'demo',
): Promise<TradovateOAuthResult> {
  try {
    const { environment, apiHosts } = normalizeHostContext(environmentInput)
    const apiBaseUrl = getApiBaseUrl({ environment, apiHosts })
    
    const renewal = await tradovateFetch(`${apiBaseUrl}/auth/renewAccessToken`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${accessToken}`
      }
    });

    if (!renewal.ok) {
      logger.error('renewAccessToken failed', {
        status: renewal.status,
        errorCode: connectionHttpError(renewal.status) ?? 'BROKER_REJECTED',
      })
      return { error: `Failed to renew token: ${renewal.status} ${renewal.statusText}` };
    }

    const renewalData = await renewal.json();
    
    if (renewalData.errorText) {
      logger.error('renewAccessToken rejected', { status: renewal.status, errorCode: 'BROKER_REJECTED' })
      return { error: `Token renewal failed: ${renewalData.errorText}` };
    }

    logger.info('renewAccessToken succeeded', { status: renewal.status })

    const nextHosts = hostsAfterAuthResponse(apiHosts, renewalData)

    // Update database with new token
    const storeResult = await storeTradovateToken(
      renewalData.accessToken,
      renewalData.expirationTime,
      environment,
      'default',
      nextHosts,
    )
    if (storeResult.error) {
      logger.warn('Failed to update token in database:', storeResult.error)
      // Continue anyway - token is still valid for this session
    }

    return {
      accessToken: renewalData.accessToken,
      expiresAt: renewalData.expirationTime,
      // Note: renewAccessToken doesn't return a refresh token
      // The access token is renewed in place
    };
  } catch (error) {
    logger.error('renewAccessToken failed', { errorCode: classifyConnectionError(error).code })
    return { error: `Failed to renew token: ${error instanceof Error ? error.message : 'Unknown error'}` };
  }
}

// Keep the old function for backward compatibility (OAuth refresh)
export async function refreshTradovateToken(
  refreshToken: string,
  environmentInput: TradovateEnvInput = 'demo',
): Promise<TradovateOAuthResult> {
  const { environment, apiHosts } = normalizeHostContext(environmentInput)
  try {
    if (!TRADOVATE_CLIENT_ID || !TRADOVATE_CLIENT_SECRET) {
      return { error: 'Tradovate OAuth credentials not configured' }
    }

    // Verify user is authenticated
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const apiBaseUrl = getApiBaseUrl({ environment, apiHosts })
    const tokenResponse = await tradovateFetch(`${apiBaseUrl}/auth/oauthtoken`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${Buffer.from(`${TRADOVATE_CLIENT_ID}:${TRADOVATE_CLIENT_SECRET}`).toString('base64')}`
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: TRADOVATE_CLIENT_ID
      })
    })

    if (!tokenResponse.ok) {
      logger.error('refresh token failed', {
        status: tokenResponse.status,
        errorCode: connectionHttpError(tokenResponse.status) ?? 'TOKEN_EXCHANGE_FAILED',
      })
      return { error: `Failed to refresh token: ${tokenResponse.status} ${tokenResponse.statusText}` }
    }

    let tokens: TradovateTokenResponse
    try {
      tokens = await tokenResponse.json()
    } catch {
      logger.error('refresh token failed', { status: tokenResponse.status, errorCode: 'BROKER_RESPONSE_INVALID' })
      return { error: 'Invalid response format from Tradovate' }
    }

    // Validate the token response structure
    if (!tokens || typeof tokens !== 'object') {
      logger.error('refresh token failed', { status: tokenResponse.status, errorCode: 'BROKER_RESPONSE_INVALID' })
      return { error: 'Invalid refresh token response structure from Tradovate' }
    }

    if (!tokens.access_token || !tokens.refresh_token || !tokens.expires_in) {
      logger.error('refresh token failed', { status: tokenResponse.status, errorCode: 'BROKER_RESPONSE_INVALID' })
      return { error: 'Invalid refresh token response from Tradovate - missing required fields' }
    }
    
    // Calculate expiration time
    const expiresAt = formatDateForAPI(new Date(Date.now() + (tokens.expires_in * 1000)))
    
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt
    }
  } catch (error) {
    logger.error('refresh token failed', { errorCode: classifyConnectionError(error).code })
    return { error: `Failed to refresh token: ${error instanceof Error ? error.message : 'Unknown error'}` }
  }
}

// Test authentication with demo user list endpoint
export async function testTradovateAuth(accessToken: string, environment: TradovateEnvInput = 'demo') {
  try {
    const apiBaseUrl = getApiBaseUrl(environment)
    console.log(`Testing Tradovate authentication with ${normalizeHostContext(environment).environment} user list endpoint`)
    
    const response = await tradovateFetch(`${apiBaseUrl}/v1/user/list`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })
    
    console.log('User list endpoint response:', {
      status: response.status,
      statusText: response.statusText,
      ok: response.ok
    })
    
    if (response.ok) {
      const userData = await response.json()
      console.log('User data from demo user list:', userData)
      return { success: true, userData }
    } else {
      const errorText = await response.text()
      console.error('Demo user list endpoint failed:', { status: response.status, errorText })
      return { success: false, error: errorText }
    }
  } catch (error) {
    console.error('Error testing auth:', error)
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
  }
}

export async function getTradovateAccounts(
  accessToken: string,
  environment: TradovateEnvInput = 'demo'
) {
  try {
    const response = await tradovateFetch(`${getApiBaseUrl(environment)}/v1/account/list`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      throw new ConnectionError(
        connectionHttpError(response.status) ?? 'BROKER_REJECTED',
        `TRADOVATE_ACCOUNTS_HTTP_${response.status}`,
      )
    }
    const accounts = await response.json() as TradovateAccount[]
    if (!Array.isArray(accounts)) {
      throw new ConnectionError('BROKER_RESPONSE_INVALID', 'TRADOVATE_INVALID_ACCOUNTS')
    }
    return { accounts, error: accounts.length ? undefined : 'NO_ACCOUNTS' }
  } catch (error) {
    const failure = classifyConnectionError(error, 'account_fetch')
    logger.warn(`Account list failed errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`)
    return { error: failure.code, upstreamCode: failure.upstreamCode }
  }
}

function tradovateAccountLabel(account: TradovateAccount): string {
  return account.name || account.nickname || account.id.toString()
}

/**
 * One OAuth token can expose accounts on both demo and live hosts.
 * Always list both and merge (dedupe by account label).
 */
async function getTradovateAccountsFromBothEnvironments(
  accessToken: string,
  preferredEnvironment: TradovateEnvironment,
  apiHosts?: TradovateApiHosts | null,
): Promise<{
  accounts: TradovateAccount[]
  /** Switch only when the other environment has accounts and this one is confirmed empty. */
  resolvedEnvironment: TradovateEnvironment
  unavailableEnvironments: TradovateEnvironment[]
  failure?: ConnectionError
}> {
  const [demoResult, liveResult] = await Promise.all([
    getTradovateAccounts(accessToken, { environment: 'demo', apiHosts }),
    getTradovateAccounts(accessToken, { environment: 'live', apiHosts }),
  ])

  const demoAccounts = demoResult.accounts ?? []
  const liveAccounts = liveResult.accounts ?? []
  const byLabel = new Map<string, TradovateAccount>()

  for (const account of [...demoAccounts, ...liveAccounts]) {
    const label = tradovateAccountLabel(account)
    if (!byLabel.has(label)) {
      byLabel.set(label, account)
    }
  }

  const accounts = Array.from(byLabel.values())
  let resolvedEnvironment = preferredEnvironment
  if (demoAccounts.length > 0 && liveResult.accounts?.length === 0) {
    resolvedEnvironment = 'demo'
  } else if (liveAccounts.length > 0 && demoResult.accounts?.length === 0) {
    resolvedEnvironment = 'live'
  }
  const preferred = preferredEnvironment === 'live' ? liveResult : demoResult
  const alternate = preferredEnvironment === 'live' ? demoResult : liveResult
  const failure = preferred.upstreamCode ? preferred : alternate
  const unavailableEnvironments: TradovateEnvironment[] = []
  if (!demoResult.accounts) unavailableEnvironments.push('demo')
  if (!liveResult.accounts) unavailableEnvironments.push('live')
  return {
    accounts,
    resolvedEnvironment,
    unavailableEnvironments,
    failure: failure?.upstreamCode
      ? new ConnectionError(failure.error, failure.upstreamCode)
      : undefined,
  }
}

/**
 * Attach Tradovate trading accounts to the Connection so they leave the
 * "standalone / imported without broker sync" bucket even when no trades save.
 */
async function linkTradovateAccountsToConnection(params: {
  userId: string
  accessToken: string
  environment: TradovateEnvironment
  connectionId?: string | null
  connectionExternalId?: string | null
  apiHosts?: TradovateApiHosts | null
}): Promise<void> {
  const { userId, accessToken, environment, connectionId, connectionExternalId, apiHosts } = params
  const { accounts, resolvedEnvironment } =
    await getTradovateAccountsFromBothEnvironments(accessToken, environment, apiHosts)
  if (!accounts.length) {
    return
  }

  const accountNumbers = accounts.map(tradovateAccountLabel)
  const connection = connectionId
    ? await prisma.connection.findFirst({
        where: { id: connectionId, userId, service: 'tradovate' },
        select: { id: true },
      })
    : connectionExternalId
    ? await prisma.connection.findUnique({
        where: {
          userId_service_externalId: {
            userId,
            service: 'tradovate',
            externalId: connectionExternalId,
          },
        },
        select: { id: true },
      })
    : null

  if (!connection) {
    return
  }

  if (resolvedEnvironment !== environment) {
    await prisma.connection.update({
      where: { id: connection.id },
      data: { environment: resolvedEnvironment, updatedAt: new Date() },
    })
  }

  await upsertAccountsForNumbers(userId, accountNumbers, connection.id)
}

// Process fill pairs into trades with proper P&L calculation
async function buildTradesFromFillPairs(
  fillPairs: TradovateFillPair[],
  contracts: Map<number, TradovateContract>,
  fillsById: Map<number, Fill>,
  ordersById: Map<number, TradovateOrder>,
  accountsById: Map<number, TradovateAccount>,
  userId: string,
  tickDetails: TickDetails[]
): Promise<{ trades: Trade[]; authoritativeCommissionKeys: Set<string> }> {
  logger.info(`Building trades from ${fillPairs.length} fill pairs for user ${userId}`)

  const trades: Trade[] = []
  const authoritativeCommissionKeys = new Set<string>()

  for (const fillPair of fillPairs) {
    try {
        // Get detailed fill information from pre-fetched data
        const buyFillData = fillsById.get(fillPair.buyFillId)
        const sellFillData = fillsById.get(fillPair.sellFillId)

      if (!buyFillData || !sellFillData) {
        logger.warn(`Missing fill details for pair ${fillPair.id}:`, { buyFill: !!buyFillData, sellFill: !!sellFillData })
        continue
      }

      const buyFill = buyFillData.details
      const sellFill = sellFillData.details

      // Get order details to determine account (we only have sell order details)
      const sellOrder = ordersById.get(sellFill.orderId)

      if (!sellOrder) {
        logger.warn(`Missing sell order details for pair ${fillPair.id}`)
        continue
      }

      // Since we only fetch sell order details, use that for account ID
      // Both fills should be from the same account anyway
      const accountId = sellOrder.accountId

      // Get account details
      const account = accountsById.get(accountId)
      if (!account) {
        logger.warn(`Account not found for ID ${accountId} in fill pair ${fillPair.id}`)
        continue
      }

      const accountLabel = tradovateAccountLabel(account)

      // Get contract information
      const contract = contracts.get(buyFill.contractId)
      if (!contract) {
        logger.warn(`Contract not found for fill pair ${fillPair.id}:`, buyFill.contractId)
        continue
      }

      // Extract symbol from contract
      const rawCode = (contract.symbol || contract.name || '').toUpperCase()
      let contractSymbol = 'Unknown'
      const monthCodeMatch = rawCode.match(/^([A-Z]+?)[FGHJKMNQUVXZ][0-9]+$/i)
      if (monthCodeMatch) {
        contractSymbol = monthCodeMatch[1].toUpperCase()
      } else if (rawCode) {
        const lettersOnly = rawCode.replace(/[^A-Z]/g, '')
        contractSymbol = lettersOnly.slice(0, 2) || 'Unknown'
      }

      // Determine side based on which fill happened first (entry vs exit)
      const buyTime = new Date(buyFill.timestamp)
      const sellTime = new Date(sellFill.timestamp)
      const isBuyFirst = buyTime < sellTime
      
      // If buy happened first, it's a long trade (buy then sell)
      // If sell happened first, it's a short trade (sell then buy)
      const side = tradovateSideFromBuyFirst(isBuyFirst)
      const { entryId, closeId } = tradovateRoundTripFillIds({
        buyFillId: fillPair.buyFillId,
        sellFillId: fillPair.sellFillId,
        isBuyFirst,
      })
      
      // Calculate P&L using tick value (more accurate for futures)
      const tickDetail = tickDetails.find(detail => detail.ticker === contractSymbol)
      const tickSize = tickDetail?.tickSize || 0.25 // Default tick size for MES
      const tickValue = tickDetail?.tickValue || 5.0 // Default tick value for MES
      
      // Determine entry and exit prices based on trade direction
      const entryPrice = isBuyFirst ? fillPair.buyPrice : fillPair.sellPrice
      const exitPrice = isBuyFirst ? fillPair.sellPrice : fillPair.buyPrice
      const entryTime = isBuyFirst ? buyTime : sellTime
      const exitTime = isBuyFirst ? sellTime : buyTime
      
      // Calculate price difference (exit - entry)
      const priceDifference = exitPrice - entryPrice
      const ticks = priceDifference / tickSize
      let pnl = ticks * tickValue * fillPair.qty
      
      // For short trades, we need to reverse the P&L calculation
      // Short: sell first (entry), buy later (exit) = profit when exit price < entry price
      if (!isBuyFirst) {
        pnl = -pnl // Reverse for short trades
      }
      
      logger.debug(`P&L calculation for ${contractSymbol}`, {
        isBuyFirst,
        side: isBuyFirst ? 'Long' : 'Short',
        entryPrice,
        exitPrice,
        priceDifference,
        tickSize,
        tickValue,
        ticks,
        quantity: fillPair.qty,
        pnl
      })

      // Calculate duration in seconds (exit time - entry time)
      const durationSeconds = Math.max(0, Math.round((exitTime.getTime() - entryTime.getTime()) / 1000))

      // Get commission for both fills, adjusted for quantity differences
      // Fee is per fill, but we need to calculate based on fill pair quantity
      const buyFillQty = buyFill.qty || 1
      const sellFillQty = sellFill.qty || 1
      
      // Calculate fee per unit for each fill, then multiply by fill pair quantity
      const buyCommissionPerUnit = buyFillData.commission / buyFillQty
      const sellCommissionPerUnit = sellFillData.commission / sellFillQty
      
      // Apply the fill pair quantity to get the correct commission
      const buyCommission = buyCommissionPerUnit * fillPair.qty
      const sellCommission = sellCommissionPerUnit * fillPair.qty
      const totalCommission = Number((buyCommission + sellCommission).toFixed(2))
      
      logger.debug(`Commission calculation for ${contractSymbol}`, {
        buyFillQty,
        sellFillQty,
        fillPairQty: fillPair.qty,
        buyCommissionPerUnit,
        sellCommissionPerUnit,
        buyCommission,
        sellCommission,
        totalCommission
      })

      // P&L is already calculated correctly with tick value
      const netPnl = pnl

      const tradeData = {
        accountNumber: accountLabel,
        entryId,
        closeId,
        instrument: contractSymbol,
        entryPrice: entryPrice.toString(),
        closePrice: exitPrice.toString(),
        entryDate: formatTimestamp(entryTime.toISOString()),
        closeDate: formatTimestamp(exitTime.toISOString()),
        quantity: fillPair.qty,
        side: side,
        userId: userId
      }

      const trade = createTradeWithDefaults({
        id: generateDeterministicTradeId(tradeData),
        accountNumber: accountLabel,
        quantity: fillPair.qty,
        entryId,
        closeId,
        instrument: contractSymbol,
        entryPrice: entryPrice.toString(),
        closePrice: exitPrice.toString(),
        entryDate: formatTimestamp(entryTime.toISOString()),
        closeDate: formatTimestamp(exitTime.toISOString()),
        pnl: netPnl,
        timeInPosition: durationSeconds,
        userId: userId,
        side: side,
        commission: totalCommission,
        tags: [TRADOVATE_TRADE_TAG],
      })

      trades.push(trade)
      if (buyFillData.hasFeeRecord && sellFillData.hasFeeRecord) {
        const key = tradovateFillPairKey(trade)
        if (key) authoritativeCommissionKeys.add(key)
      }
      logger.debug(`Created trade for ${contractSymbol}: ${side} ${fillPair.qty} @ ${entryPrice} -> ${exitPrice} = $${netPnl.toFixed(2)} (${formatDuration(durationSeconds)}) [Commission: $${totalCommission.toFixed(2)}]`)

    } catch (error) {
      logger.error(`Error processing fill pair ${fillPair.id}:`, error)
    }
  }

  logger.info(`Built ${trades.length} trades from ${fillPairs.length} fill pairs`)
  return { trades, authoritativeCommissionKeys }
}


// Server actions for token management
export async function storeTradovateToken(
  accessToken: string,
  expiresAt: string,
  environment: TradovateEnvironment = 'demo',
  accountId: string = 'default',
  apiHostsOrActor?: TradovateApiHosts | TrustedActor | null,
) {
  // OAuth/renew pass dynamic API hosts. In-process callers pass a trusted
  // actor. A hosts object has no actor symbol, so the two cannot be confused.
  const actorUserId = trustedUserId(apiHostsOrActor as TrustedActor | undefined)
  const apiHosts = actorUserId
    ? null
    : (apiHostsOrActor as TradovateApiHosts | null | undefined)
  try {
    let userId = actorUserId
    if (!userId) {
      const supabase = await createClient()
      const { data: { user }, error: authError } = await supabase.auth.getUser()

      if (authError || !user) {
        return { error: 'User not authenticated' }
      }
      userId = user.id
    }
    if (!userId) {
      return { error: 'User not authenticated' }
    }
    const connection = await persistTradovateToken(userId, accessToken, expiresAt, environment, accountId, apiHosts)
    return { success: true, connectionId: connection.id }
  } catch (error) {
    tradovateConnectFailure(error, 'storage', environment)
    return { error: 'Failed to store token' }
  }
}

async function persistTradovateToken(
  userId: string,
  accessToken: string,
  expiresAt: string,
  environment: TradovateEnvironment,
  accountId: string,
  apiHosts?: TradovateApiHosts | null,
  accountNumbers: string[] = [],
  unavailableEnvironments: TradovateEnvironment[] = [],
) {
  const { connection, isNew } = await prisma.$transaction(async (tx) => {
    const existingConnection = await tx.connection.findUnique({
      where: {
        userId_service_externalId: {
          userId: userId,
          service: 'tradovate',
          externalId: accountId
        }
      },
      select: { externalId: true, environment: true },
    })

    // Linked accounts can identify a reconnect even if the optional metadata
    // produced a different external ID this time.
    const linkedConnections = !existingConnection && accountNumbers.length
      ? await tx.connection.findMany({
          where: {
            userId,
            service: 'tradovate',
            accounts: { some: { userId, number: { in: accountNumbers } } },
          },
          select: { externalId: true, environment: true },
          take: 2,
        })
      : []
    const existing = existingConnection ?? (linkedConnections.length === 1 ? linkedConnections[0] : undefined)
    const externalId = existing?.externalId ?? accountId
    const storedEnvironment = existing ? normalizeEnvironment(existing.environment) : environment
    const syncEnvironment = unavailableEnvironments.includes(storedEnvironment) ? storedEnvironment : environment
    const parsedHosts = parseTradovateApiHosts(apiHosts)
    const hostsUpdate = parsedHosts ? { apiHosts: parsedHosts } : {}

    // Store token in Connection table
    const connection = await tx.connection.upsert({
      where: {
        userId_service_externalId: {
          userId: userId,
          service: 'tradovate',
          externalId,
        }
      },
      update: {
        token: encryptConnectionToken(accessToken),
        tokenExpiresAt: new Date(expiresAt),
        environment: syncEnvironment,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
        ...hostsUpdate,
      },
      create: {
        userId: userId,
        service: 'tradovate',
        externalId,
        token: encryptConnectionToken(accessToken),
        tokenExpiresAt: new Date(expiresAt),
        environment: syncEnvironment,
        lastSyncedAt: new Date(),
        dailySyncTime: defaultDailySyncTime(),
        ...hostsUpdate,
      }
    })

    await upsertAccountsForNumbers(userId, accountNumbers, connection.id, tx)
    return { connection, isNew: !existing }
  })

  if (isNew) {
    await capturePostHogEvent({
      distinctId: userId,
      event: 'integration_connected',
      properties: {
        integration: 'tradovate',
        environment,
        is_first_connection: true,
      },
    })
  }

  return connection
}

export async function getTradovateToken(accountId: string = 'default') {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const syncData = await prisma.connection.findUnique({
      where: {
        userId_service_externalId: {
          userId: user.id,
          service: 'tradovate',
          externalId: accountId
        }
      }
    })

    if (!syncData?.token) {
      return { error: 'No Tradovate token found' }
    }

    const plaintextToken = decryptConnectionToken(syncData.token)
    if (!plaintextToken) {
      return { error: 'No Tradovate token found' }
    }

    try {
      const parsed = JSON.parse(plaintextToken) as { authError?: string }
      if (typeof parsed.authError === 'string' && parsed.authError.length > 0) {
        return { error: parsed.authError }
      }
    } catch {
      // Plain access-token string — expected happy path
    }

    // Check if token is expired
    const now = new Date()
    const expiresAt = syncData.tokenExpiresAt
    
    if (expiresAt && expiresAt <= now) {
      return { error: 'Token expired' }
    }

    const includedFeeTypes = syncData.includedFeeTypes as Record<string, boolean> | null | undefined
    return {
      accessToken: plaintextToken,
      expiresAt: syncData.tokenExpiresAt?.toISOString() || '',
      environment: normalizeEnvironment(syncData.environment),
      accountId: syncData.externalId,
      connectionId: syncData.id,
      includedFeeTypes: includedFeeTypes ?? undefined,
      apiHosts: parseTradovateApiHosts(syncData.apiHosts),
    }
  } catch (error) {
    console.error('Failed to get Tradovate token:', error)
    return { error: 'Failed to get token' }
  }
}

export async function updateTradovateIncludedFeeTypes(
  accountId: string,
  includedFeeTypes: Record<string, boolean>
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return { success: false, error: 'User not authenticated' }
    }

    await prisma.connection.update({
      where: {
        userId_service_externalId: {
          userId: user.id,
          service: 'tradovate',
          externalId: accountId
        }
      },
      data: { includedFeeTypes: resolveTradovateIncludedFeeTypes(includedFeeTypes) }
    })
    await invalidateConnectionsPageCache(user.id)

    return { success: true }
  } catch (error) {
    console.error('Failed to update Tradovate fee config:', error)
    return { success: false, error: 'Failed to update fee config' }
  }
}

export async function removeTradovateToken(accountId?: string) {
  console.log('Removing Tradovate token for account:', accountId)
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return { error: 'User not authenticated' }
    }

    const whereClause: Prisma.ConnectionWhereInput = {
      userId: user.id,
      service: 'tradovate'
    }

    // If accountId is provided, only remove that specific account's token
    if (accountId) {
      whereClause.externalId = accountId
    }

    await prisma.connection.deleteMany({
      where: whereClause
    })

    return { success: true }
  } catch (error) {
    console.error('Failed to remove Tradovate token:', error)
    return { error: 'Failed to remove token' }
  }
}

export async function getTradovateSynchronizations() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      console.error("TRADOVATE SYNC: Failed to authenticate user")
      return { error: 'User not authenticated' }
    }

    const synchronizations = await prisma.connection.findMany({
      where: {
        userId: user.id,
        service: 'tradovate'
      },
      orderBy: {
        lastSyncedAt: 'desc'
      }
    })

    const { toDecryptedConnectionViews } = await import('@/lib/connection-view')
    return { synchronizations: toDecryptedConnectionViews(synchronizations) }
  } catch (error) {
    console.error('TRADOVATE SYNC: Failed to get Tradovate synchronizations:', error)
    return { error: 'Failed to get synchronizations' }
  }
}

// Function to manually set a custom access token
export async function setCustomTradovateToken(
  accessToken: string,
  expiresAt: string,
  accountId: string = 'custom',
  environment: TradovateEnvironment = 'demo',
  options?: TrustedActor,
) {
  try {
    const actorUserId = trustedUserId(options)
    if (!actorUserId) {
      const supabase = await createClient()
      const { data: { user }, error: authError } = await supabase.auth.getUser()

      if (authError || !user) {
        return { error: 'User not authenticated' }
      }
    }

    // Validate token format (basic check)
    if (!accessToken || accessToken.length < 10) {
      return { error: 'Invalid access token format' }
    }

    // Validate expiration date
    const expirationDate = new Date(expiresAt)
    if (isNaN(expirationDate.getTime())) {
      return { error: 'Invalid expiration date format' }
    }

    // Store the custom token
    const result = await storeTradovateToken(
      accessToken,
      expiresAt,
      environment,
      accountId,
      actorUserId ? serverActor(actorUserId) : undefined,
    )
    
    if (result.error) {
      return result
    }

    return { 
      success: true, 
      message: `Custom token set for account ${accountId}`,
      accountId,
      expiresAt: expirationDate.toISOString()
    }
  } catch (error) {
    return tradovateConnectFailure(error, 'storage', normalizeEnvironment(environment))
  }
}

// Function to test a custom access token without storing it
export async function testCustomTradovateToken(
  accessToken: string,
  environment: TradovateEnvironment = 'demo'
) {
  try {
    // Validate token format (basic check)
    if (!accessToken || accessToken.length < 10) {
      return { error: 'Invalid access token format' }
    }

    // Test the token by making a simple API call
    const apiBaseUrl = getApiBaseUrl(environment)
    
    const response = await tradovateFetch(`${apiBaseUrl}/v1/user/list`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json'
      }
    })

    if (response.ok) {
      const userData = await response.json()
      logger.info('Custom token test successful', {
        environment,
        userData: Array.isArray(userData) ? `Found ${userData.length} users` : 'User data received'
      })
      
      return { 
        success: true, 
        message: 'Token is valid and working',
        environment,
        userData: Array.isArray(userData) ? userData.length : 1
      }
    }
    const error = new ConnectionError(
      connectionHttpError(response.status) ?? 'BROKER_REJECTED',
      `TRADOVATE_HTTP_${response.status}`,
    )
    return tradovateConnectFailure(error, 'credentials_submit', normalizeEnvironment(environment))
  } catch (error) {
    return tradovateConnectFailure(error, 'credentials_submit', normalizeEnvironment(environment))
  }
}

async function readFeePreferenceForConnectionId(
  userId: string,
  connectionId: string,
): Promise<TradovateIncludedFeeTypes | boolean | null> {
  const stored = await prisma.connection.findFirst({
    where: { id: connectionId, userId, service: 'tradovate' },
    select: { includedFeeTypes: true },
  })
  if (!stored) return null
  // Do not fall back to the in-flight computed preference: a replacement
  // row with an unset value must resolve to the commission-only default.
  return resolveTradovateIncludedFeeTypes(stored.includedFeeTypes)
}

async function updateLastSyncedAtById(userId: string, connectionId: string) {
    return prisma.connection.updateMany({
      where: {
        id: connectionId,
        userId,
        service: 'tradovate',
      },
      data: {
        lastSyncedAt: new Date(),
      },
    })
}

  
export async function getTradovateTrades(
  accessToken: string,
  options?: TrustedActor & {
    includeAllFees?: boolean
    includedFeeTypes?: TradovateIncludedFeeTypes
    environment?: TradovateEnvironment
    connectionId?: string
    connectionExternalId?: string
    apiHosts?: TradovateApiHosts | null
  }
): Promise<TradovateTradesResult> {
  try {
    // If we are on the server
    // Identify user by access token
    const environment = normalizeEnvironment(options?.environment)
    logger.info(`Fetching Tradovate fill pairs for improved trade building (${environment})`)
    let includedFeeTypes: TradovateIncludedFeeTypes | boolean =
      resolveTradovateIncludedFeeTypes(
        options?.includedFeeTypes ?? (options?.includeAllFees ? true : DEFAULT_INCLUDED_FEE_TYPES),
      )

    // Resolve userId either from caller (e.g. cron) or current session
    let userId = trustedUserId(options)
    if (!userId) {
      const supabase = await createClient()
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError || !user) {
        return { error: 'User not authenticated' }
      }
      userId = user.id
    }
    if (!userId) {
      return { error: 'User not authenticated' }
    }
    const resolvedUserId = userId
    const connectionExternalId = options?.connectionExternalId ?? null

    // Prefer the primary key from the same row that supplied the token
    // (cron / API). Never fall back to a later externalId lookup if that
    // row is already gone — that would attach to a replacement connection.
    let originConnectionId: string | null = null
    let apiHosts = parseTradovateApiHosts(options?.apiHosts)
    if (options?.connectionId) {
      const stored = await prisma.connection.findFirst({
        where: {
          id: options.connectionId,
          userId: resolvedUserId,
          service: 'tradovate',
        },
        select: { id: true, apiHosts: true },
      })
      originConnectionId = stored?.id ?? null
      if (!apiHosts) apiHosts = parseTradovateApiHosts(stored?.apiHosts)
    } else if (connectionExternalId) {
      const stored = await prisma.connection.findUnique({
        where: {
          userId_service_externalId: {
            userId: resolvedUserId,
            service: 'tradovate',
            externalId: connectionExternalId,
          },
        },
        select: { id: true, apiHosts: true },
      })
      originConnectionId = stored?.id ?? null
      if (!apiHosts) apiHosts = parseTradovateApiHosts(stored?.apiHosts)
    }
    const hostContext = { environment, apiHosts }

    // Fetch fill pairs which are trades
    logger.info('Fetching fill pairs...')
    const fillPairs = await getFillPairs(accessToken, hostContext)
    logger.info(`Received ${fillPairs.length} fill pairs from Tradovate`)
    
    // Means there are no trades to import — still attach trading accounts to the Connection
    if (fillPairs.length === 0) {
      logger.info('No fill pairs returned from Tradovate')
      if (originConnectionId) {
        await updateLastSyncedAtById(resolvedUserId, originConnectionId)
      }
      await linkTradovateAccountsToConnection({
        userId: resolvedUserId,
        accessToken,
        environment,
        connectionId: originConnectionId,
        apiHosts,
      })
      return { processedTrades: [], savedCount: 0, ordersCount: 0 }
    }

    // Fetch accounts from both hosts — one token can own demo + live accounts
    logger.info('Fetching accounts for account resolution (demo + live)...')
    const { accounts } = await getTradovateAccountsFromBothEnvironments(
      accessToken,
      environment,
      apiHosts,
    )
    const accountsById = new Map<number, TradovateAccount>()
    accounts.forEach(account => accountsById.set(account.id, account))
    logger.info(`Fetched ${accounts.length} accounts for resolution`)

    const connectionForAccounts = originConnectionId
      ? await prisma.connection.findFirst({
          where: {
            id: originConnectionId,
            userId: resolvedUserId,
            service: 'tradovate',
          },
          select: { id: true },
        })
      : null
    if (connectionForAccounts && accounts.length > 0) {
      await upsertAccountsForNumbers(
        resolvedUserId,
        accounts.map(tradovateAccountLabel),
        connectionForAccounts.id,
      )
    }

    // Step 1: Collect all unique fill IDs from fill pairs
    const allFillIds = new Set<number>()
    fillPairs.forEach(pair => {
      allFillIds.add(pair.buyFillId)
      allFillIds.add(pair.sellFillId)
    })
    
    logger.info(`Collecting ${allFillIds.size} unique fill IDs from ${fillPairs.length} fill pairs`)

    // Step 2: Fetch all fills and fees in parallel batches
    const [allFills, allFees] = await Promise.all([
      getFillsByIds(accessToken, Array.from(allFillIds), hostContext),
      getFillFeesByIds(accessToken, Array.from(allFillIds), hostContext)
    ])

    logger.info(`Fetched ${allFills.length} fills and ${allFees.length} fees in batch`)

    // Step 3: Create maps for quick lookup and collect unique IDs
    const fillsById = new Map<number, Fill>()
    const feesById = new Map<number, TradovateFillFee>()
    const uniqueContractIds = new Set<number>()
    const uniqueOrderIds = new Set<number>()

    // Map fills by ID. Fee amounts are applied later, immediately before
    // trades are built, after the remaining broker fetches.
    allFills.forEach(fill => {
      fillsById.set(fill.id, { details: fill, commission: 0, hasFeeRecord: false })
      uniqueContractIds.add(fill.contractId)
      uniqueOrderIds.add(fill.orderId)
    })

    allFees.forEach(fee => {
      feesById.set(fee.id, fee)
    })

    logger.info(`Found ${uniqueContractIds.size} unique contract IDs and ${uniqueOrderIds.size} unique order IDs`)

    // Step 4: Fetch contract details in parallel batch
    const contracts = new Map<number, TradovateContract>()
    const contractPromises = Array.from(uniqueContractIds).map(async (contractId) => {
      try {
        const contract = await getContractById(accessToken, contractId, hostContext)
        if (contract) {
          contracts.set(contractId, contract)
          logger.debug(`Contract ${contractId}: ${contract.name} (${contract.symbol})`)
        }
      } catch (error) {
        logger.warn(`Failed to fetch contract ${contractId}:`, error)
      }
    })
    await Promise.all(contractPromises)

    // Step 5: Optimize - only fetch sell order details for account resolution
    // Since both buy and sell orders are from the same account, we only need sell orders
    const sellOrderIds = new Set<number>()
    fillPairs.forEach(pair => {
      const sellFill = fillsById.get(pair.sellFillId)
      if (sellFill) {
        sellOrderIds.add(sellFill.details.orderId)
      }
    })

    logger.info(`Fetching ${sellOrderIds.size} sell order details for account resolution`)

    // Fetch only sell order details in batch
    const sellOrders = await getOrdersByIds(accessToken, Array.from(sellOrderIds), hostContext)
    const ordersById = new Map<number, TradovateOrder>()
    sellOrders.forEach(order => {
      ordersById.set(order.id, order)
      logger.debug(`Order ${order.id}: accountId=${order.accountId}`)
    })

    // Fetch tick details for P&L calculation
    logger.info('Fetching tick details for P&L calculation...')
    const tickDetails = await getTickDetails()
    logger.info(`Fetched ${tickDetails.length} tick details`)

    // Re-read the preference from the originating row only. A replacement
    // connection under the same external ID must not change this sync's fees.
    if (originConnectionId) {
      const latest = await readFeePreferenceForConnectionId(
        resolvedUserId,
        originConnectionId,
      )
      if (latest != null) includedFeeTypes = latest
    }
    for (const fee of allFees) {
      const fill = fillsById.get(fee.id)
      if (fill) {
        fill.commission = getTotalFeeFromFillFee(fee, includedFeeTypes)
        fill.hasFeeRecord = fillFeeCoversIncludedTypes(fee, includedFeeTypes)
      }
    }

    // Build trades using fill pairs with account resolution
    const { trades: processedTrades, authoritativeCommissionKeys } =
      await buildTradesFromFillPairs(
        fillPairs,
        contracts,
        fillsById,
        ordersById,
        accountsById,
        resolvedUserId,
        tickDetails,
      )

    if (processedTrades.length === 0) {
      logger.info('No trades could be created from fill pairs')
      if (originConnectionId) {
        await updateLastSyncedAtById(resolvedUserId, originConnectionId)
      }
      return { processedTrades: [], savedCount: 0 }
    }

    const connection = connectionForAccounts

    // Save trades to database
    logger.info(`Attempting to save ${processedTrades.length} fill pair trades to database`)
    const appliedFeeTypes = includedFeeTypes
    const saveResult = await saveTradesAction(processedTrades, {
      ...serverActor(resolvedUserId),
      connectionId: connection?.id,
      backfillCommissions: true,
      backfillCommissionKeys: authoritativeCommissionKeys,
      isBackfillStillValid: async () => {
        // If this sync was tied to a connection, only rewrite history while
        // that same row still exists. A missing origin id means the row was
        // already gone at start — do not backfill.
        if (!originConnectionId) {
          return !connectionExternalId && !options?.connectionId
        }
        const latest = await readFeePreferenceForConnectionId(
          resolvedUserId,
          originConnectionId,
        )
        return latest != null && tradovateFeePreferencesEqual(latest, appliedFeeTypes)
      },
    })

    if (saveResult.error && saveResult.error !== "DUPLICATE_TRADES") {
      logger.error('Failed to save trades:', { error: saveResult.error, details: saveResult.details })
      return {
        error: `Failed to save trades: ${saveResult.error}`,
        processedTrades: processedTrades,
        ordersCount: fillPairs.length * 2
      }
    }

    // Advance lastSyncedAt only after a successful save (including an
    // idempotent no-op / commission-only backfill). A failed write must
    // not mark the connection as up to date.
    if (originConnectionId) {
      await updateLastSyncedAtById(resolvedUserId, originConnectionId)
    }

    if (saveResult.error === "DUPLICATE_TRADES") {
      logger.error('Failed to save trades:', { error: saveResult.error, details: saveResult.details })
      return {
        error: "DUPLICATE_TRADES",
        processedTrades: processedTrades,
        ordersCount: fillPairs.length * 2
      }
    }

    logger.info(`Successfully saved ${saveResult.numberOfTradesAdded} fill pair trades`)

    return {
      processedTrades: processedTrades,
      savedCount: saveResult.numberOfTradesAdded,
      ordersCount: fillPairs.length * 2
    }
  } catch (error) {
    logger.error('Failed to get Tradovate trades:', error)
    return { error: 'Failed to get trades' }
  }
}

/**
 * Updates the daily sync time for a Tradovate synchronization
 * @param accountId The account ID to update
 * @param utcTimeString The time to perform daily sync (ISO string with UTC time)
 */
export async function updateDailySyncTimeAction(
  accountId: string,
  utcTimeString: string | null
): Promise<{ success: boolean; error?: string }> {
  try {
    const userId = await getUserId()
    
    // Parse the UTC time string
    let syncDateTime: Date | null = null
    if (utcTimeString) {
      syncDateTime = new Date(utcTimeString)
    }
    
    // Update the synchronization record
    await prisma.connection.updateMany({
      where: {
        userId,
        service: 'tradovate',
        externalId: accountId
      },
      data: {
        // Clearing the interval keeps a single active schedule per connection.
        syncIntervalMinutes: null,
        dailySyncTime: syncDateTime
      }
    })
    
    return { success: true }
  } catch (error) {
    console.error('Error updating daily sync time:', error)
    return { success: false, error: 'Failed to update daily sync time' }
  }
}
