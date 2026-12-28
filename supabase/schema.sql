-- Brigotta Water: paste ALL of this into Supabase > SQL Editor and press Run.
-- Safe to run more than once.

create table if not exists public.settings (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  business_name text not null default 'Brigotta Water',
  phone text not null default '',
  momo text not null default '',
  unit_name text not null default 'unit',
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0)
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  phone text not null default '',
  location text not null default '',
  rate numeric(12,2) not null default 0 check (rate >= 0),
  opening_balance numeric(12,2) not null default 0 check (opening_balance >= 0),
  active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);

create table if not exists public.bills (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  customer_id uuid not null,
  month date not null check (extract(day from month) = 1),
  amount numeric(12,2) not null check (amount >= 0),
  created_at timestamptz not null default now(),
  unique (customer_id, month),
  foreign key (customer_id, owner_id) references public.customers (id, owner_id) on delete restrict
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  receipt_no bigint generated always as identity,
  owner_id uuid not null default auth.uid(),
  customer_id uuid not null,
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null default current_date,
  method text not null default 'Cash' check (method in ('Cash','Mobile Money','Bank')),
  note text not null default '',
  voided boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (customer_id, owner_id) references public.customers (id, owner_id) on delete restrict
);

-- Meter readings (also upgrades a database set up with the earlier version).
alter table public.customers add column if not exists meter_no text not null default '';
alter table public.customers add column if not exists start_reading numeric(12,3) not null default 0 check (start_reading >= 0);
alter table public.bills add column if not exists prev_reading numeric(12,3) check (prev_reading >= 0);
alter table public.bills add column if not exists reading numeric(12,3) check (reading >= prev_reading);
alter table public.bills add column if not exists units numeric(12,3) check (units >= 0);
alter table public.bills alter column units type numeric(12,3);
alter table public.bills add column if not exists price numeric(12,2) check (price >= 0);
alter table public.bills drop constraint if exists bills_amount_check;
alter table public.bills add constraint bills_amount_check check (amount >= 0);

create index if not exists bills_owner_month on public.bills (owner_id, month);
create index if not exists payments_owner_date on public.payments (owner_id, paid_on);

-- Row Level Security: a signed-in person can only ever see their own records.
alter table public.settings  enable row level security;
alter table public.customers enable row level security;
alter table public.bills     enable row level security;
alter table public.payments  enable row level security;

do $$
declare t text;
begin
  foreach t in array array['settings','customers','bills','payments'] loop
    execute format('drop policy if exists own_rows on public.%I', t);
    execute format('create policy own_rows on public.%I for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid())', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select, insert, update on public.settings, public.customers to authenticated;
grant delete on public.customers to authenticated;
grant select, insert, delete on public.bills to authenticated;
-- Money received can never be edited or deleted, only marked as cancelled.
grant select, insert on public.payments to authenticated;
grant update (voided) on public.payments to authenticated;
