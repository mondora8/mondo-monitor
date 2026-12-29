-- Support for hosts without a permanently running process (see "Hosting on Vercel" in the README).

-- Phones that check in over HTTP say when they will be back; later than this means offline.
alter table devices add column online_until timestamptz;
alter table devices add column sync_requested_at timestamptz;

-- What dashboards would hear over the WebSocket, for those that ask instead. Topic names only, no content.
create table changes (
  id bigint generated always as identity primary key,
  topic text not null,
  device_id uuid,
  extra jsonb not null default '{}',
  at timestamptz not null default clock_timestamp()
);

-- Attempts per address or account, shared by all server instances. Keys are hashed.
create table rate_hits (
  key text primary key,
  hits int not null,
  reset_at timestamptz not null
);

create table upload_counts (
  month date primary key,
  n int not null
);
