import { classifyConnectionError, ConnectionError } from '@/lib/connection-errors'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lookup as dnsLookup } from 'node:dns/promises'
import type { Socket } from 'node:net'
import protobuf from 'protobufjs'
import WebSocket, { type ClientOptions } from 'ws'
import {
  EXCHANGE_NOTIFY_FILL,
  ORDER_PLANT,
  PNL_PLANT,
  RithmicTemplateId,
} from './templates'
import type {
  RithmicProtocolAccount,
  RithmicProtocolAccountBalance,
  RithmicProtocolConnectResult,
  RithmicProtocolFill,
} from './types'
import { mapAccountPnLUpdateToBalance } from './balances'
import {
  type CapturedInstrumentSnapshot,
} from './instrument-position'
import {
  createInstrumentSnapshotSession,
  SNAPSHOT_SETTLE_MS,
} from './instrument-snapshot'
import {
  indexProductRmsCommissionRates,
  mapProductRmsCommissionRow,
  type ProductRmsCommissionRow,
} from './commission-rates'
import {
  getRithmicProtocolAppName,
  getRithmicProtocolAppVersion,
  normalizeGatewayUri,
} from './systems'
import { fillIdentityKey, markFillSource } from './dedupe-fills'
import { prepareRithmicProtocolFills } from './fill-ledger'
import { orderHistoryFallbackPlan } from './history-fallback'
import {
  SHOW_FILL_HISTORY_MAX_WINDOW_DAYS,
  replayWindowStartSsboe,
  resolveReplayLookbackDays,
} from './lookback'

/** Wall-clock budget for a full PnL snapshot sweep across a user's accounts. */
const PNL_SNAPSHOT_TOTAL_BUDGET_MS = 30_000
/** Per-message wait inside that sweep. */
const PNL_SNAPSHOT_MESSAGE_TIMEOUT_MS = 15_000

/** Proto dir next to this module — traced into Vercel/serverless via next.config. */
const PROTO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'proto')

const PROTO_FILES = [
  'base.proto',
  'request_login.proto',
  'response_login.proto',
  'request_logout.proto',
  'response_logout.proto',
  'request_heartbeat.proto',
  'response_heartbeat.proto',
  'request_rithmic_system_info.proto',
  'response_rithmic_system_info.proto',
  'request_rithmic_system_gateway_info.proto',
  'response_rithmic_system_gateway_info.proto',
  'request_login_info.proto',
  'response_login_info.proto',
  'request_account_list.proto',
  'response_account_list.proto',
  'request_product_rms_info.proto',
  'response_product_rms_info.proto',
  'request_pnl_position_snapshot.proto',
  'response_pnl_position_snapshot.proto',
  'account_pnl_position_update.proto',
  'instrument_pnl_position_update.proto',
  'request_show_order_history_dates.proto',
  'response_show_order_history_dates.proto',
  'request_show_order_history_summary.proto',
  'response_show_order_history_summary.proto',
  'request_show_fill_history.proto',
  'response_show_fill_history.proto',
  'request_replay_executions.proto',
  'response_replay_executions.proto',
  'exchange_order_notification.proto',
  'rithmic_order_notification.proto',
  'reject.proto',
]

let rootPromise: Promise<protobuf.Root> | null = null

function loadRoot(): Promise<protobuf.Root> {
  if (!rootPromise) {
    rootPromise = (async () => {
      const root = new protobuf.Root()
      for (const file of PROTO_FILES) {
        const full = path.join(PROTO_DIR, file)
        if (!fs.existsSync(full)) {
          throw new Error(`Missing Rithmic proto file: ${file}`)
        }
        await root.load(full, { keepCase: false })
      }
      return root
    })()
  }
  return rootPromise
}

function encodeMessage(
  root: protobuf.Root,
  typeName: string,
  payload: Record<string, unknown>,
): Buffer {
  const type = root.lookupType(typeName)
  const err = type.verify(payload)
  if (err) throw new Error(`${typeName} verify failed: ${err}`)
  const message = type.create(payload)
  return Buffer.from(type.encode(message).finish())
}

function decodeMessage<T extends object>(
  root: protobuf.Root,
  typeName: string,
  buf: Buffer,
): T {
  const type = root.lookupType(typeName)
  return type.toObject(type.decode(buf), {
    longs: Number,
    enums: Number,
    bytes: String,
    defaults: false,
  }) as T
}

function rpOk(rpCode: unknown): boolean {
  if (!Array.isArray(rpCode) || rpCode.length === 0) return false
  return String(rpCode[0]) === '0'
}

/** Rithmic rp_code `7 no data` — empty history window, not a hard failure. */
function rpIsNoData(rpCode: unknown): boolean {
  if (!Array.isArray(rpCode) || rpCode.length === 0) return false
  return String(rpCode[0]) === '7'
}

function rpMessage(rpCode: unknown): string {
  if (!Array.isArray(rpCode)) return 'Unknown Rithmic error'
  return rpCode.map(String).join(' ')
}

function remainingMessageWait(deadlineMs: number | undefined, fallbackMs = 60_000): number {
  if (deadlineMs == null) return fallbackMs
  return Math.max(1, Math.min(fallbackMs, deadlineMs - Date.now()))
}

function throwIfPastDeadline(deadlineMs: number | undefined): void {
  if (deadlineMs != null && Date.now() >= deadlineMs) {
    throw new Error('Timed out waiting for Rithmic message after 0ms')
  }
}

function messageWaitMs(deadlineMs: number | undefined, fallbackMs = 30_000): number {
  throwIfPastDeadline(deadlineMs)
  if (deadlineMs == null) return fallbackMs
  return remainingMessageWait(deadlineMs, fallbackMs)
}

/** Strip BOM / CR so GitHub secrets and pasted env values match the UI. */
export function sanitizeRithmicSecret(value: string): string {
  return value.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '').trim()
}

function forceIpv4(): boolean {
  const flag = process.env.RITHMIC_PROTOCOL_FORCE_IPV4?.trim().toLowerCase()
  return flag === '1' || flag === 'true'
}

/** Per-message inbound logs flood production (~250-line truncation). Opt in. */
function debugInboundTemplates(): boolean {
  const flag = process.env.RITHMIC_PROTOCOL_DEBUG_INBOUND?.trim().toLowerCase()
  return flag === '1' || flag === 'true'
}

function describeWebSocket(ws: WebSocket): string {
  const socket = (ws as unknown as { _socket?: Socket })._socket
  if (!socket) return 'socket=pending'
  return `remote=${socket.remoteAddress}:${socket.remotePort} local=${socket.localAddress}:${socket.localPort} family=${socket.remoteFamily}`
}

/**
 * Map a ResponseShowFillHistory row. Some plants populate `price` /
 * `avg_fill_price` without `fill_price` — accept any of the three.
 */
export type ShowFillHistoryRow = {
  accountId?: string
  fcmId?: string
  ibId?: string
  symbol?: string
  exchange?: string
  transactionType?: string | number
  price?: number
  fillPrice?: number
  fillSize?: number | string
  fillId?: string
  fillDate?: string
  fillTime?: string
  basketId?: string
  sequenceNumber?: string
  ssboe?: number
  usecs?: number
  avgFillPrice?: number
}

/** Additive observer for admin rebuilds. Ordinary callers omit it. */
export type FillHistoryObserve = {
  onRow?: (info: {
    decoded: ShowFillHistoryRow
    mapped: RithmicProtocolFill | null
  }) => void
  onComplete?: (info: {
    rpCode?: unknown
    noData: boolean
    ok: boolean
    fillCount: number
    rowAttempts: number
    hitCap: boolean
  }) => void
}

export function mapShowFillHistoryRow(
  decoded: ShowFillHistoryRow,
  fallbackAccountId: string,
  observe?: FillHistoryObserve['onRow'],
): RithmicProtocolFill | null {
  const mapped = mapShowFillHistoryRowUnobserved(decoded, fallbackAccountId)
  observe?.({ decoded, mapped })
  return mapped
}

function mapShowFillHistoryRowUnobserved(
  decoded: ShowFillHistoryRow,
  fallbackAccountId: string,
): RithmicProtocolFill | null {
  if (!decoded.symbol) return null
  const fillPrice = Number(
    decoded.fillPrice ?? decoded.avgFillPrice ?? decoded.price ?? NaN,
  )
  if (!Number.isFinite(fillPrice)) return null
  const fillSize = Number(decoded.fillSize ?? 0)
  if (!Number.isFinite(fillSize) || fillSize <= 0) return null

  return {
    accountId: decoded.accountId || fallbackAccountId,
    fcmId: decoded.fcmId,
    ibId: decoded.ibId,
    symbol: decoded.symbol,
    exchange: decoded.exchange,
    transactionType: String(decoded.transactionType ?? ''),
    fillPrice,
    fillSize,
    fillId: decoded.fillId,
    fillDate: decoded.fillDate,
    fillTime: decoded.fillTime,
    basketId: decoded.basketId,
    sequenceNumber: decoded.sequenceNumber,
    ssboe: decoded.ssboe,
    usecs: decoded.usecs,
    avgFillPrice:
      decoded.avgFillPrice != null ? Number(decoded.avgFillPrice) : undefined,
  }
}

type InboundMessage = {
  templateId: number
  raw: Buffer
}

/** `servername` is a TLS SNI option; @types/ws ClientOptions omits it. */
type RithmicWebSocketOptions = ClientOptions & { servername?: string }

export class RithmicProtocolClient {
  private ws: WebSocket | null = null
  private root: protobuf.Root | null = null
  private queue: InboundMessage[] = []
  private waiters: Array<{
    resolve: (msg: InboundMessage) => void
    reject: (err: Error) => void
    timeout: NodeJS.Timeout
  }> = []
  private closed = false
  private socketError: Error | undefined
  private inboundCount = 0
  private lastInboundTemplateId: number | undefined
  private gatewayUri = ''
  private sessionOpen = false
  peerAddress: string | undefined

  async connect(
    gatewayUri: string,
    options?: { pinAddress?: string; deadlineMs?: number },
  ): Promise<void> {
    this.root = await loadRoot()
    const uri = normalizeGatewayUri(gatewayUri)
    this.gatewayUri = uri
    this.inboundCount = 0
    this.lastInboundTemplateId = undefined
    this.closed = false
    this.socketError = undefined
    this.sessionOpen = false
    this.peerAddress = undefined

    const parsed = new URL(uri)
    const servername = parsed.hostname
    const pin = options?.pinAddress?.trim()
    const connectUrl = pin
      ? `wss://${pin.includes(':') ? `[${pin}]` : pin}:${parsed.port || '443'}`
      : uri

    try {
      const records = await dnsLookup(servername, { all: true })
      console.log(
        `[RITHMIC-PROTOCOL] dns ${servername} ${records.map((record) => `${record.family === 6 ? 'AAAA' : 'A'}:${record.address}`).join(' ') || '(none)'}`,
      )
    } catch (error) {
      console.warn(
        `[RITHMIC-PROTOCOL] dns ${servername} failed: ${error instanceof Error ? error.message : error}`,
      )
    }
    if (pin) {
      console.log(`[RITHMIC-PROTOCOL] pinning websocket to ${connectUrl} SNI=${servername}`)
    }

    throwIfPastDeadline(options?.deadlineMs)
    await new Promise<void>((resolve, reject) => {
      const socketOptions: RithmicWebSocketOptions = {
        // Rithmic samples disable cert verification for Protocol endpoints.
        rejectUnauthorized: false,
        // Compressed binary frames have been observed to stall some plants.
        perMessageDeflate: false,
        family: forceIpv4() ? 4 : undefined,
        servername,
      }
      const ws = new WebSocket(connectUrl, socketOptions)
      this.ws = ws
      const waitMs =
        options?.deadlineMs != null
          ? remainingMessageWait(options.deadlineMs)
          : null
      const timer =
        waitMs != null
          ? setTimeout(() => {
              cleanup()
              try {
                ws.terminate()
              } catch {
                ws.close()
              }
              reject(
                new Error(`Timed out waiting for Rithmic message after ${waitMs}ms`),
              )
            }, waitMs)
          : null

      const onError = (error: Error) => {
        const failure = classifyConnectionError(error)
        console.warn(
          `[RITHMIC-PROTOCOL] websocket error errorCode=${failure.code} upstreamCode=${failure.upstreamCode}`,
        )
        this.rejectWaiters(error)
        cleanup()
        reject(error)
      }
      const onOpen = () => {
        const socket = (ws as unknown as { _socket?: Socket })._socket
        this.peerAddress = socket?.remoteAddress
        console.log(`[RITHMIC-PROTOCOL] websocket open ${uri} ${describeWebSocket(ws)}`)
        cleanup()
        resolve()
      }
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        ws.off('open', onOpen)
      }

      ws.once('open', onOpen)
      ws.on('error', onError)

      ws.on('message', (data) => {
        try {
          const raw = Buffer.isBuffer(data)
            ? data
            : Buffer.from(data as ArrayBuffer)
          const base = decodeMessage<{ templateId: number }>(
            this.root!,
            'rti.Base',
            raw,
          )
          this.inboundCount += 1
          this.lastInboundTemplateId = base.templateId
          if (debugInboundTemplates()) {
            console.log(
              `[RITHMIC-PROTOCOL] inbound template=${base.templateId} bytes=${raw.length} n=${this.inboundCount}`,
            )
          }
          const msg: InboundMessage = {
            templateId: base.templateId,
            raw,
          }
          const waiter = this.waiters.shift()
          if (waiter) {
            clearTimeout(waiter.timeout)
            waiter.resolve(msg)
          } else {
            this.queue.push(msg)
          }
        } catch {
          this.rejectWaiters(new ConnectionError('BROKER_RESPONSE_INVALID', 'RITHMIC_DECODE_ERROR'))
        }
      })

      ws.on('close', (code, reason) => {
        this.closed = true
        const failure = classifyConnectionError(`Rithmic WebSocket closed (${code} ${reason.toString()})`)
        const socketError = new ConnectionError(failure.code, `RITHMIC_WS_${code}`)
        if (failure.code === 'BROKER_PERMISSION_DENIED') this.socketError = socketError
        // A normal close with nothing waiting is our own disconnect, not a failure.
        const expectedClose = this.waiters.length === 0 && (code === 1000 || code === 1005)
        console.log(
          expectedClose
            ? `[RITHMIC-PROTOCOL] websocket closed code=${code} inbound=${this.inboundCount}`
            : `[RITHMIC-PROTOCOL] websocket closed errorCode=${failure.code} upstreamCode=${socketError.upstreamCode} inbound=${this.inboundCount}`,
        )
        this.rejectWaiters(socketError)
        cleanup()
        reject(socketError)
      })
    })
  }

  private rejectWaiters(error: Error) {
    this.socketError ??= error
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timeout)
      waiter.reject(error)
    }
  }

  private async rejectedLogin(rpCode: unknown): Promise<never> {
    const failure = classifyConnectionError(`Rithmic login rejected: ${rpMessage(rpCode)}`)
    if (failure.code === 'BROKER_REJECTED' && this.ws && !this.closed) {
      // Some gateways follow an opaque ResponseLogin code with a close reason.
      const socket = this.ws
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          socket.off('close', finish)
          resolve()
        }
        const timer = setTimeout(finish, 150)
        socket.once('close', finish)
      })
    }
    const closeCode = classifyConnectionError(this.socketError).code
    const code = failure.code === 'BROKER_REJECTED' && closeCode === 'BROKER_PERMISSION_DENIED'
      ? closeCode
      : failure.code
    throw new ConnectionError(code, 'RITHMIC_LOGIN_REJECTED')
  }

  private takeQueued(): InboundMessage[] {
    const queued = this.queue
    this.queue = []
    return queued
  }

  private async nextMessage(timeoutMs = 30_000): Promise<InboundMessage> {
    if (this.queue.length > 0) {
      return this.queue.shift()!
    }
    if (this.socketError) throw this.socketError
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timeout === timeout)
        if (idx >= 0) this.waiters.splice(idx, 1)
        reject(
          new Error(
            `Timed out waiting for Rithmic message after ${timeoutMs}ms ` +
              `(inbound=${this.inboundCount}, queued=${this.queue.length}, ` +
              `lastTemplate=${this.lastInboundTemplateId ?? 'none'}, ` +
              `ws=${this.ws?.readyState ?? 'none'}, closed=${this.closed}, uri=${this.gatewayUri})`,
          ),
        )
      }, timeoutMs)
      this.waiters.push({ resolve, reject, timeout })
    })
  }

  private async send(typeName: string, payload: Record<string, unknown>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.root) {
      if (this.socketError) throw this.socketError
      throw new Error('Rithmic Protocol client is not connected')
    }
    const buf = encodeMessage(this.root, typeName, payload)
    console.log(
      `[RITHMIC-PROTOCOL] send ${typeName} template=${payload.templateId} bytes=${buf.length}`,
    )
    this.ws.send(buf, { binary: true })
  }

  async login(params: {
    systemName: string
    username: string
    password: string
    /** Defaults to ORDER_PLANT. Use PNL_PLANT for live account balances. */
    infraType?: number
    deadlineMs?: number
  }): Promise<{ fcmId?: string; ibId?: string; uniqueUserId?: string }> {
    const user = sanitizeRithmicSecret(params.username)
    const password = sanitizeRithmicSecret(params.password)
    await this.send('rti.RequestLogin', {
      templateId: RithmicTemplateId.LOGIN_REQUEST,
      templateVersion: '3.9',
      userMsg: ['deltalytix-login'],
      user,
      password,
      appName: getRithmicProtocolAppName(),
      appVersion: getRithmicProtocolAppVersion(),
      systemName: params.systemName.trim(),
      infraType: params.infraType ?? ORDER_PLANT,
    })
    console.log(
      `[RITHMIC-PROTOCOL] login sent system_len=${params.systemName.length} infra=${params.infraType ?? ORDER_PLANT} ` +
        `app=${getRithmicProtocolAppName()}@${getRithmicProtocolAppVersion()} ` +
        `user_len=${user.length} password_len=${password.length}`,
    )

    let msg: InboundMessage
    try {
      msg = await this.nextMessage(messageWaitMs(params.deadlineMs))
    } catch (error) {
      if (error instanceof ConnectionError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      const hint = process.env.GITHUB_ACTIONS
        ? ' Same IPv4 peer answered system-info; RequestLogin got zero bytes back. GitHub-hosted runners egress from Azure; in-app reconnect goes through Vercel. Rithmic does not offer a customer IP allowlist — this is a network path difference.'
        : ' Check system name, app name/version, password, and that this peer can complete Protocol login.'
      throw new Error(`Rithmic login got no ResponseLogin. ${detail}.${hint}`, { cause: error })
    }
    if (msg.templateId === RithmicTemplateId.REJECT) {
      const rejected = decodeMessage<{ rpCode?: string[] }>(
        this.root!,
        'rti.Reject',
        msg.raw,
      )
      return this.rejectedLogin(rejected.rpCode)
    }
    if (msg.templateId !== RithmicTemplateId.LOGIN_RESPONSE) {
      throw new Error(`Unexpected login response template ${msg.templateId}`)
    }
    const decoded = decodeMessage<{
      rpCode?: string[]
      fcmId?: string
      ibId?: string
      uniqueUserId?: string
    }>(this.root!, 'rti.ResponseLogin', msg.raw)

    if (!rpOk(decoded.rpCode)) {
      return this.rejectedLogin(decoded.rpCode)
    }

    this.sessionOpen = true
    return {
      fcmId: decoded.fcmId,
      ibId: decoded.ibId,
      uniqueUserId: decoded.uniqueUserId,
    }
  }

  async loginInfo(params?: { deadlineMs?: number }): Promise<{
    fcmId?: string
    ibId?: string
    userType?: number
  }> {
    await this.send('rti.RequestLoginInfo', {
      templateId: RithmicTemplateId.LOGIN_INFO_REQUEST,
      userMsg: ['deltalytix-login-info'],
    })
    const msg = await this.nextMessage(messageWaitMs(params?.deadlineMs))
    if (msg.templateId !== RithmicTemplateId.LOGIN_INFO_RESPONSE) {
      throw new Error(`Unexpected login info template ${msg.templateId}`)
    }
    const decoded = decodeMessage<{
      rpCode?: string[]
      fcmId?: string
      ibId?: string
      userType?: number
    }>(this.root!, 'rti.ResponseLoginInfo', msg.raw)
    if (!rpOk(decoded.rpCode)) {
      const failure = classifyConnectionError(rpMessage(decoded.rpCode))
      throw new ConnectionError(failure.code === 'UNKNOWN' ? 'BROKER_REJECTED' : failure.code, 'RITHMIC_LOGIN_INFO_REJECTED')
    }
    return {
      fcmId: decoded.fcmId,
      ibId: decoded.ibId,
      userType: decoded.userType,
    }
  }

  async listAccounts(params: {
    fcmId?: string
    ibId?: string
    userType?: number
    deadlineMs?: number
  }): Promise<RithmicProtocolAccount[]> {
    const requestUserType = params.userType ?? 3
    await this.send('rti.RequestAccountList', {
      templateId: RithmicTemplateId.ACCOUNT_LIST_REQUEST,
      userMsg: ['deltalytix-accounts'],
      fcmId: params.fcmId,
      ibId: params.ibId,
      userType: requestUserType,
    })

    const accounts: RithmicProtocolAccount[] = []
    for (;;) {
      const msg = await this.nextMessage(messageWaitMs(params.deadlineMs))
      if (msg.templateId === RithmicTemplateId.ACCOUNT_LIST_RESPONSE) {
        const decoded = decodeMessage<{
          rpCode?: string[]
          rqHandlerRpCode?: string[]
          accountId?: string
          accountName?: string
          fcmId?: string
          ibId?: string
          accountCurrency?: string
        }>(this.root!, 'rti.ResponseAccountList', msg.raw)


        if (decoded.accountId) {
          accounts.push({
            accountId: decoded.accountId,
            accountName: decoded.accountName,
            fcmId: decoded.fcmId,
            ibId: decoded.ibId,
            currency: decoded.accountCurrency,
          })
        }

        // Final response carries rp_code; intermediate rows use rq_handler_rp_code.
        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (!rpOk(decoded.rpCode)) {
            const failure = classifyConnectionError(rpMessage(decoded.rpCode))
            throw new ConnectionError(failure.code === 'UNKNOWN' ? 'BROKER_REJECTED' : failure.code, 'RITHMIC_ACCOUNT_LIST_REJECTED')
          }
          break
        }
        continue
      }

      if (msg.templateId === RithmicTemplateId.REJECT) {
        throw new ConnectionError('BROKER_REJECTED', 'RITHMIC_ACCOUNT_LIST_REJECTED')
      }

      // Ignore unrelated push messages during account list.
    }


    return accounts
  }

  /**
   * Product RMS rows (template 306/307), including per-product commission_fill_rate.
   * Same source as R | API+ ProductRmsListInfo / the Orders CSV Commission Fill Rate.
   */
  async getProductRmsInfo(params: {
    fcmId?: string
    ibId?: string
    accountId: string
    deadlineMs?: number
  }): Promise<ProductRmsCommissionRow[]> {
    await this.send('rti.RequestProductRmsInfo', {
      templateId: RithmicTemplateId.PRODUCT_RMS_INFO_REQUEST,
      userMsg: [`deltalytix-product-rms-${params.accountId}`],
      fcmId: params.fcmId,
      ibId: params.ibId,
      accountId: params.accountId,
    })

    const rows: ProductRmsCommissionRow[] = []
    for (;;) {
      const msg = await this.nextMessage(messageWaitMs(params.deadlineMs))
      if (msg.templateId === RithmicTemplateId.PRODUCT_RMS_INFO_RESPONSE) {
        const decoded = decodeMessage<{
          rpCode?: string[]
          accountId?: string
          productCode?: string
          commissionFillRate?: number
          presenceBits?: number
        }>(this.root!, 'rti.ResponseProductRmsInfo', msg.raw)

        const mapped = mapProductRmsCommissionRow({
          accountId: decoded.accountId || params.accountId,
          productCode: decoded.productCode,
          commissionFillRate: decoded.commissionFillRate,
          presenceBits: decoded.presenceBits,
        })
        if (mapped) rows.push(mapped)

        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (rpIsNoData(decoded.rpCode)) break
          if (!rpOk(decoded.rpCode)) {
            throw new Error(
              `Product RMS info failed: ${rpMessage(decoded.rpCode)}`,
            )
          }
          break
        }
        continue
      }

      if (msg.templateId === RithmicTemplateId.REJECT) {
        throw new Error('Product RMS info rejected by Rithmic')
      }

      if (
        msg.templateId === RithmicTemplateId.HEARTBEAT_RESPONSE ||
        msg.templateId === RithmicTemplateId.RITHMIC_ORDER_NOTIFICATION
      ) {
        continue
      }
    }

    return rows
  }

  /**
   * PnL plant: request an account balance / PnL snapshot (template 402).
   * Collects AccountPnLPositionUpdate (451) until ResponsePnLPositionSnapshot (403).
   */
  async getAccountPnLSnapshots(params: {
    fcmId?: string
    ibId?: string
    accountIds: string[]
    /** Wall-clock budget for the whole sweep, not per account. */
    deadlineMs?: number
  }): Promise<RithmicProtocolAccountBalance[]> {
    const balancesByAccountId = new Map<string, RithmicProtocolAccountBalance>()
    const deadline =
      Date.now() + (params.deadlineMs ?? PNL_SNAPSHOT_TOTAL_BUDGET_MS)

    for (const accountId of params.accountIds) {
      if (!accountId?.trim()) continue

      // Accounts are swept sequentially, so one silent account must not be
      // allowed to burn the budget of every account behind it.
      if (Date.now() >= deadline) {
        console.warn(
          '[RITHMIC-PROTOCOL] PnL snapshot budget exhausted, skipping remaining accounts',
        )
        break
      }

      try {
        await this.send('rti.RequestPnLPositionSnapshot', {
          templateId: RithmicTemplateId.PNL_POSITION_SNAPSHOT_REQUEST,
          userMsg: [`deltalytix-pnl-${accountId}`],
          fcmId: params.fcmId,
          ibId: params.ibId,
          accountId,
        })
      } catch (error) {
        console.warn(
          `[RITHMIC-PROTOCOL] PnL snapshot send failed for ${accountId}, returning balances collected so far`,
          error,
        )
        break
      }

      let outOfTime = false
      let socketClosed = false
      try {
        for (;;) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) {
            outOfTime = true
            break
          }

          const msg = await this.nextMessage(
            Math.min(PNL_SNAPSHOT_MESSAGE_TIMEOUT_MS, remaining),
          )

          if (msg.templateId === RithmicTemplateId.ACCOUNT_PNL_POSITION_UPDATE) {
            const decoded = decodeMessage<{
              accountId?: string
              fcmId?: string
              ibId?: string
              accountBalance?: string | number
              cashOnHand?: string | number
              marginBalance?: string | number
              availableBuyingPower?: string | number
              openPositionPnl?: string | number
              closedPositionPnl?: string | number
              dayPnl?: string | number
            }>(this.root!, 'rti.AccountPnLPositionUpdate', msg.raw)
            const balance = mapAccountPnLUpdateToBalance(decoded)
            if (balance) {
              balancesByAccountId.set(balance.account_id, balance)
            }
            continue
          }

          if (msg.templateId === RithmicTemplateId.INSTRUMENT_PNL_POSITION_UPDATE) {
            // Instrument rows arrive interleaved with account snapshots — ignore.
            continue
          }

          if (msg.templateId === RithmicTemplateId.PNL_POSITION_SNAPSHOT_RESPONSE) {
            const decoded = decodeMessage<{ rpCode?: string[] }>(
              this.root!,
              'rti.ResponsePnLPositionSnapshot',
              msg.raw,
            )
            if (
              Array.isArray(decoded.rpCode) &&
              decoded.rpCode.length > 0 &&
              !rpOk(decoded.rpCode) &&
              !rpIsNoData(decoded.rpCode)
            ) {
              console.warn(
                `[RITHMIC-PROTOCOL] PnL snapshot failed for ${accountId}: ${rpMessage(decoded.rpCode)}`,
              )
            }
            break
          }

          if (msg.templateId === RithmicTemplateId.REJECT) {
            console.warn(
              `[RITHMIC-PROTOCOL] PnL snapshot rejected for account ${accountId}`,
            )
            break
          }

          // Ignore heartbeats / unrelated pushes during the snapshot.
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        socketClosed = message.includes('WebSocket closed')
        console.warn(
          `[RITHMIC-PROTOCOL] PnL snapshot interrupted for ${accountId}, keeping earlier balances`,
          error,
        )
        if (socketClosed) break
        continue
      }

      if (outOfTime) {
        console.warn(
          `[RITHMIC-PROTOCOL] PnL snapshot budget exhausted while waiting on ${accountId}`,
        )
        break
      }
    }

    return [...balancesByAccountId.values()]
  }

  /**
   * Admin-only: same 402 snapshot as balances, but keeps
   * InstrumentPnLPositionUpdate (450) `net_quantity` per exact symbol.
   * Ordinary sync does not call this. Incomplete, rejected, or timed-out
   * accounts are named so a rebuild can refuse instead of inferring flat.
   */
  async getInstrumentPnLSnapshots(params: {
    fcmId?: string
    ibId?: string
    accountIds: string[]
    accounts?: Array<{ accountId: string; fcmId?: string; ibId?: string }>
    /** Absolute wall-clock deadline (Date.now() comparison), not a duration. */
    deadlineMs?: number
  }): Promise<CapturedInstrumentSnapshot> {
    const needed = [...new Set(params.accountIds.map((id) => id.trim()).filter(Boolean))]
    const capturedAtMs = Date.now()
    const deadline = params.deadlineMs ?? Date.now() + PNL_SNAPSHOT_TOTAL_BUDGET_MS
    const empty: CapturedInstrumentSnapshot = {
      positions: [],
      complete: false,
      reason: 'no_accounts',
      capturedAtMs,
      capturedUntilMs: capturedAtMs,
      noDataAccountIds: [],
      incompleteAccountIds: [],
      rejectedAccountIds: [],
      missingAccountIds: [],
      evidenceAccountIds: [],
      requestedAccountIds: needed,
      malformedAccountIds: [],
      lateInstrumentAccountIds: [],
    }
    if (needed.length === 0) return empty

    // Admin rebuild snapshots one trading account. Extra ids are incomplete.
    const accountId = needed[0]
    const session = createInstrumentSnapshotSession(accountId)
    if (needed.length > 1) {
      session.markIncomplete('extra_accounts')
    }

    if (Date.now() >= deadline) {
      session.markIncomplete('timeout')
      return session.finish(capturedAtMs)
    }

    const plant = params.accounts?.find((account) => account.accountId === accountId)
    try {
      await this.send('rti.RequestPnLPositionSnapshot', {
        templateId: RithmicTemplateId.PNL_POSITION_SNAPSHOT_REQUEST,
        userMsg: [`deltalytix-admin-pnl-${accountId}`],
        fcmId: plant?.fcmId || params.fcmId,
        ibId: plant?.ibId || params.ibId,
        accountId,
      })
    } catch (error) {
      session.markIncomplete('send_failed')
      console.warn(
        `[RITHMIC-PROTOCOL] Instrument PnL snapshot send failed for ${accountId}`,
        error,
      )
      return session.finish(capturedAtMs)
    }

    const ingest = (msg: InboundMessage) => {
      if (msg.templateId === RithmicTemplateId.ACCOUNT_PNL_POSITION_UPDATE) {
        const decoded = decodeMessage<{
          accountId?: string
          netQuantity?: number | string
          openPositionQuantity?: number | string
          buyQty?: number | string
          sellQty?: number | string
          fillBuyQty?: number | string
          fillSellQty?: number | string
        }>(this.root!, 'rti.AccountPnLPositionUpdate', msg.raw)
        session.accountPnL(decoded.accountId, decoded.netQuantity, {
          openPositionQuantity: decoded.openPositionQuantity,
          buyQty: decoded.buyQty,
          sellQty: decoded.sellQty,
          fillBuyQty: decoded.fillBuyQty,
          fillSellQty: decoded.fillSellQty,
        })
        return 'continue' as const
      }
      if (msg.templateId === RithmicTemplateId.INSTRUMENT_PNL_POSITION_UPDATE) {
        const decoded = decodeMessage<{
          accountId?: string
          fcmId?: string
          ibId?: string
          symbol?: string
          exchange?: string
          netQuantity?: number | string
          isSnapshot?: boolean
        }>(this.root!, 'rti.InstrumentPnLPositionUpdate', msg.raw)
        session.instrumentPnL(decoded)
        return 'continue' as const
      }
      if (msg.templateId === RithmicTemplateId.PNL_POSITION_SNAPSHOT_RESPONSE) {
        const decoded = decodeMessage<{ rpCode?: string[] }>(
          this.root!,
          'rti.ResponsePnLPositionSnapshot',
          msg.raw,
        )
        session.snapshotResponse(decoded.rpCode)
        return 'complete' as const
      }
      if (msg.templateId === RithmicTemplateId.REJECT) {
        session.reject()
        return 'reject' as const
      }
      return 'continue' as const
    }

    try {
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          session.markIncomplete('timeout')
          break
        }
        const msg = await this.nextMessage(
          Math.min(PNL_SNAPSHOT_MESSAGE_TIMEOUT_MS, remaining),
        )
        const status = ingest(msg)
        if (status === 'complete') {
          for (const extra of this.takeQueued()) ingest(extra)
          const settleUntil = Math.min(deadline, Date.now() + SNAPSHOT_SETTLE_MS)
          while (Date.now() < settleUntil) {
            try {
              const extra = await this.nextMessage(
                Math.max(1, settleUntil - Date.now()),
              )
              ingest(extra)
            } catch {
              break
            }
          }
          break
        }
        if (status === 'reject') break
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      session.markIncomplete(
        message.includes('WebSocket closed') ? 'socket_closed' : 'interrupted',
      )
      console.warn(
        `[RITHMIC-PROTOCOL] Instrument PnL snapshot interrupted for ${accountId}`,
        error,
      )
    }

    return session.finish(capturedAtMs)
  }

  /**
   * Fetch fills via ShowFillHistory (template 3512).
   * Prefer trade_date index (YYYYMMDD ints).
   */
  async getFillHistory(params: {
    fcmId?: string
    ibId?: string
    accountId: string
    startDateYyyymmdd: number
    endDateYyyymmdd: number
    maxRecords?: number
    observe?: FillHistoryObserve
    /** Admin-only remaining budget. Ordinary callers omit this (60s/message). */
    deadlineMs?: number
  }): Promise<RithmicProtocolFill[]> {
    const maxRecordCount = Math.min(params.maxRecords ?? 10_000, 10_000)
    await this.send('rti.RequestShowFillHistory', {
      templateId: RithmicTemplateId.SHOW_FILL_HISTORY_REQUEST,
      userMsg: ['deltalytix-fill-history'],
      fcmId: params.fcmId,
      ibId: params.ibId,
      accountId: params.accountId,
      indexFormat: 'trade_date',
      startIndex: params.startDateYyyymmdd,
      finishIndex: params.endDateYyyymmdd,
      maxRecordCount,
    })

    const fills: RithmicProtocolFill[] = []
    let rowAttempts = 0

    const finish = (rpCode: unknown, ok: boolean, noData: boolean) => {
      params.observe?.onComplete?.({
        rpCode,
        noData,
        ok,
        fillCount: fills.length,
        rowAttempts,
        hitCap: rowAttempts >= maxRecordCount,
      })
    }

    for (;;) {
      throwIfPastDeadline(params.deadlineMs)
      const msg = await this.nextMessage(remainingMessageWait(params.deadlineMs))

      if (msg.templateId === RithmicTemplateId.SHOW_FILL_HISTORY_RESPONSE) {
        const decoded = decodeMessage<ShowFillHistoryRow & {
          rpCode?: string[]
          rqHandlerRpCode?: string[]
        }>(this.root!, 'rti.ResponseShowFillHistory', msg.raw)

        const mapped = mapShowFillHistoryRow(
          decoded,
          params.accountId,
          params.observe?.onRow,
        )
        if (decoded.symbol || mapped) rowAttempts += 1
        if (mapped) fills.push(mapped)

        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (rpOk(decoded.rpCode) || rpIsNoData(decoded.rpCode)) {
            finish(decoded.rpCode, rpOk(decoded.rpCode), rpIsNoData(decoded.rpCode))
            break
          }
          finish(decoded.rpCode, false, false)
          throw new Error(`Fill history failed: ${rpMessage(decoded.rpCode)}`)
        }
        continue
      }

      // Some plants emit fills only as exchange notifications on this stream.
      // Keep them; account + trade-date + fill_id dedupe collapses twins of
      // ResponseShowFillHistory (string BUY/SELL vs enum 1/2).
      if (msg.templateId === RithmicTemplateId.EXCHANGE_ORDER_NOTIFICATION) {
        const fill = this.decodeExchangeFill(
          msg.raw,
          params.accountId,
          params.observe?.onRow,
        )
        if (fill) {
          rowAttempts += 1
          fills.push(fill)
        }
        continue
      }

      if (msg.templateId === RithmicTemplateId.REJECT) {
        finish(undefined, false, false)
        throw new Error('Fill history rejected by Rithmic')
      }

      if (
        msg.templateId === RithmicTemplateId.HEARTBEAT_RESPONSE ||
        msg.templateId === RithmicTemplateId.RITHMIC_ORDER_NOTIFICATION
      ) {
        continue
      }
    }

    return fills
  }

  /**
   * Replay recent executions (template 3506). On Rithmic Test, same-day fills often
   * appear here before ShowFillHistory / order-history dates publish the trade date.
   */
  async replayExecutions(params: {
    fcmId?: string
    ibId?: string
    accountId: string
    startSsboe: number
    finishSsboe: number
    observe?: FillHistoryObserve
    deadlineMs?: number
  }): Promise<RithmicProtocolFill[]> {
    await this.send('rti.RequestReplayExecutions', {
      templateId: RithmicTemplateId.REPLAY_EXECUTIONS_REQUEST,
      userMsg: ['deltalytix-replay-executions'],
      fcmId: params.fcmId,
      ibId: params.ibId,
      accountId: params.accountId,
      startIndex: params.startSsboe,
      finishIndex: params.finishSsboe,
    })

    const fills: RithmicProtocolFill[] = []
    for (;;) {
      throwIfPastDeadline(params.deadlineMs)
      const msg = await this.nextMessage(remainingMessageWait(params.deadlineMs))

      if (msg.templateId === RithmicTemplateId.EXCHANGE_ORDER_NOTIFICATION) {
        const fill = this.decodeExchangeFill(
          msg.raw,
          params.accountId,
          params.observe?.onRow,
        )
        if (fill) fills.push(fill)
        continue
      }

      if (msg.templateId === RithmicTemplateId.REPLAY_EXECUTIONS_RESPONSE) {
        const decoded = decodeMessage<{ rpCode?: string[] }>(
          this.root!,
          'rti.ResponseReplayExecutions',
          msg.raw,
        )
        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (rpOk(decoded.rpCode) || rpIsNoData(decoded.rpCode)) {
            break
          }
          throw new Error(
            `Replay executions failed: ${rpMessage(decoded.rpCode)}`,
          )
        }
        continue
      }

      if (msg.templateId === RithmicTemplateId.REJECT) {
        throw new Error('Replay executions rejected by Rithmic')
      }

      if (
        msg.templateId === RithmicTemplateId.HEARTBEAT_RESPONSE ||
        msg.templateId === RithmicTemplateId.RITHMIC_ORDER_NOTIFICATION
      ) {
        continue
      }
    }

    return fills
  }

  /**
   * Fallback: list history dates then pull summary fills via exchange notifications.
   */
  async getFillsViaOrderHistory(params: {
    fcmId?: string
    ibId?: string
    accountId: string
    startDateYyyymmdd: string
    observe?: FillHistoryObserve
    onHistoryDates?: (dates: string[]) => void
    /** Admin-only: return after listing dates; summaries still filter to start. */
    datesOnly?: boolean
    deadlineMs?: number
  }): Promise<RithmicProtocolFill[]> {
    await this.send('rti.RequestShowOrderHistoryDates', {
      templateId: RithmicTemplateId.SHOW_ORDER_HISTORY_DATES_REQUEST,
      userMsg: ['deltalytix-history-dates'],
    })

    const dates: string[] = []
    for (;;) {
      throwIfPastDeadline(params.deadlineMs)
      const msg = await this.nextMessage(remainingMessageWait(params.deadlineMs, 30_000))
      if (msg.templateId !== RithmicTemplateId.SHOW_ORDER_HISTORY_DATES_RESPONSE) {
        continue
      }
      const decoded = decodeMessage<{
        rpCode?: string[]
        date?: string[]
      }>(this.root!, 'rti.ResponseShowOrderHistoryDates', msg.raw)
      if (Array.isArray(decoded.date)) {
        dates.push(...decoded.date.map(String))
      }
        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (rpIsNoData(decoded.rpCode)) {
            break
          }
          if (!rpOk(decoded.rpCode)) {
            throw new Error(`History dates failed: ${rpMessage(decoded.rpCode)}`)
          }
        break
      }
    }

    const allDates = dates.map(String).sort()
    params.onHistoryDates?.(allDates)
    if (params.datesOnly) return []

    const filtered = allDates.filter(
      (d) => d.replace(/-/g, '') >= params.startDateYyyymmdd,
    )

    const fills: RithmicProtocolFill[] = []
    for (const date of filtered) {
      const dayFills = await this.getOrderHistorySummaryFills({
        ...params,
        date: date.replace(/-/g, ''),
        observe: params.observe,
        deadlineMs: params.deadlineMs,
      })
      fills.push(...dayFills)
    }
    return fills
  }

  private async getOrderHistorySummaryFills(params: {
    fcmId?: string
    ibId?: string
    accountId: string
    date: string
    observe?: FillHistoryObserve
    deadlineMs?: number
  }): Promise<RithmicProtocolFill[]> {
    await this.send('rti.RequestShowOrderHistorySummary', {
      templateId: RithmicTemplateId.SHOW_ORDER_HISTORY_SUMMARY_REQUEST,
      userMsg: ['deltalytix-history-summary'],
      fcmId: params.fcmId,
      ibId: params.ibId,
      accountId: params.accountId,
      date: params.date,
    })

    const fills: RithmicProtocolFill[] = []
    for (;;) {
      throwIfPastDeadline(params.deadlineMs)
      const msg = await this.nextMessage(remainingMessageWait(params.deadlineMs))

      if (msg.templateId === RithmicTemplateId.EXCHANGE_ORDER_NOTIFICATION) {
        const fill = this.decodeExchangeFill(
          msg.raw,
          params.accountId,
          params.observe?.onRow,
        )
        if (fill) fills.push(fill)
        continue
      }

      if (
        msg.templateId === RithmicTemplateId.SHOW_ORDER_HISTORY_SUMMARY_RESPONSE
      ) {
        const decoded = decodeMessage<{ rpCode?: string[] }>(
          this.root!,
          'rti.ResponseShowOrderHistorySummary',
          msg.raw,
        )
        if (Array.isArray(decoded.rpCode) && decoded.rpCode.length > 0) {
          if (rpIsNoData(decoded.rpCode)) {
            break
          }
          if (!rpOk(decoded.rpCode)) {
            throw new Error(
              `Order history summary failed: ${rpMessage(decoded.rpCode)}`,
            )
          }
          break
        }
        continue
      }

      if (msg.templateId === RithmicTemplateId.REJECT) {
        throw new Error('Order history summary rejected')
      }
    }
    return fills
  }

  private decodeExchangeFill(
    raw: Buffer,
    fallbackAccountId: string,
    observe?: FillHistoryObserve['onRow'],
  ): RithmicProtocolFill | null {
    const decoded = decodeMessage<{
      notifyType?: number | string
      reportType?: string
      isSnapshot?: boolean
      accountId?: string
      fcmId?: string
      ibId?: string
      symbol?: string
      exchange?: string
      transactionType?: number | string
      fillPrice?: number
      fillSize?: number
      fillId?: string
      fillDate?: string
      fillTime?: string
      basketId?: string
      sequenceNumber?: string
      ssboe?: number
      usecs?: number
      avgFillPrice?: number
      price?: number
      quantity?: number
    }>(this.root!, 'rti.ExchangeOrderNotification', raw)

    if (decoded.notifyType != null) {
      const notify = decoded.notifyType
      const isFill =
        notify === EXCHANGE_NOTIFY_FILL ||
        String(notify).toUpperCase() === 'FILL'
      if (!isFill) return null
    } else if (
      decoded.reportType != null &&
      String(decoded.reportType).toLowerCase() !== 'fill'
    ) {
      return null
    }

    const fillPrice = Number(decoded.fillPrice ?? decoded.avgFillPrice ?? decoded.price ?? 0)
    const fillSize = Number(decoded.fillSize ?? decoded.quantity ?? 0)
    const mapped =
      decoded.symbol && fillPrice && fillSize
        ? {
            accountId: decoded.accountId || fallbackAccountId,
            fcmId: decoded.fcmId,
            ibId: decoded.ibId,
            symbol: decoded.symbol,
            exchange: decoded.exchange,
            transactionType: String(decoded.transactionType ?? ''),
            fillPrice,
            fillSize,
            fillId: decoded.fillId,
            fillDate: decoded.fillDate,
            fillTime: decoded.fillTime,
            basketId: decoded.basketId,
            sequenceNumber: decoded.sequenceNumber,
            ssboe: decoded.ssboe,
            usecs: decoded.usecs,
            avgFillPrice:
              decoded.avgFillPrice != null ? Number(decoded.avgFillPrice) : undefined,
          }
        : null
    observe?.({
      decoded: {
        accountId: decoded.accountId,
        fcmId: decoded.fcmId,
        ibId: decoded.ibId,
        symbol: decoded.symbol,
        exchange: decoded.exchange,
        transactionType: decoded.transactionType,
        price: decoded.price,
        fillPrice: decoded.fillPrice,
        fillSize: decoded.fillSize ?? decoded.quantity,
        fillId: decoded.fillId,
        fillDate: decoded.fillDate,
        fillTime: decoded.fillTime,
        basketId: decoded.basketId,
        sequenceNumber: decoded.sequenceNumber,
        ssboe: decoded.ssboe,
        usecs: decoded.usecs,
        avgFillPrice: decoded.avgFillPrice,
      },
      mapped,
    })
    return mapped
  }

  /**
   * Pre-login probe: RequestRithmicSystemInfo → list of system_name values.
   * Rithmic expects this on a short-lived connection before RequestLogin.
   */
  async requestSystemInfo(deadlineMs?: number): Promise<string[]> {
    await this.send('rti.RequestRithmicSystemInfo', {
      templateId: RithmicTemplateId.RITHMIC_SYSTEM_INFO_REQUEST,
      userMsg: ['deltalytix-system-info'],
    })
    const msg = await this.nextMessage(messageWaitMs(deadlineMs))
    if (msg.templateId !== RithmicTemplateId.RITHMIC_SYSTEM_INFO_RESPONSE) {
      throw new Error(`Unexpected system info template ${msg.templateId}`)
    }
    const decoded = decodeMessage<{
      rpCode?: string[]
      systemName?: string[]
    }>(this.root!, 'rti.ResponseRithmicSystemInfo', msg.raw)
    if (!rpOk(decoded.rpCode)) {
      throw new Error(`System info failed: ${rpMessage(decoded.rpCode)}`)
    }
    return Array.isArray(decoded.systemName)
      ? decoded.systemName.map(String).filter(Boolean)
      : []
  }

  async logout(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.root) return
    try {
      await this.send('rti.RequestLogout', {
        templateId: RithmicTemplateId.LOGOUT_REQUEST,
        userMsg: ['deltalytix-logout'],
      })
    } catch {
      // ignore logout errors
    }
  }

  /** Close the socket without sending Logout (used for pre-login probes). */
  async disconnect(): Promise<void> {
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.closed = true
  }

  async close(): Promise<void> {
    if (this.sessionOpen) {
      await this.logout()
      this.sessionOpen = false
    }
    await this.disconnect()
  }
}

/**
 * Open a short-lived websocket, ask for available system names, then close.
 * Matches Rithmic's recommended pre-login sequence.
 */
export async function fetchAvailableSystems(
  gatewayUri: string,
  deadlineMs?: number,
): Promise<{ systems: string[]; peerAddress?: string }> {
  const client = new RithmicProtocolClient()
  try {
    await client.connect(gatewayUri, { deadlineMs })
    const systems = await client.requestSystemInfo(deadlineMs)
    return { systems, peerAddress: client.peerAddress }
  } finally {
    await client.disconnect()
  }
}

export async function connectAndListAccounts(params: {
  gatewayUri: string
  systemName: string
  username: string
  password: string
  pinAddress?: string
  deadlineMs?: number
}): Promise<RithmicProtocolConnectResult> {
  const client = new RithmicProtocolClient()
  let step: 'credentials_submit' | 'account_fetch' = 'credentials_submit'
  try {
    await client.connect(params.gatewayUri, {
      pinAddress: params.pinAddress,
      deadlineMs: params.deadlineMs,
    })
    const login = await client.login({
      systemName: params.systemName,
      username: params.username,
      password: params.password,
      deadlineMs: params.deadlineMs,
    })
    step = 'account_fetch'
    const info = await client.loginInfo({ deadlineMs: params.deadlineMs })
    const accounts = await client.listAccounts({
      fcmId: info.fcmId || login.fcmId,
      ibId: info.ibId || login.ibId,
      userType: info.userType,
      deadlineMs: params.deadlineMs,
    })
    return {
      accounts,
      fcmId: info.fcmId || login.fcmId,
      ibId: info.ibId || login.ibId,
      uniqueUserId: login.uniqueUserId,
    }
  } catch (error) {
    const failure = classifyConnectionError(error, step)
    throw new ConnectionError(failure.code, failure.upstreamCode, step)
  } finally {
    await client.close()
  }
}

/**
 * Product RMS commission_fill_rate per account, without pulling fill history.
 * Used by Protocol e2e and as the same Order-plant call sync uses.
 */
export async function fetchProductCommissionRates(params: {
  gatewayUri: string
  systemName: string
  username: string
  password: string
  fcmId?: string
  ibId?: string
  accountIds: string[]
  accounts?: Array<{ accountId: string; fcmId?: string; ibId?: string }>
  pinAddress?: string
}): Promise<{
  rates: Map<string, number>
  rows: ProductRmsCommissionRow[]
  uniqueUserId?: string
  accounts: RithmicProtocolAccount[]
}> {
  const client = new RithmicProtocolClient()
  try {
    console.log(
      `[RITHMIC-PROTOCOL] Product RMS connect gateway=${params.gatewayUri} system=${params.systemName} pin=${params.pinAddress ?? '(dns)'}`,
    )
    await client.connect(params.gatewayUri, { pinAddress: params.pinAddress })
    const login = await client.login({
      systemName: params.systemName,
      username: params.username,
      password: params.password,
    })
    const info = await client.loginInfo()
    const loginFcmId = params.fcmId || info.fcmId || login.fcmId
    const loginIbId = params.ibId || info.ibId || login.ibId
    console.log(
      `[RITHMIC-PROTOCOL] Product RMS login ok unique_user_id=${login.uniqueUserId ?? '(none)'} fcm=${loginFcmId ?? '(none)'} ib=${loginIbId ?? '(none)'}`,
    )
    const listed = await client.listAccounts({
      fcmId: loginFcmId,
      ibId: loginIbId,
      userType: info.userType,
    })
    console.log(
      `[RITHMIC-PROTOCOL] Product RMS listed ${listed.length} account(s): ${listed.map((account) => account.accountId).join(', ') || '(none)'}`,
    )
    const accountMeta = new Map(
      [...(params.accounts ?? []), ...listed].map((account) => [
        account.accountId,
        account,
      ]),
    )
    const accountIds =
      params.accountIds.length > 0
        ? params.accountIds
        : listed.map((account) => account.accountId)

    const rows: ProductRmsCommissionRow[] = []
    for (const accountId of accountIds) {
      const meta = accountMeta.get(accountId)
      const productRms = await client.getProductRmsInfo({
        fcmId: meta?.fcmId || loginFcmId,
        ibId: meta?.ibId || loginIbId,
        accountId,
      })
      rows.push(...productRms)
      console.log(
        `[RITHMIC-PROTOCOL] Product RMS for ${accountId}: ${productRms.length} commission rate(s)` +
          (productRms.length > 0
            ? ` (${productRms.map((row) => `${row.productCode}=${row.commissionFillRate}`).join(', ')})`
            : ''),
      )
    }

    return {
      rates: indexProductRmsCommissionRates(rows),
      rows,
      uniqueUserId: login.uniqueUserId,
      accounts: listed,
    }
  } finally {
    await client.close()
  }
}

/**
 * Live account balances via the Protocol PnL plant (AccountPnLPositionUpdate).
 * Uses a dedicated PNL_PLANT login — separate from ORDER_PLANT fill sync.
 */
export async function fetchAccountBalances(params: {
  gatewayUri: string
  systemName: string
  username: string
  password: string
  fcmId?: string
  ibId?: string
  accountIds: string[]
  /** Wall-clock budget for the snapshot sweep once logged in. */
  deadlineMs?: number
}): Promise<{
  balances: RithmicProtocolAccountBalance[]
  fcmId?: string
  ibId?: string
}> {
  const accountIds = [...new Set(params.accountIds.map((id) => id.trim()).filter(Boolean))]
  if (accountIds.length === 0) {
    return { balances: [], fcmId: params.fcmId, ibId: params.ibId }
  }

  const client = new RithmicProtocolClient()
  try {
    await client.connect(params.gatewayUri)
    const login = await client.login({
      systemName: params.systemName,
      username: params.username,
      password: params.password,
      infraType: PNL_PLANT,
    })
    const fcmId = params.fcmId || login.fcmId
    const ibId = params.ibId || login.ibId
    const balances = await client.getAccountPnLSnapshots({
      fcmId,
      ibId,
      accountIds,
      deadlineMs: params.deadlineMs,
    })
    return { balances, fcmId, ibId }
  } finally {
    await client.close()
  }
}

/**
 * Admin-only live per-symbol net via the Protocol PnL plant
 * (InstrumentPnLPositionUpdate.net_quantity). Dedicated PNL_PLANT login —
 * ordinary sync does not call this.
 */
export async function fetchInstrumentPositions(params: {
  gatewayUri: string
  systemName: string
  username: string
  password: string
  fcmId?: string
  ibId?: string
  accountIds: string[]
  accounts?: Array<{ accountId: string; fcmId?: string; ibId?: string }>
  deadlineMs?: number
}): Promise<CapturedInstrumentSnapshot & { fcmId?: string; ibId?: string }> {
  const accountIds = [
    ...new Set(params.accountIds.map((id) => id.trim()).filter(Boolean)),
  ]
  const capturedAtMs = Date.now()
  if (accountIds.length === 0) {
    return {
      positions: [],
      complete: false,
      reason: 'no_accounts',
      capturedAtMs,
      capturedUntilMs: capturedAtMs,
      noDataAccountIds: [],
      incompleteAccountIds: [],
      rejectedAccountIds: [],
      missingAccountIds: [],
      evidenceAccountIds: [],
      requestedAccountIds: [],
      fcmId: params.fcmId,
      ibId: params.ibId,
    }
  }

  const client = new RithmicProtocolClient()
  try {
    await client.connect(params.gatewayUri, { deadlineMs: params.deadlineMs })
    const login = await client.login({
      systemName: params.systemName,
      username: params.username,
      password: params.password,
      infraType: PNL_PLANT,
      deadlineMs: params.deadlineMs,
    })
    const fcmId = params.fcmId || login.fcmId
    const ibId = params.ibId || login.ibId
    // Membership comes from the Order-plant session (ordinary sync / admin
    // fill fetch). Do not RequestAccountList on the PnL plant.
    const snapshot = await client.getInstrumentPnLSnapshots({
      fcmId,
      ibId,
      accountIds,
      accounts: params.accounts,
      deadlineMs: params.deadlineMs,
    })
    return { ...snapshot, fcmId, ibId }
  } catch (error) {
    console.warn('[RITHMIC-PROTOCOL] Instrument PnL snapshot unavailable', error)
    return {
      positions: [],
      complete: false,
      reason: 'unavailable',
      capturedAtMs,
      capturedUntilMs: Date.now(),
      noDataAccountIds: [],
      incompleteAccountIds: accountIds,
      rejectedAccountIds: [],
      missingAccountIds: [],
      evidenceAccountIds: [],
      requestedAccountIds: accountIds,
      fcmId: params.fcmId,
      ibId: params.ibId,
    }
  } finally {
    await client.close()
  }
}

export async function fetchFillsForAccounts(params: {
  gatewayUri: string
  systemName: string
  username: string
  password: string
  fcmId?: string
  ibId?: string
  accountIds: string[]
  /** Optional cached per-account FCM/IB from connect time. */
  accounts?: Array<{ accountId: string; fcmId?: string; ibId?: string }>
  /**
   * Preferred: UTC YYYY-MM-DD when the account started trading.
   * Sync walks from this date through today in serial ≤30-day windows.
   */
  historyStartDate?: string
  /** Fallback when `historyStartDate` is missing (legacy connections). */
  lookbackDays?: number
  /**
   * Fill identity keys already stored on the Protocol ledger. Matching plant
   * rows are not pushed into `rawFills` (Replay / order-history twins of a
   * stored execution are still fetched so preferHistory can drop them).
   */
  seenIdentityKeys?: ReadonlySet<string>
  /** Override ReplayExecutions lookback; defaults to env / 7d with 2d fallback. */
  replayLookbackDays?: number
}): Promise<{
  fills: RithmicProtocolFill[]
  rawFills: RithmicProtocolFill[]
  uniqueUserId?: string
  commissionRates: Map<string, number>
  fillStats: {
    received: number
    afterDedup: number
    dropped: Record<string, number>
    skippedAlreadySeen: number
  }
}> {
  /** Rithmic guidance: ≤30 days of fill history per ShowFillHistory request. */
  const MAX_FILL_WINDOW_DAYS = SHOW_FILL_HISTORY_MAX_WINDOW_DAYS
  const client = new RithmicProtocolClient()
  const fills: RithmicProtocolFill[] = []
  const rmsRows: ProductRmsCommissionRow[] = []
  try {
    await client.connect(params.gatewayUri)
    const login = await client.login({
      systemName: params.systemName,
      username: params.username,
      password: params.password,
    })
    const info = await client.loginInfo()
    const loginFcmId = params.fcmId || info.fcmId || login.fcmId
    const loginIbId = params.ibId || info.ibId || login.ibId
    const uniqueUserId = login.uniqueUserId

    console.log(
      `[RITHMIC-PROTOCOL] Sync session unique_user_id=${uniqueUserId ?? '(none)'} at ${new Date().toISOString()} (UTC)`,
    )

    // Prop-firm systems (e.g. LucidTrading) often stamp a different FCM/IB on
    // each trading account than ResponseLogin. Prefer a fresh list from this
    // session; fall back to cached connect-time metadata.
    const accountMeta = new Map<
      string,
      { accountId: string; fcmId?: string; ibId?: string }
    >()
    for (const account of params.accounts ?? []) {
      accountMeta.set(account.accountId, account)
    }
    try {
      const listedAccounts = await client.listAccounts({
        fcmId: loginFcmId,
        ibId: loginIbId,
        userType: info.userType,
      })
      for (const account of listedAccounts) {
        accountMeta.set(account.accountId, account)
      }
    } catch (error) {
      console.warn(
        '[RITHMIC-PROTOCOL] Re-list accounts during sync failed; using cached FCM/IB',
        error instanceof Error ? error.message : error,
      )
    }

    const accountIds =
      params.accountIds.length > 0
        ? params.accountIds
        : [...accountMeta.keys()]

    const end = utcCalendarDay(new Date())
    const start = resolveHistoryStartUtc(params.historyStartDate, params.lookbackDays, end)
    const windows = buildUtcFillHistoryWindowsFromRange(start, end, MAX_FILL_WINDOW_DAYS)
    const startYmdStr = toYyyymmddString(start)
    const lookbackDays = Math.max(
      1,
      Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1,
    )
    const replayLookback = resolveReplayLookbackDays({
      syncRangeDays: lookbackDays,
      requestedDays: params.replayLookbackDays,
    })
    let skippedAlreadySeen = 0
    const pushFills = (batch: RithmicProtocolFill[]) => {
      if (!params.seenIdentityKeys || params.seenIdentityKeys.size === 0) {
        fills.push(...batch)
        return
      }
      for (const fill of batch) {
        if (params.seenIdentityKeys.has(fillIdentityKey(fill))) {
          skippedAlreadySeen += 1
          continue
        }
        fills.push(fill)
      }
    }

    console.log(
      `[RITHMIC-PROTOCOL] Fill history range ${startYmdStr}–${toYyyymmddString(end)} (${windows.length} × ≤${MAX_FILL_WINDOW_DAYS}d windows)`,
    )

    // Accounts and ≤30-day windows are requested serially (await each response fully).
    for (const accountId of accountIds) {
      const meta = accountMeta.get(accountId)
      const fcmId = meta?.fcmId || loginFcmId
      const ibId = meta?.ibId || loginIbId
      console.log(
        `[RITHMIC-PROTOCOL] Account ${accountId} using fcm=${fcmId ?? '(none)'} ib=${ibId ?? '(none)'}`,
      )

      try {
        const productRms = await client.getProductRmsInfo({
          fcmId,
          ibId,
          accountId,
        })
        rmsRows.push(...productRms)
        console.log(
          `[RITHMIC-PROTOCOL] Product RMS for ${accountId}: ${productRms.length} commission rate(s)`,
        )
      } catch (error) {
        console.warn(
          `[RITHMIC-PROTOCOL] Product RMS info failed for ${accountId}`,
          error instanceof Error ? error.message : error,
        )
      }

      let historyFills = 0
      let missingWindows = 0
      let usedOrderHistoryFallback = false
      const pullOrderHistory = async (source: 'history' | 'replay') => {
        const fallback = await client.getFillsViaOrderHistory({
          fcmId,
          ibId,
          accountId,
          startDateYyyymmdd: startYmdStr,
        })
        console.log(
          `[RITHMIC-PROTOCOL] Order-history fallback for ${accountId} (${source}): ${fallback.length} fill(s)`,
        )
        pushFills(markFillSource(fallback, source))
      }
      for (const window of windows) {
        try {
          const accountFills = await client.getFillHistory({
            fcmId,
            ibId,
            accountId,
            startDateYyyymmdd: toYyyymmddNumber(window.start),
            endDateYyyymmdd: toYyyymmddNumber(window.end),
          })
          historyFills += accountFills.length
          if (accountFills.length === 0) missingWindows += 1
          pushFills(markFillSource(accountFills, 'history'))
        } catch (error) {
          missingWindows += 1
          console.warn(
            `[RITHMIC-PROTOCOL] Fill history failed for ${accountId} (${toYyyymmddString(window.start)}–${toYyyymmddString(window.end)}), falling back to order history`,
            error instanceof Error ? error.message : error,
          )
          const plan = orderHistoryFallbackPlan({
            historyFillCount: historyFills,
            missingWindowCount: missingWindows,
            alreadyFetched: usedOrderHistoryFallback,
          })
          if (plan) {
            usedOrderHistoryFallback = true
            try {
              await pullOrderHistory(plan.source)
            } catch (fallbackError) {
              console.warn(
                `[RITHMIC-PROTOCOL] Order-history fallback failed for ${accountId}`,
                fallbackError instanceof Error ? fallbackError.message : fallbackError,
              )
            }
          }
          break
        }
      }

      // ShowFillHistory can return rp_code 7 (no data) with no exception — common
      // on some prop-firm plants. Also run when later windows are empty after
      // an earlier window returned rows; otherwise October+ is never fetched.
      const fallbackPlan = orderHistoryFallbackPlan({
        historyFillCount: historyFills,
        missingWindowCount: missingWindows,
        alreadyFetched: usedOrderHistoryFallback,
      })
      if (fallbackPlan) {
        try {
          await pullOrderHistory(fallbackPlan.source)
        } catch (error) {
          console.warn(
            `[RITHMIC-PROTOCOL] Order-history fallback failed for ${accountId}`,
            error instanceof Error ? error.message : error,
          )
        }
      } else {
        console.log(
          `[RITHMIC-PROTOCOL] ShowFillHistory for ${accountId}: ${historyFills} fill(s)`,
        )
      }

      // Always replay recent executions. ShowFillHistory can lag mid-session
      // (Test date index; some plants omit the latest fills). Twins collapse
      // in preferHistoryFills — do not skip replay just because history has a
      // fill_date that looks like "today" (that field is the exchange trade
      // date, which rolls ~17:00 CT, not UTC midnight).
      //
      // Ask for up to 7d (or RITHMIC_PROTOCOL_REPLAY_LOOKBACK_DAYS), never more
      // than the sync range. Plants that only retain ~2d simply return a
      // shorter slice. A hard failure retries the 2-day window.
      const finishSsboe = Math.floor(Date.now() / 1000) + 60
      const pullReplay = async (days: number) => {
        const replayed = await client.replayExecutions({
          fcmId,
          ibId,
          accountId,
          startSsboe: replayWindowStartSsboe(finishSsboe, days),
          finishSsboe,
        })
        if (replayed.length > 0) {
          console.log(
            `[RITHMIC-PROTOCOL] ReplayExecutions (${days}d) returned ${replayed.length} fill(s) for ${accountId}`,
          )
          pushFills(markFillSource(replayed, 'replay'))
        }
      }
      try {
        await pullReplay(replayLookback.primary)
      } catch (error) {
        console.warn(
          `[RITHMIC-PROTOCOL] ReplayExecutions failed for ${accountId} (${replayLookback.primary}d)`,
          error instanceof Error ? error.message : error,
        )
        if (replayLookback.primary > replayLookback.fallback) {
          try {
            await pullReplay(replayLookback.fallback)
          } catch (fallbackError) {
            console.warn(
              `[RITHMIC-PROTOCOL] ReplayExecutions fallback failed for ${accountId} (${replayLookback.fallback}d)`,
              fallbackError instanceof Error ? fallbackError.message : fallbackError,
            )
          }
        }
      }
    }

    const prepared = prepareRithmicProtocolFills(fills)
    return {
      fills: prepared.fills,
      rawFills: fills,
      uniqueUserId,
      commissionRates: indexProductRmsCommissionRates(rmsRows),
      fillStats: {
        received: prepared.stats.received + skippedAlreadySeen,
        afterDedup: prepared.stats.afterDedup,
        dropped: { ...prepared.stats.dropped },
        skippedAlreadySeen,
      },
    }
  } finally {
    await client.close()
  }
}

function toYyyymmddNumber(d: Date): number {
  return Number(toYyyymmddString(d))
}

function toYyyymmddString(d: Date): string {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
}

function utcCalendarDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}

function parseUtcYyyyMmDd(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return date
}

function resolveHistoryStartUtc(
  historyStartDate: string | undefined,
  lookbackDays: number | undefined,
  end: Date,
): Date {
  if (historyStartDate) {
    const parsed = parseUtcYyyyMmDd(historyStartDate)
    if (parsed && parsed.getTime() <= end.getTime()) {
      return parsed
    }
  }
  const days = Math.max(1, lookbackDays ?? 30)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - (days - 1))
  return start
}

/** Oldest → newest windows of at most `maxWindowDays` (UTC calendar days), inclusive. */
function buildUtcFillHistoryWindowsFromRange(
  start: Date,
  end: Date,
  maxWindowDays: number,
): Array<{ start: Date; end: Date }> {
  const windows: Array<{ start: Date; end: Date }> = []
  let cursor = utcCalendarDay(start)
  const last = utcCalendarDay(end)

  while (cursor.getTime() <= last.getTime()) {
    const windowEnd = new Date(cursor)
    windowEnd.setUTCDate(windowEnd.getUTCDate() + (maxWindowDays - 1))
    if (windowEnd.getTime() > last.getTime()) {
      windowEnd.setTime(last.getTime())
    }
    windows.push({ start: new Date(cursor), end: new Date(windowEnd) })
    cursor = new Date(windowEnd)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  return windows
}
