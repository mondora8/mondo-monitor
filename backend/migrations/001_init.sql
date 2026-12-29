create table admins (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name_enc text not null,
  password_hash text not null,
  role text not null check (role in ('owner','admin','viewer')),
  disabled boolean not null default false,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);

create table devices (
  id uuid primary key default gen_random_uuid(),
  name_enc text not null,
  manufacturer text not null default '',
  model text not null default '',
  android_version text not null default '',
  sdk_int int,
  app_version text not null default '',
  battery int,
  charging boolean,
  online boolean not null default false,
  socket_seen_at timestamptz,
  last_seen_at timestamptz,
  -- Derived from the live consent record and the permissions the phone reports. Never set by an admin.
  monitoring text not null default 'inactive' check (monitoring in ('inactive','active','limited','blocked')),
  permissions jsonb not null default '{}',
  location_interval_sec int not null default 300 check (location_interval_sec between 60 and 86400),
  sync_original_media boolean not null default true,
  created_at timestamptz not null default now()
);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references admins on delete cascade,
  device_id uuid references devices on delete cascade,
  family_id uuid not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  rotated_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check ((admin_id is null) <> (device_id is null))
);
create index on refresh_tokens (family_id);
create index on refresh_tokens (admin_id);
create index on refresh_tokens (device_id);

create table enrollment_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  label_enc text not null,
  created_by uuid references admins on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- Append-only. device_id is deliberately not a foreign key: proof of consent (and of its
-- withdrawal) has to survive deletion of the device it was about.
create table consents (
  id bigint generated always as identity primary key,
  device_id uuid not null,
  action text not null check (action in ('granted','changed','withdrawn')),
  features jsonb not null,
  notice_version text not null,
  notice_text text not null,
  at timestamptz not null default now()
);
create index on consents (device_id, id desc);

create table installed_apps (
  device_id uuid not null references devices on delete cascade,
  package text not null,
  label text not null,
  version text not null default '',
  installed_at timestamptz,
  updated_at timestamptz,
  primary key (device_id, package)
);

create table usage_sessions (
  device_id uuid not null references devices on delete cascade,
  kind text not null check (kind in ('app','screen')),
  package text not null default '',
  day date not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  primary key (device_id, kind, package, started_at),
  check (ended_at >= started_at)
);
create index on usage_sessions (device_id, day);

create table activity_events (
  id bigint generated always as identity primary key,
  device_id uuid not null references devices on delete cascade,
  client_id uuid not null,
  type text not null,
  detail_enc text,
  day date not null,
  at timestamptz not null,
  unique (device_id, client_id)
);
create index on activity_events (device_id, at desc);

create table text_entries (
  id bigint generated always as identity primary key,
  device_id uuid not null references devices on delete cascade,
  client_id uuid not null,
  text_enc text not null,
  field text not null default '',
  at timestamptz not null,
  unique (device_id, client_id)
);
create index on text_entries (device_id, at desc);

create table locations (
  id bigint generated always as identity primary key,
  device_id uuid not null references devices on delete cascade,
  client_id uuid not null,
  point_enc text not null,
  at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (device_id, client_id)
);
create index on locations (device_id, at desc);

create table media (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references devices on delete cascade,
  client_id text not null,
  kind text not null check (kind in ('photo','video')),
  mime text not null,
  name_enc text not null,
  size_bytes bigint not null,
  width int,
  height int,
  duration_ms bigint,
  taken_at timestamptz,
  object_key text not null,
  thumb_key text not null,
  has_original boolean not null default true,
  status text not null default 'pending' check (status in ('pending','ready')),
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  unique (device_id, client_id)
);
create index on media (device_id, status, uploaded_at desc);

-- Objects to be removed from S3. Each is deleted at once, then again after every upload link that
-- could still write to it has expired; only then does its row go.
create table storage_deletions (
  key text primary key,
  attempts int not null default 0,
  deleted_at timestamptz,
  queued_at timestamptz not null default now()
);

create table notifications (
  id bigint generated always as identity primary key,
  device_id uuid references devices on delete cascade,
  type text not null,
  detail text not null default '',
  count int not null default 1,
  at timestamptz not null default now()
);
create index on notifications (at desc);
create table notification_reads (
  notification_id bigint not null references notifications on delete cascade,
  admin_id uuid not null references admins on delete cascade,
  primary key (notification_id, admin_id)
);

create table audit_logs (
  id bigint generated always as identity primary key,
  actor_type text not null check (actor_type in ('admin','device','system')),
  actor_id uuid,
  actor_label text not null default '',
  action text not null,
  device_id uuid,
  detail jsonb not null default '{}',
  ip text,
  at timestamptz not null default now()
);
create index on audit_logs (at desc);
create function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit and consent records are append-only'; end $$;
create trigger audit_no_change before update or delete on audit_logs for each row execute function audit_immutable();
create trigger consent_no_change before update or delete on consents for each row execute function audit_immutable();
