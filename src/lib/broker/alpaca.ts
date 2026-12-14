import { assertPaperRequest, assertPaperUrl } from "../paper-guard";
import type { Env } from "../env";
import { etDate } from "../time";
import type { Session } from "../time";
import type { AssetInfo, Quote } from "../pipeline/universe";
import { BrokerError, type Account, type Broker, type BrokerOrder, type Clock, type Position } from "./types";

/**
 * Alpaca PAPER adapter (R1). Every trading request passes assertPaperRequest.
 * Retries (PRD §8): submits up to 3 times with jitter and the same
 * client_order_id; a "client_order_id must be unique" answer means an earlier
 * try landed, so the existing order is returned (K9).
 *
 * Time in force: brackets and OCOs are GTC so the stop and take-profit survive
 * overnight holds (R15); the entry itself is cancelled by us after 10 minutes
 * (R19). See docs/OPEN_QUESTIONS.md #15.
 */
type Fetch = typeof fetch;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (base: number) => base + Math.random() * base;
const num = (x: unknown) => (x === null || x === undefined || x === "" ? null : Number(x));

function toOrder(o: any): BrokerOrder {
  return {
    id: o.id,
    clientOrderId: o.client_order_id,
    symbol: o.symbol,
    side: o.side,
    type: o.type === "stop" || o.type === "stop_limit" ? "stop" : o.type,
    orderClass: o.order_class ?? "",
    qty: Number(o.qty),
    filledQty: Number(o.filled_qty ?? 0),
    filledAvgPrice: num(o.filled_avg_price),
    limitPrice: num(o.limit_price),
    stopPrice: num(o.stop_price),
    status: o.status,
    createdAt: new Date(o.created_at),
    filledAt: o.filled_at ? new Date(o.filled_at) : null,
    legs: Array.isArray(o.legs) ? o.legs.map((l: any) => ({ ...toOrder(l), parentId: o.id })) : undefined,
  };
}

export class AlpacaPaperBroker implements Broker {
  readonly kind = "alpaca_paper" as const;
  readonly tradingBaseUrl: string;
  private readonly dataBase: string;
  private readonly headers: Record<string, string>;

  constructor(
    e: Pick<Env, "ALPACA_KEY_ID" | "ALPACA_SECRET_KEY" | "ALPACA_BASE_URL" | "ALPACA_DATA_URL">,
    private readonly f: Fetch = fetch,
  ) {
    this.tradingBaseUrl = assertPaperUrl(e.ALPACA_BASE_URL).origin; // R1 at construction
    this.dataBase = e.ALPACA_DATA_URL.replace(/\/$/, "");
    this.headers = { "APCA-API-KEY-ID": e.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY };
  }

  private async call(base: "trade" | "data", path: string, init: RequestInit = {}, tries = 3): Promise<any> {
    const url = (base === "trade" ? this.tradingBaseUrl : this.dataBase) + path;
    if (base === "trade") assertPaperRequest(url); // R1 on every request
    let last: BrokerError | undefined;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await this.f(url, {
          ...init,
          headers: { ...this.headers, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
        });
        if (r.status === 204) return null;
        const text = await r.text();
        const body = text ? JSON.parse(text) : null;
        if (r.ok) return body;
        const permanent = r.status !== 429 && r.status < 500;
        last = new BrokerError(`${init.method ?? "GET"} ${path} -> ${r.status} ${body?.message ?? ""}`.trim(), r.status, permanent);
        if (permanent) throw last;
      } catch (e) {
        if (e instanceof BrokerError && e.permanent) throw e;
        last = e instanceof BrokerError ? e : new BrokerError(String((e as Error).message), 0, false);
      }
      if (i < tries - 1) await sleep(jitter(500 * 2 ** i));
    }
    throw last ?? new BrokerError("request failed", 0, false);
  }

  async getAccount(): Promise<Account> {
    const a = await this.call("trade", "/v2/account");
    return { status: a.status, equity: Number(a.equity), cash: Number(a.cash), lastEquity: Number(a.last_equity) };
  }
  async getClock(): Promise<Clock> {
    const c = await this.call("trade", "/v2/clock");
    return { now: new Date(c.timestamp), isOpen: c.is_open, nextOpen: new Date(c.next_open), nextClose: new Date(c.next_close) };
  }
  async getCalendar(start: string, end: string): Promise<Session[]> {
    const rows = await this.call("trade", `/v2/calendar?start=${start}&end=${end}`);
    return rows.map((r: any) => ({ date: r.date, open: String(r.open).slice(0, 5), close: String(r.close).slice(0, 5) }));
  }
  async getAsset(symbol: string): Promise<AssetInfo | undefined> {
    try {
      const a = await this.call("trade", `/v2/assets/${encodeURIComponent(symbol)}`, {}, 2);
      return { symbol: a.symbol, class: a.class, exchange: a.exchange, status: a.status, tradable: a.tradable, name: a.name ?? "" };
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return undefined;
      throw e;
    }
  }
  async getQuote(symbol: string): Promise<Quote | undefined> {
    const s = await this.call("data", `/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=iex`, {}, 3);
    if (!s?.latestQuote) return undefined;
    const today = etDate(new Date());
    const barDay = s.dailyBar?.t ? etDate(new Date(s.dailyBar.t)) : undefined;
    const priorClose = barDay === today ? s.prevDailyBar?.c : s.dailyBar?.c; // before today's open, the latest bar IS the prior session
    return {
      bid: Number(s.latestQuote.bp),
      ask: Number(s.latestQuote.ap),
      last: Number(s.latestTrade?.p ?? s.latestQuote.ap),
      priorClose: Number(priorClose ?? s.prevDailyBar?.c),
      ageSec: (Date.now() - Date.parse(s.latestQuote.t)) / 1000,
    };
  }
  /** 20 daily bars from the consolidated (SIP) feed. Free plans may read SIP history older than 15 minutes. */
  async getDailyBars(symbol: string) {
    const end = new Date(Date.now() - 16 * 60_000).toISOString();
    const start = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const r = await this.call("data", `/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&start=${start}&end=${end}&feed=sip&adjustment=raw&limit=40`, {}, 2);
    return (r?.bars ?? []).map((b: any) => ({ c: Number(b.c), v: Number(b.v) }));
  }
  async getSessionOpen(symbol: string, day: string): Promise<number | undefined> {
    const s = await this.call("data", `/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=iex`, {}, 2);
    const barDay = s?.dailyBar?.t ? etDate(new Date(s.dailyBar.t)) : undefined;
    return barDay === day && s.dailyBar.o ? Number(s.dailyBar.o) : undefined;
  }
  async getPositions(): Promise<Position[]> {
    const rows = await this.call("trade", "/v2/positions");
    return rows.map((p: any) => ({
      symbol: p.symbol,
      qty: Number(p.qty),
      marketValue: Number(p.market_value),
      price: Number(p.current_price),
      avgEntry: Number(p.avg_entry_price),
      assetClass: p.asset_class,
    }));
  }
  async getOpenOrders() {
    const rows = await this.call("trade", "/v2/orders?status=open&nested=false&limit=500");
    return rows.map(toOrder);
  }
  async getOrder(id: string) {
    try {
      return toOrder(await this.call("trade", `/v2/orders/${id}?nested=true`, {}, 2));
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return undefined;
      throw e;
    }
  }
  async getOrderByClientId(cid: string) {
    try {
      return toOrder(await this.call("trade", `/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(cid)}&nested=true`, {}, 2));
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return undefined;
      throw e;
    }
  }

  /** Submit, retrying with the same client_order_id; a duplicate means an earlier attempt landed. */
  private async submit(body: Record<string, unknown>): Promise<BrokerOrder> {
    const cid = String(body.client_order_id);
    try {
      return toOrder(await this.call("trade", "/v2/orders", { method: "POST", body: JSON.stringify(body) }, 3));
    } catch (e) {
      const existing = await this.getOrderByClientId(cid).catch(() => undefined);
      if (existing) return existing;
      throw e;
    }
  }
  submitBracket(o: { clientOrderId: string; symbol: string; qty: number; limitPrice: number; stopPrice: number; takeProfit: number }) {
    return this.submit({
      symbol: o.symbol,
      qty: String(o.qty),
      side: "buy",
      type: "limit",
      limit_price: o.limitPrice.toFixed(2),
      time_in_force: "gtc",
      order_class: "bracket",
      take_profit: { limit_price: o.takeProfit.toFixed(2) },
      stop_loss: { stop_price: o.stopPrice.toFixed(2) },
      client_order_id: o.clientOrderId,
    });
  }
  submitOco(o: { clientOrderId: string; symbol: string; qty: number; stopPrice: number; takeProfit: number }) {
    return this.submit({
      symbol: o.symbol,
      qty: String(o.qty),
      side: "sell",
      type: "limit",
      time_in_force: "gtc",
      order_class: "oco",
      take_profit: { limit_price: o.takeProfit.toFixed(2) },
      stop_loss: { stop_price: o.stopPrice.toFixed(2) },
      client_order_id: o.clientOrderId,
    });
  }
  submitMarketSell(o: { clientOrderId: string; symbol: string; qty: number }) {
    return this.submit({ symbol: o.symbol, qty: String(o.qty), side: "sell", type: "market", time_in_force: "day", client_order_id: o.clientOrderId });
  }
  async cancelOrder(id: string) {
    try {
      await this.call("trade", `/v2/orders/${id}`, { method: "DELETE" }, 4);
    } catch (e) {
      // 422 = already filled or cancelled; the caller re-reads the order to confirm the state.
      if (e instanceof BrokerError && (e.status === 422 || e.status === 404)) return;
      throw e;
    }
  }
  async closeAll() {
    await this.call("trade", "/v2/positions?cancel_orders=true", { method: "DELETE" }, 4);
  }
}
