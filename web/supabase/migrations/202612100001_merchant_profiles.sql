create table if not exists public.merchant_profiles (
  chain_id bigint not null,
  merchant_wallet text not null,
  metadata_hash text not null,
  profile jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (chain_id, metadata_hash)
);

create index if not exists merchant_profiles_wallet
  on public.merchant_profiles (chain_id, merchant_wallet);

alter table public.merchant_profiles enable row level security;
revoke all on public.merchant_profiles from anon, authenticated;
grant all on public.merchant_profiles to service_role;
