create table if not exists public.invoice_subscriptions (
  chain_id bigint not null,
  treasury_address text not null,
  customer_wallet text not null,
  merchant_wallet text not null,
  account_id numeric(78, 0) not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (chain_id, treasury_address, customer_wallet, merchant_wallet)
);

create table if not exists public.invoices (
  invoice_id text primary key,
  chain_id bigint not null,
  treasury_address text not null,
  account_id numeric(78, 0) not null,
  customer_wallet text not null,
  merchant_wallet text not null,
  amount numeric(78, 0) not null check (amount > 0),
  description text not null check (char_length(description) between 1 and 240),
  description_hash text not null,
  expires_at timestamptz not null,
  invoice_signature text not null,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'cancelled', 'expired')),
  transaction_hash text,
  created_at timestamptz not null default now()
);

create index if not exists invoices_customer_inbox
  on public.invoices (chain_id, treasury_address, customer_wallet, created_at desc);
create index if not exists invoices_merchant_inbox
  on public.invoices (chain_id, treasury_address, merchant_wallet, created_at desc);

alter table public.invoice_subscriptions enable row level security;
alter table public.invoices enable row level security;

revoke all on public.invoice_subscriptions from anon, authenticated;
revoke all on public.invoices from anon, authenticated;
grant all on public.invoice_subscriptions to service_role;
grant all on public.invoices to service_role;
