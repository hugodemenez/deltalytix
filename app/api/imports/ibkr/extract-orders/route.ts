import { jsonError } from '@/lib/api/json-error'
import { orderSchema } from '../fifo-computation/schema'
import { type FinancialInstrument } from './schema'

export const maxDuration = 60

function parseOrders(text: string, firstOrderIndex: number) {
  const tradesText = text.match(/\bTrades\b[\s\S]*?(?=Financial Instrument Information|Contract Information|$)/)?.[0]
  if (!tradesText) return []

  // Trade Confirmation Report rows, with masked or full account IDs.
  const orderPattern = /(U(?:\*{3})?\d+)\s+([A-Z0-9]+)\s+(\d{4}-\d{2}-\d{2}),\s*(\d{2}:\d{2}:\d{2})\s+\d{4}-\d{2}-\d{2}\s+(?:-|[A-Z0-9]+)\s+(BUY|SELL)\s+(-?[\d,]+)\s+([\d,]+\.\d+)\s+-?[\d,]+\.\d+\s+(-?[\d,]+\.\d+)\s+(-?[\d,]+\.\d+)\s+([A-Z]+)\s+[OC]\b/g
  const parseNumber = (value: string) => Number(value.replace(/,/g, ''))

  return Array.from(tradesText.matchAll(orderPattern), (match, index) => {
    const [, accountNumber, rawSymbol, date, time, side, quantity, price, commission, fee, orderType] = match
    const timestamp = new Date(`${date}T${time}`)
    return {
      accountNumber,
      rawSymbol,
      side,
      quantity: Math.abs(parseNumber(quantity)),
      price: parseNumber(price),
      timestamp: Number.isNaN(timestamp.getTime()) ? undefined : timestamp.toISOString(),
      commission: parseNumber(commission) + parseNumber(fee),
      orderType,
      orderId: `${side.charAt(0)}${firstOrderIndex + index}${time.slice(-2)}`,
    }
  })
}

function parseInstrumentInformation(text: string): FinancialInstrument[] {
  const section = text.match(/(?:Financial Instrument Information|Contract Information)[\s\S]*?(?=Order Types|Generated:|$)/)?.[0]
  const futures = section?.match(/\bFutures\b([\s\S]*?)(?=\b(?:Options|Stocks|Bonds|ETFs?)\b|$)/)?.[1]
  if (!futures) return []

  const instrumentPattern = /([A-Z0-9]+)\s+([A-Z0-9]+\s+[A-Z0-9]+)\s+(?:(\d+)\s+([A-Z0-9]+)\s+([A-Z]+)\s+|(?:[A-Z0-9-]+\s+)?)?(\d+(?:\.\d+)?)\s+(\d{4}-\d{2}-\d{2})\s+(\d{4}-\d{2})/g
  return Array.from(futures.matchAll(instrumentPattern), (match) => {
    const [, symbol, description, conid, underlying, listingExchange, multiplier, expiry, deliveryMonth] = match
    return {
      symbol,
      description,
      conid: conid ?? '',
      underlying: underlying ?? description.split(' ')[0],
      listingExchange: listingExchange ?? '',
      multiplier: Number(multiplier),
      expiry,
      deliveryMonth,
      instrumentType: 'Futures',
    }
  })
}

export async function POST(request: Request) {
  const json = await request.json().catch(() => null)
  const texts = json?.texts ?? (json?.text ? [json.text] : [])
  if (!Array.isArray(texts) || texts.length === 0 || !texts.every((text) => typeof text === 'string' && text.trim())) {
    return jsonError({
      code: 'bad_request',
      message: 'Statement text is required.',
      hint: 'Send extracted PDF text for each selected statement.',
      request,
    })
  }

  const orders: Array<ReturnType<typeof orderSchema.parse>> = []
  const instruments = new Map<string, FinancialInstrument>()
  for (const text of texts) {
    const parsedOrders = orderSchema.array().safeParse(parseOrders(text, orders.length + 1))
    const statementInstruments = parseInstrumentInformation(text)
    const symbols = new Set(statementInstruments.map(({ symbol }) => symbol))
    if (!parsedOrders.success || parsedOrders.data.length === 0 ||
        parsedOrders.data.some(({ rawSymbol }) => !symbols.has(rawSymbol))) {
      return jsonError({
        code: 'unprocessable_entity',
        message: 'Unsupported IBKR statement.',
        hint: 'Upload an English Trade Confirmation Report PDF with futures trades and their contract information.',
        request,
      })
    }
    orders.push(...parsedOrders.data)
    for (const instrument of statementInstruments) instruments.set(instrument.symbol, instrument)
  }

  return Response.json({ orders, instruments: [...instruments.values()] })
}
