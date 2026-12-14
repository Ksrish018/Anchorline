-- C4 pipeline additions.

-- Ingest cursors (news cursor, EDGAR last-seen), one row per feed.
create table cursors (
  name        text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);
alter table cursors enable row level security;
revoke all on cursors from public;

-- Job leases: a lease row works through the Neon pooler, unlike session advisory locks.
alter table heartbeats add column lease_until timestamptz;
alter table heartbeats add column lease_owner text;

-- News items: trust category, and whether an exit-trigger item has been acted on.
alter table news_items add column category text references source_trust_priors (category);
alter table news_items add column exit_trigger_used boolean not null default false;

-- Trades: SPY over the same hold (baseline per trade), exit-leg order, trigger item.
alter table trades add column spy_entry_price numeric(12, 4);
alter table trades add column spy_exit_price numeric(12, 4);
alter table trades add column legs_order_id text;
alter table trades add column exit_trigger_item_id bigint references news_items (id);
alter table trades add column trust_counted boolean not null default false;
alter table trades add column source_key text;

-- System state: the reason code behind the current mode (for automatic resets) and feed health.
alter table system_state add column mode_reason_code text;
alter table system_state add column news_feed_last_ok timestamptz;
alter table system_state add column edgar_feed_last_ok timestamptz;
