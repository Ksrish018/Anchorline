import type { Session } from "../time";
import type { AssetInfo, Quote } from "../pipeline/universe";

/** The only surface through which the pipeline touches a broker (paper Alpaca or the simulator). */
export type OrderStatus =
  | "new"
  | "accepted"
  | "pending_new"
  | "partially_filled"
  | "filled"
  | "canceled"
  | "expired"
  | "rejected"
  | "held"
  | "pending_cancel"
  | "replaced";

export const OPEN_STATUSES: ReadonlySet<OrderStatus> = new Set(["new", "accepted", "pending_new", "partially_filled", "held", "pending_cancel"]);

export type BrokerOrder = {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "limit" | "market" | "stop";
  orderClass: "simple" | "bracket" | "oco" | "";
  qty: number;
  filledQty: number;
  filledAvgPrice: number | null;
  limitPrice: number | null;
  stopPrice: number | null;
  status: OrderStatus;
  createdAt: Date;
  filledAt: Date | null;
  parentId?: string;
  legs?: BrokerOrder[];
};

export type Account = { status: string; equity: number; cash: number; lastEquity: number };
export type Position = { symbol: string; qty: number; marketValue: number; price: number; avgEntry: number; assetClass: string };
export type Clock = { now: Date; isOpen: boolean; nextOpen: Date; nextClose: Date };

export class BrokerError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = "BrokerError";
  }
}

export interface Broker {
  readonly kind: "alpaca_paper" | "simulated";
  readonly tradingBaseUrl: string;
  getAccount(): Promise<Account>;
  getClock(): Promise<Clock>;
  getCalendar(start: string, end: string): Promise<Session[]>;
  getAsset(symbol: string): Promise<AssetInfo | undefined>;
  getQuote(symbol: string): Promise<Quote | undefined>;
  getDailyBars(symbol: string): Promise<{ c: number; v: number }[]>;
  /** The official open of a session (daily bar open), once the session has started. */
  getSessionOpen?(symbol: string, etDate: string): Promise<number | undefined>;
  getPositions(): Promise<Position[]>;
  getOpenOrders(): Promise<BrokerOrder[]>;
  getOrder(id: string): Promise<BrokerOrder | undefined>;
  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | undefined>;
  /** Idempotent by clientOrderId: a repeat returns the existing order. */
  submitBracket(o: { clientOrderId: string; symbol: string; qty: number; limitPrice: number; stopPrice: number; takeProfit: number }): Promise<BrokerOrder>;
  submitOco(o: { clientOrderId: string; symbol: string; qty: number; stopPrice: number; takeProfit: number }): Promise<BrokerOrder>;
  submitMarketSell(o: { clientOrderId: string; symbol: string; qty: number }): Promise<BrokerOrder>;
  cancelOrder(id: string): Promise<void>;
  /** Halt: cancel every open order and close every position at market. */
  closeAll(): Promise<void>;
}
