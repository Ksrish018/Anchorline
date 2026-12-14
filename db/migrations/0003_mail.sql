-- C5: email loop, reports and the outbound queue.

-- R23: a loosening asked for "next session" waits; a tightening is always effective at once.
alter table rule_versions add column effective_at timestamptz not null default now();

-- HALTED -> LIVE needs an admin resume AND an explicit Karthik resume email (PRD §6).
alter table system_state add column halt_resume_email_at timestamptz;

-- What kind of reply went out (template name), for the inbox screen.
alter table emails add column reply_kind text;

-- One daily report per trading day (R21, K10).
create table reports (
  date        date primary key,
  outbox_id   bigint,
  gmail_id    text,
  sent_at     timestamptz,
  quiet_day   boolean not null default false,
  created_at  timestamptz not null default now()
);

-- Queue, never lose (PRD §8 sendMail): every outbound mail is written here first.
create table outbox (
  id            bigint generated always as identity primary key,
  to_address    text not null,
  subject       text not null,
  body_text     text not null,
  body_html     text,
  kind          text not null check (kind in ('daily_report', 'reply', 'alert')),
  ref_id        text,
  thread_id     text,
  in_reply_to   text,
  attempts      integer not null default 0,
  sent_gmail_id text,
  sent_at       timestamptz,
  last_error    text,
  created_at    timestamptz not null default now()
);
create index outbox_pending_idx on outbox (created_at) where sent_at is null;

alter table reports enable row level security;
alter table outbox enable row level security;
revoke all on reports from public;
revoke all on outbox from public;
