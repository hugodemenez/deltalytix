import { tradeSchema, orderSchema } from './schema'
import { financialInstrumentSchema, type FinancialInstrument } from '../extract-orders/schema'
import { z } from 'zod/v3';
import { jsonError } from '@/lib/api/json-error'

export const maxDuration = 60 // Allow up to 60 seconds for AI processing

type Order = z.infer<typeof orderSchema>
type Trade = z.infer<typeof tradeSchema>

function matchOrdersWithFIFO(orders: Order[], instruments: FinancialInstrument[]): Trade[] {
  // Sort orders by timestamp to ensure FIFO
  const sortedOrders = [...orders].sort((a, b) => 
    new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  
  const trades: Trade[] = [];
  const openPositions = new Map<string, Order[]>()
  
  for (const order of sortedOrders) {
    const symbol = order.rawSymbol;
    const positionKey = JSON.stringify([order.accountNumber, symbol])
    const symbolOrders = openPositions.get(positionKey) ?? []
    openPositions.set(positionKey, symbolOrders)
    
    // Try to match with existing opposite position
    
    for (let i = 0; i < symbolOrders.length; i++) {
      const existingOrder = symbolOrders[i];
      
      // Check if we can match (opposite sides)
      if ((existingOrder.side === 'BUY' && order.side === 'SELL') || 
          (existingOrder.side === 'SELL' && order.side === 'BUY')) {
        
        // Find the instrument to get multiplier
        const instrument = instruments.find(inst => inst.symbol === symbol);
        const multiplier = instrument?.multiplier || 1;
        
        // Calculate quantities to match
        const matchQuantity = Math.min(existingOrder.quantity, order.quantity);
        
        // Determine trade direction and correct entry/exit assignment
        const isLongTrade = existingOrder.side === 'BUY';
        
        let entryOrder: Order;
        let exitOrder: Order;
        
        if (isLongTrade) {
          // Long trade: BUY first (entry), then SELL (exit)
          entryOrder = existingOrder; // BUY order
          exitOrder = order; // SELL order
        } else {
          // Short trade: SELL first (entry), then BUY (exit)
          entryOrder = existingOrder; // SELL order 
          exitOrder = order; // BUY order
        }
        
        // Calculate P&L
        let grossPnl: number;
        if (isLongTrade) {
          // Long: (Exit Price - Entry Price) × Quantity × Multiplier
          grossPnl = (exitOrder.price - entryOrder.price) * matchQuantity * multiplier;
        } else {
          // Short: (Entry Price - Exit Price) × Quantity × Multiplier
          grossPnl = (entryOrder.price - exitOrder.price) * matchQuantity * multiplier;
        }
        
        // Calculate time in position (in seconds)
        const entryTime = new Date(entryOrder.timestamp).getTime();
        const exitTime = new Date(exitOrder.timestamp).getTime();
        const timeInPosition = Math.floor((exitTime - entryTime) / 1000);
        
        // Calculate total commission
        const totalCommission = (entryOrder.commission || 0) + (exitOrder.commission || 0);
        // Create trade
        const trade: Trade = {
          instrument: symbol.slice(0, -2),
          side: isLongTrade ? 'long' : 'short',
          quantity: matchQuantity,
          entryPrice: entryOrder.price.toString(),
          closePrice: exitOrder.price.toString(),
          entryDate: entryOrder.timestamp,
          closeDate: exitOrder.timestamp,
          pnl: grossPnl,
          commission: totalCommission,
          timeInPosition: timeInPosition,
          entryId: entryOrder.orderId,
          closeId: exitOrder.orderId,
          orderIds: [entryOrder.orderId!, exitOrder.orderId!].filter(Boolean),
          accountNumber: entryOrder.accountNumber || exitOrder.accountNumber || 'Unknown'
        };
        
        trades.push(trade);
        
        // Update remaining quantities
        existingOrder.quantity -= matchQuantity;
        order.quantity -= matchQuantity;
        
        // Remove fully matched orders
        if (existingOrder.quantity === 0) {
          symbolOrders.splice(i, 1);
        }
        
        break;
      }
    }
    
    // If not fully matched, add remaining quantity to open positions
    if (order.quantity > 0) {
      symbolOrders.push({
        ...order,
        quantity: order.quantity
      });
    }
  }
  
  return trades;
}

const fifoRequestSchema = z.object({
  orders: orderSchema.array(),
  instruments: financialInstrumentSchema.array(),
})

export async function POST(request: Request) {
  const parsed = fifoRequestSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return jsonError({
      code: 'bad_request',
      message: 'Valid orders and instruments are required.',
      hint: 'Use the orders and instruments returned by statement extraction.',
      request,
    })
  }

  const { orders, instruments } = parsed.data
  const trades = matchOrdersWithFIFO(orders, instruments)
  return Response.json(trades.filter((trade) => tradeSchema.safeParse(trade).success))
}
