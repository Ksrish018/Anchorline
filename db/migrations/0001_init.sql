-- Anchorline pilot: initial schema (PRD §9 data model, §6 state machines).
-- Applied once per schema (public = live, demo = demo mode) by scripts/migrate.ts,
-- with search_path set to that schema, so nothing here is schema-qualified.
-- All times are timestamptz stored in UTC (R34).

-- ---------------------------------------------------------------- rules
create table rule_versions (
  version     integer primary key check (version >= 1),
  rules       jsonb not null,
  source      text not null check (source in ('seed', 'email', 'admin')),
  source_ref  text,                       -- email gmail_id or admin actor
  diff        jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- system state (single row)
create table system_state (
  id                 smallint primary key default 1 check (id = 1),
  mode               text not null default 'PAUSED'
                     check (mode in ('LIVE', 'PAUSED', 'EXITS_ONLY', 'HALTED')),
  mode_reason        text not null default 'not yet live',
  equity_start       numeric(14, 2) not null check (equity_start > 0),
  day_start_equity   numeric(14, 2),
  day_start_date     date,
  rule_version       integer not null references rule_versions (version),
  window_start       date not null,
  window_end         date not null check (window_end >= window_start),
  spy_prior_close    numeric(12, 4),
  spy_prior_close_session date,
  spy_first_open     numeric(12, 4),
  spy_first_open_at  timestamptz,
  updated_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------- news items
create table news_items (
  id             bigint generated always as identity primary key,
  source         text not null check (source in ('alpaca_news', 'sec_edgar', 'demo_fixture')),
  source_key     text,                    -- publisher + feed + event type, set once read
  external_id    text not null,
  url            text not null check (url ~ '^https://'),
  headline       text not null check (length(headline) > 0),
  summary        text,
  body_excerpt   text,
  symbols        text[] not null default '{}',
  published_at   timestamptz not null,
  hash           text not null,
  state          text not null default 'NEW'
                 check (state in ('NEW', 'DUPLICATE', 'MAPPED', 'READ', 'SCORED', 'APPROVED', 'SKIPPED')),
  reason_code    text check (reason_code in (
                   'duplicate', 'no_ticker', 'not_tradable', 'stale', 'not_allowed_type', 'model_unknown',
                   'quote_not_found', 'link_dead', 'priced_in', 'illiquid', 'below_threshold', 'rule_blocked',
                   'mode_blocked', 'slot_full', 'invalid_input')),
  event          jsonb,
  score          numeric(6, 4) check (score is null or (score >= 0 and score <= 1)),
  score_parts    jsonb,
  prompt_version text,
  shadow_return  numeric(10, 6),
  shadow_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (source, external_id),
  -- one end state, one reason (PRD §6)
  check (state <> 'SKIPPED' or reason_code is not null),
  check (state <> 'DUPLICATE' or reason_code = 'duplicate')
);
create index news_items_hash_idx on news_items (hash, created_at);
create index news_items_state_idx on news_items (state, published_at);

-- ---------------------------------------------------------------- trades
create table trades (
  id              text primary key check (id ~ '^AL-[0-9]{4}-[0-9]{3}$'),
  news_item_id    bigint not null references news_items (id),   -- R2 / K3: every entry has a news cause
  symbol          text not null check (symbol ~ '^[A-Z.]{1,6}$'),
  state           text not null default 'PROPOSED'
                  check (state in ('PROPOSED', 'GATE_REJECTED', 'SUBMITTED', 'OPEN', 'CLOSING', 'CLOSED', 'CANCELLED')),
  reject_rule     text,
  score           numeric(6, 4) not null check (score >= 0 and score <= 1),
  size_pct        numeric(6, 3) not null check (size_pct > 0 and size_pct <= 20),  -- R24 envelope ceiling
  qty             integer not null check (qty >= 1),                                -- whole shares (brackets)
  entry_order_id  text,
  entry_price     numeric(14, 4),
  entry_at        timestamptz,
  exit_by         timestamptz not null,
  stop_price      numeric(14, 4),
  target_price    numeric(14, 4),
  exit_order_id   text,
  exit_price      numeric(14, 4),
  exit_at         timestamptz,
  exit_reason     text check (exit_reason in ('stop', 'take_profit', 'time_exit', 'exit_trigger', 'trim', 'rule_change', 'halt', 'window_end')),
  return_pct      numeric(10, 6),
  spy_return_pct  numeric(10, 6),
  beat_spy        boolean,
  rule_version    integer not null references rule_versions (version),
  gate_checks     jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (state <> 'GATE_REJECTED' or reject_rule is not null),
  check (state <> 'CLOSED' or (exit_reason is not null and exit_at is not null))
);
create index trades_state_idx on trades (state);
create index trades_symbol_idx on trades (symbol, created_at);

-- ---------------------------------------------------------------- orders
create table orders (
  client_order_id  text primary key check (client_order_id ~ '^AL-[0-9]{4}-[0-9]{3}-(BUY|SELL)(-[0-9]+)?$'),
  alpaca_id        text unique,
  trade_id         text not null references trades (id),
  side             text not null check (side in ('buy', 'sell')),
  type             text not null check (type in ('limit', 'market')),
  order_class      text check (order_class in ('simple', 'bracket')),
  qty              integer not null check (qty >= 1),
  limit_price      numeric(14, 4),
  status           text not null default 'pending',
  filled_qty       integer not null default 0 check (filled_qty >= 0),
  filled_avg_price numeric(14, 4),
  raw              jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index orders_trade_idx on orders (trade_id);

-- ---------------------------------------------------------------- source trust (R33)
create table source_trust_priors (
  category  text primary key,            -- sec_filing | press_release | news | analyst
  wins      numeric(8, 2) not null check (wins > 0),
  losses    numeric(8, 2) not null check (losses > 0)
);

create table source_trust (
  source_key  text primary key,
  category    text not null references source_trust_priors (category),
  wins        numeric(8, 2) not null check (wins > 0),
  losses      numeric(8, 2) not null check (losses > 0),
  trust       numeric(6, 4) generated always as (least(0.9, greatest(0.2, wins / (wins + losses)))) stored,
  updated_at  timestamptz not null default now()
);

create table source_trust_events (
  id          bigint generated always as identity primary key,
  source_key  text not null references source_trust (source_key),
  delta_wins  numeric(6, 2) not null default 0,
  delta_losses numeric(6, 2) not null default 0,
  cause_type  text not null check (cause_type in ('closed_trade', 'shadow_outcome')),
  cause_id    text not null,
  trust_before numeric(6, 4),
  trust_after  numeric(6, 4),
  at          timestamptz not null default now(),
  unique (cause_type, cause_id, source_key),           -- a rerun never double-counts
  check ((cause_type = 'closed_trade' and delta_wins + delta_losses = 1)
      or (cause_type = 'shadow_outcome' and delta_wins + delta_losses = 0.5))
);

-- ---------------------------------------------------------------- emails
create table emails (
  gmail_id            text primary key,
  thread_id           text,
  from_address        text not null,
  subject             text,
  received_at         timestamptz not null,
  auth_pass           boolean not null,
  intent              text check (intent in ('rule_change', 'pause', 'resume', 'stop', 'question', 'trade_instruction', 'other')),
  parsed              jsonb,
  body_excerpt        text,                -- deleted after 30 days (PRD §11 Q2)
  outcome             text check (outcome in ('applied', 'refused', 'answered', 'quarantined', 'uninterpretable', 'pending')),
  outcome_reason      text,
  reply_gmail_id      text,
  replied_at          timestamptz,
  rule_version_after  integer references rule_versions (version),
  created_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------- daily snapshots
create table daily_snapshots (
  date             date primary key,
  equity           numeric(14, 2) not null,
  cash             numeric(14, 2) not null,
  nav              numeric(12, 6) not null,
  spy_close        numeric(12, 4),
  trades_opened    integer not null default 0,
  trades_closed    integer not null default 0,
  completed_total  integer not null default 0,
  model_cost_usd   numeric(10, 4) not null default 0,
  infra_cost_usd   numeric(10, 4) not null default 0,
  created_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------- families (R31, sample data only)
create table families (
  code          text primary key check (code ~ '^F[0-9]{2}$'),
  display_name  text not null,
  units         numeric(12, 4) not null check (units > 0),
  sample        boolean not null default true check (sample)   -- never real family data
);

-- ---------------------------------------------------------------- model calls (cost, R32)
create table model_calls (
  id              bigint generated always as identity primary key,
  step            text not null check (step in ('event_reader', 'email_reader', 'report_summary', 'eval_judge')),
  model           text not null,
  prompt_version  text not null,
  ref_id          text,
  tokens_in       integer not null default 0,
  tokens_out      integer not null default 0,
  cost_usd        numeric(10, 6) not null default 0,
  latency_ms      integer,
  ok              boolean not null,
  error           text,
  trace_id        text,
  at              timestamptz not null default now()
);
create index model_calls_at_idx on model_calls (at);

-- ---------------------------------------------------------------- heartbeats
create table heartbeats (
  job          text primary key,
  last_run_at  timestamptz,
  last_ok_at   timestamptz,
  last_error   text,
  runs         integer not null default 0
);

-- ---------------------------------------------------------------- audit log (append-only)
create table audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      text not null,
  entity     text not null,
  entity_id  text not null,
  before     jsonb,
  after      jsonb,
  rule_code  text
);
create index audit_log_entity_idx on audit_log (entity, entity_id, at);

create function audit_log_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function audit_log_append_only();
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_log_append_only();

-- ---------------------------------------------------------------- row-level security (PRD §9)
-- RLS is on for every table. The server connects as the table owner (which
-- bypasses RLS); any other role (for example Neon's Data API roles) sees nothing.
-- Public views read only through server routes with whitelisted fields.
do $$
declare t text;
begin
  foreach t in array array['rule_versions', 'system_state', 'news_items', 'trades', 'orders',
                           'source_trust_priors', 'source_trust', 'source_trust_events', 'emails',
                           'daily_snapshots', 'families', 'model_calls', 'heartbeats', 'audit_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public', t);
  end loop;
end $$;
