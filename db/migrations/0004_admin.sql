-- C6: admin action attempts, for the 5-tries-in-10-minutes limit across all server instances (PRD §6).
create table admin_attempts (
  id      bigint generated always as identity primary key,
  key     text not null,          -- hashed client address
  ok      boolean not null,
  action  text,
  at      timestamptz not null default now()
);
create index admin_attempts_key_idx on admin_attempts (key, at);
alter table admin_attempts enable row level security;
revoke all on admin_attempts from public;
