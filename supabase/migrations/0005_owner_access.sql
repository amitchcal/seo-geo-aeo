-- Owner access: a private link that signs the app owner in with no login screen.
-- Only the SHA-256 hash of the link's token is stored. Service role only (RLS on, no policies).
create table if not exists audit.owner_access (
  token_hash text primary key check (char_length(token_hash) = 64),
  email      text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table audit.owner_access enable row level security;
revoke all on audit.owner_access from anon, authenticated;
grant select on audit.owner_access to service_role;
