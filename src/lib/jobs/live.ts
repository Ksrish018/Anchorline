import { env } from "../env";
import { db } from "../db";
import { AlpacaPaperBroker } from "../broker/alpaca";
import { geminiClient } from "../llm/gemini";
import { langfuseTracer } from "../llm/langfuse";
import { fetchNews } from "../ingest/alpaca-news";
import { fetchFilings } from "../ingest/edgar";
import { secSectorLookup } from "../ingest/sector";
import { checkLink } from "../links";
import { GmailClient } from "../mail/gmail";
import type { JobCtx } from "./context";

/** The production job context: Alpaca paper, Gemini, Langfuse, real feeds, schema "public". */
export function liveCtx(): JobCtx {
  const e = env();
  return {
    schema: "public",
    pool: db(),
    broker: new AlpacaPaperBroker(e), // asserts the paper URL (R1)
    now: () => new Date(),
    reader: {
      llm: geminiClient(e.GEMINI_API_KEY),
      models: { primary: e.GEMINI_MODEL_PRIMARY, fallback: e.GEMINI_MODEL_FALLBACK },
      trace: langfuseTracer({ host: e.LANGFUSE_HOST, publicKey: e.LANGFUSE_PUBLIC_KEY, secretKey: e.LANGFUSE_SECRET_KEY }),
      capUsd: e.DAILY_MODEL_BUDGET_USD,
    },
    feeds: {
      news: (since) => fetchNews(e, since),
      filings: (since) => fetchFilings(e.SEC_USER_AGENT, since),
    },
    checkLink: (url) => checkLink(url),
    sectorOf: secSectorLookup(e.SEC_USER_AGENT),
    mail: new GmailClient(e),
    addresses: { self: e.GMAIL_ADDRESS, authorizedSender: e.AUTHORIZED_SENDER, reportTo: e.REPORT_TO, alertTo: process.env.WATCHDOG_ALERT_TO || undefined },
    dashboardUrl: `${e.APP_BASE_URL.replace(/\/$/, "")}/desk`,
    log: (line) => console.log(line),
  };
}
