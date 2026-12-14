import type { Session } from "../time";
import { etDate, etToUtc } from "../time";
import type { AssetInfo, Quote } from "../pipeline/universe";
import { BrokerError, OPEN_STATUSES, type Account, type Broker, type BrokerOrder, type Clock, type Position } from "./types";

/**
 * Simulated broker for tests and demo mode (PRD §10). It never calls Alpaca.
 * It mirrors the Alpaca behaviours the pipeline depends on: cash account (no
 * margin), whole-share brackets, idempotent client_order_id, held shares that
 * block a sell while bracket legs are open, and stop / take-profit legs that
 * fill when price crosses them.
 */
type Px = { bid: number; ask: number; last: number; priorClose: number; quoteAt: Date };

export class SimBroker implements Broker {
  readonly kind = "simulated" as const;
  readonly tradingBaseUrl = "https://paper-api.alpaca.markets"; // nominal; the simulator never makes network calls
  cash: number;
  private positions = new Map<string, { qty: number; avgEntry: number }>();
  private prices = new Map<string, Px>();
  private assets = new Map<string, AssetInfo>();
  private bars = new Map<string, { c: number; v: number }[]>();
  private orders: BrokerOrder[] = [];
  private seq = 0;
  lastEquity: number;

  private readonly sessions: Session[];
  readonly now: () => Date;

  constructor(opts: { cash?: number; sessions: Session[]; now: () => Date }) {
    this.sessions = opts.sessions;
    this.now = opts.now;
    this.cash = opts.cash ?? 100_000;
    this.lastEquity = this.cash;
  }

  // ------------------------------------------------------------ test / demo controls
  listAsset(a: AssetInfo, adv = 50_000_000) {
    this.assets.set(a.symbol, a);
    const v = adv / 100;
    this.bars.set(a.symbol, Array.from({ length: 20 }, () => ({ c: 100, v })));
  }
  setPrice(symbol: string, p: { bid?: number; ask?: number; last: number; priorClose?: number }) {
    const prev = this.prices.get(symbol);
    const last = p.last;
    this.prices.set(symbol, {
      bid: p.bid ?? +(last * 0.9995).toFixed(4),
      ask: p.ask ?? +(last * 1.0005).toFixed(4),
      last,
      priorClose: p.priorClose ?? prev?.priorClose ?? last,
      quoteAt: this.now(),
    });
    this.tick();
  }
  /** Re-evaluate resting orders against current prices (entries, stops, take-profits). */
  tick() {
    for (const o of this.orders) {
      if (!OPEN_STATUSES.has(o.status)) continue;
      const px = this.prices.get(o.symbol);
      if (!px) continue;
      if (o.side === "buy" && o.type === "limit" && !o.parentId && px.ask <= (o.limitPrice ?? 0)) this.fillBuy(o, px.ask);
      if (o.side === "sell" && o.parentId) {
        if (o.type === "stop" && px.last <= (o.stopPrice ?? -1)) this.fillLeg(o, Math.min(px.bid, o.stopPrice!));
        else if (o.type === "limit" && px.bid >= (o.limitPrice ?? Infinity)) this.fillLeg(o, o.limitPrice!);
      }
    }
  }
  /** Start a new day: refresh quote timestamps and roll prior closes. */
  rollDay() {
    this.lastEquity = this.equity();
    for (const [s, px] of this.prices) this.prices.set(s, { ...px, priorClose: px.last, quoteAt: this.now() });
  }
  refreshQuotes() {
    for (const [s, px] of this.prices) this.prices.set(s, { ...px, quoteAt: this.now() });
  }
  equity(): number {
    let mv = 0;
    for (const [s, p] of this.positions) mv += p.qty * (this.prices.get(s)?.last ?? p.avgEntry);
    return +(this.cash + mv).toFixed(2);
  }
  allOrders(): readonly BrokerOrder[] {
    return this.orders;
  }

  // ------------------------------------------------------------ Broker
  async getAccount(): Promise<Account> {
    return { status: "ACTIVE", equity: this.equity(), cash: +this.cash.toFixed(2), lastEquity: this.lastEquity };
  }
  async getClock(): Promise<Clock> {
    const now = this.now();
    const today = etDate(now);
    const s = this.sessions.find((x) => x.date === today);
    const isOpen = !!s && now >= etToUtc(s.date, s.open) && now < etToUtc(s.date, s.close);
    const next = this.sessions.find((x) => etToUtc(x.date, x.open) > now) ?? s!;
    return { now, isOpen, nextOpen: etToUtc(next.date, next.open), nextClose: s ? etToUtc(s.date, s.close) : etToUtc(next.date, next.close) };
  }
  async getCalendar(start: string, end: string): Promise<Session[]> {
    return this.sessions.filter((s) => s.date >= start && s.date <= end);
  }
  async getAsset(symbol: string) {
    return this.assets.get(symbol);
  }
  async getQuote(symbol: string): Promise<Quote | undefined> {
    const p = this.prices.get(symbol);
    if (!p) return undefined;
    return { bid: p.bid, ask: p.ask, last: p.last, priorClose: p.priorClose, ageSec: (this.now().getTime() - p.quoteAt.getTime()) / 1000 };
  }
  async getDailyBars(symbol: string) {
    return this.bars.get(symbol) ?? [];
  }
  async getPositions(): Promise<Position[]> {
    return [...this.positions].map(([symbol, p]) => {
      const price = this.prices.get(symbol)?.last ?? p.avgEntry;
      return { symbol, qty: p.qty, marketValue: +(p.qty * price).toFixed(2), price, avgEntry: p.avgEntry, assetClass: "us_equity" };
    });
  }
  async getOpenOrders() {
    return this.orders.filter((o) => OPEN_STATUSES.has(o.status)).map((o) => this.view(o));
  }
  async getOrder(id: string) {
    const o = this.orders.find((x) => x.id === id);
    return o ? this.view(o) : undefined;
  }
  async getOrderByClientId(cid: string) {
    const o = this.orders.find((x) => x.clientOrderId === cid);
    return o ? this.view(o) : undefined;
  }

  async submitBracket(o: { clientOrderId: string; symbol: string; qty: number; limitPrice: number; stopPrice: number; takeProfit: number }) {
    const existing = this.orders.find((x) => x.clientOrderId === o.clientOrderId);
    if (existing) return this.view(existing);
    if (!Number.isInteger(o.qty) || o.qty < 1) throw new BrokerError("qty must be a positive whole number for bracket orders", 422, true);
    if (!this.assets.has(o.symbol)) throw new BrokerError(`asset ${o.symbol} not found`, 422, true);
    const reserved = this.orders
      .filter((x) => OPEN_STATUSES.has(x.status) && x.side === "buy")
      .reduce((a, x) => a + (x.qty - x.filledQty) * (x.limitPrice ?? 0), 0);
    if (o.qty * o.limitPrice > this.cash - reserved) throw new BrokerError("insufficient buying power", 403, true); // cash account, no margin
    const parent = this.newOrder({ clientOrderId: o.clientOrderId, symbol: o.symbol, side: "buy", type: "limit", orderClass: "bracket", qty: o.qty, limitPrice: o.limitPrice });
    const tp = this.newOrder({ clientOrderId: `${o.clientOrderId}-TP`, symbol: o.symbol, side: "sell", type: "limit", orderClass: "bracket", qty: o.qty, limitPrice: o.takeProfit, parentId: parent.id, status: "held" });
    const sl = this.newOrder({ clientOrderId: `${o.clientOrderId}-SL`, symbol: o.symbol, side: "sell", type: "stop", orderClass: "bracket", qty: o.qty, stopPrice: o.stopPrice, parentId: parent.id, status: "held" });
    parent.legs = [tp, sl];
    this.tick();
    return this.view(parent);
  }

  async submitOco(o: { clientOrderId: string; symbol: string; qty: number; stopPrice: number; takeProfit: number }) {
    const existing = this.orders.find((x) => x.clientOrderId === o.clientOrderId);
    if (existing) return this.view(existing);
    this.assertSellable(o.symbol, o.qty);
    const parent = this.newOrder({ clientOrderId: o.clientOrderId, symbol: o.symbol, side: "sell", type: "limit", orderClass: "oco", qty: o.qty, limitPrice: o.takeProfit });
    parent.status = "filled"; // container only; its legs carry the live orders
    parent.filledQty = 0;
    const tp = this.newOrder({ clientOrderId: `${o.clientOrderId}-TP`, symbol: o.symbol, side: "sell", type: "limit", orderClass: "oco", qty: o.qty, limitPrice: o.takeProfit, parentId: parent.id });
    const sl = this.newOrder({ clientOrderId: `${o.clientOrderId}-SL`, symbol: o.symbol, side: "sell", type: "stop", orderClass: "oco", qty: o.qty, stopPrice: o.stopPrice, parentId: parent.id });
    parent.legs = [tp, sl];
    this.tick();
    return this.view(parent);
  }

  async submitMarketSell(o: { clientOrderId: string; symbol: string; qty: number }) {
    const existing = this.orders.find((x) => x.clientOrderId === o.clientOrderId);
    if (existing) return this.view(existing);
    this.assertSellable(o.symbol, o.qty);
    const px = this.prices.get(o.symbol);
    if (!px) throw new BrokerError("no price", 422, true);
    const order = this.newOrder({ clientOrderId: o.clientOrderId, symbol: o.symbol, side: "sell", type: "market", orderClass: "simple", qty: o.qty });
    this.applySell(o.symbol, o.qty, px.bid);
    order.status = "filled";
    order.filledQty = o.qty;
    order.filledAvgPrice = px.bid;
    order.filledAt = this.now();
    return this.view(order);
  }

  async cancelOrder(id: string) {
    const o = this.orders.find((x) => x.id === id);
    if (!o) throw new BrokerError("order not found", 404, true);
    if (!OPEN_STATUSES.has(o.status)) return;
    o.status = "canceled";
    if (o.legs && o.filledQty === 0) for (const l of o.legs) if (OPEN_STATUSES.has(l.status)) l.status = "canceled";
  }

  async closeAll() {
    for (const o of this.orders) if (OPEN_STATUSES.has(o.status)) o.status = "canceled";
    for (const [s, p] of [...this.positions]) {
      const px = this.prices.get(s);
      this.applySell(s, p.qty, px?.bid ?? p.avgEntry);
      this.newOrder({ clientOrderId: `FLATTEN-${s}-${++this.seq}`, symbol: s, side: "sell", type: "market", orderClass: "simple", qty: p.qty, status: "filled" });
    }
  }

  // ------------------------------------------------------------ internals
  private newOrder(p: Partial<BrokerOrder> & Pick<BrokerOrder, "clientOrderId" | "symbol" | "side" | "type" | "orderClass" | "qty">): BrokerOrder {
    const o: BrokerOrder = {
      id: `sim-${++this.seq}`,
      filledQty: 0,
      filledAvgPrice: null,
      limitPrice: null,
      stopPrice: null,
      status: "new",
      createdAt: this.now(),
      filledAt: null,
      ...p,
    };
    this.orders.push(o);
    return o;
  }
  private view(o: BrokerOrder): BrokerOrder {
    return { ...o, legs: o.legs?.map((l) => ({ ...this.orders.find((x) => x.id === l.id)! })) };
  }
  /** Shares reserved by open sell orders; the two legs of one bracket or OCO reserve the same shares once. */
  private heldForOrders(symbol: string) {
    const byGroup = new Map<string, number>();
    for (const o of this.orders) {
      if (o.symbol !== symbol || o.side !== "sell" || !OPEN_STATUSES.has(o.status) || o.status === "held") continue;
      const key = o.parentId ?? o.id;
      byGroup.set(key, Math.max(byGroup.get(key) ?? 0, o.qty - o.filledQty));
    }
    return [...byGroup.values()].reduce((a, b) => a + b, 0);
  }
  private assertSellable(symbol: string, qty: number) {
    const held = this.positions.get(symbol)?.qty ?? 0;
    if (qty > held) throw new BrokerError("insufficient qty available for order", 403, true); // never short (R6)
    if (qty > held - this.heldForOrders(symbol)) throw new BrokerError("insufficient qty available for order (shares held for orders)", 403, true);
  }
  private fillBuy(o: BrokerOrder, price: number) {
    o.status = "filled";
    o.filledQty = o.qty;
    o.filledAvgPrice = price;
    o.filledAt = this.now();
    this.cash -= o.qty * price;
    const p = this.positions.get(o.symbol);
    const qty = (p?.qty ?? 0) + o.qty;
    const avg = p ? (p.qty * p.avgEntry + o.qty * price) / qty : price;
    this.positions.set(o.symbol, { qty, avgEntry: avg });
    for (const l of o.legs ?? []) {
      const leg = this.orders.find((x) => x.id === l.id)!;
      if (leg.status === "held") leg.status = "new";
    }
  }
  private fillLeg(o: BrokerOrder, price: number) {
    const parent = this.orders.find((x) => x.id === o.parentId);
    const held = this.positions.get(o.symbol)?.qty ?? 0;
    const qty = Math.min(o.qty, held);
    if (qty <= 0) {
      o.status = "canceled";
      return;
    }
    this.applySell(o.symbol, qty, price);
    o.status = "filled";
    o.filledQty = qty;
    o.filledAvgPrice = price;
    o.filledAt = this.now();
    for (const l of parent?.legs ?? []) {
      const sib = this.orders.find((x) => x.id === l.id)!;
      if (sib.id !== o.id && OPEN_STATUSES.has(sib.status)) sib.status = "canceled";
    }
  }
  private applySell(symbol: string, qty: number, price: number) {
    const p = this.positions.get(symbol);
    if (!p) return;
    this.cash += qty * price;
    const left = p.qty - qty;
    if (left <= 0) this.positions.delete(symbol);
    else this.positions.set(symbol, { qty: left, avgEntry: p.avgEntry });
  }
}
