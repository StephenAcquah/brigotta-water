-- Brigotta Water: paste ALL of this into Supabase > SQL Editor and press Run.
-- Safe to run more than once.

create table if not exists public.settings (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  business_name text not null default 'Brigotta Water',
  phone text not null default '',
  momo text not null default '',
  unit_name text not null default 'unit',
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0),
  charges jsonb not null default '[]'::jsonb
);
alter table public.settings add column if not exists charges jsonb not null default '[]'::jsonb;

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
  charges jsonb not null default '[]'::jsonb,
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

-- A business owner can invite managers and staff into the same business.
create table if not exists public.team_members (
  owner_id uuid not null references auth.users(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role text not null check (role in ('owner','manager','staff')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (owner_id, user_id),
  check ((role = 'owner') = (owner_id = user_id))
);

-- Existing records belong to the account that created them.
with existing_owners as (
  select owner_id from public.settings
  union select owner_id from public.customers
  union select owner_id from public.bills
  union select owner_id from public.payments
)
insert into public.team_members (owner_id, user_id, email, role)
select o.owner_id, o.owner_id, coalesce(u.email, ''), 'owner'
from existing_owners o
left join auth.users u on u.id = o.owner_id
on conflict (user_id) do nothing;

alter table public.team_members add column if not exists full_name text not null default '';

create or replace function public.is_business_member(target_owner uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where owner_id = target_owner and user_id = auth.uid() and active
  );
$$;

create or replace function public.can_manage_business(target_owner uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where owner_id = target_owner and user_id = auth.uid()
      and active and role in ('owner', 'manager')
  );
$$;

-- Create the first business for an account, but never replace an existing or removed membership.
create or replace function public.ensure_team_membership()
returns table (team_owner_id uuid, team_role text, team_email text, is_active boolean)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  current_user_id uuid := auth.uid();
  current_email text;
begin
  if current_user_id is null then
    raise exception 'Sign in is required.';
  end if;

  select email into current_email from auth.users where id = current_user_id;
  insert into public.team_members (owner_id, user_id, email, role)
  values (current_user_id, current_user_id, coalesce(current_email, ''), 'owner')
  on conflict (user_id) do nothing;

  return query
    select m.owner_id, m.role, m.email, m.active
    from public.team_members m
    where m.user_id = current_user_id;
end;
$$;

-- Meter readings (also upgrades a database set up with the earlier version).
alter table public.customers add column if not exists meter_no text not null default '';
alter table public.customers add column if not exists start_reading numeric(12,3) not null default 0 check (start_reading >= 0);
alter table public.bills add column if not exists prev_reading numeric(12,3) check (prev_reading >= 0);
alter table public.bills add column if not exists reading numeric(12,3) check (reading >= prev_reading);
alter table public.bills add column if not exists units numeric(12,3) check (units >= 0);
alter table public.bills alter column units type numeric(12,3);
alter table public.bills add column if not exists price numeric(12,2) check (price >= 0);
alter table public.bills add column if not exists charges jsonb not null default '[]'::jsonb;
alter table public.bills drop constraint if exists bills_amount_check;
alter table public.bills add constraint bills_amount_check check (amount >= 0);

create index if not exists bills_owner_month on public.bills (owner_id, month);
create index if not exists payments_owner_date on public.payments (owner_id, paid_on);

-- Row Level Security: signed-in members can only see records for their business.
alter table public.settings  enable row level security;
alter table public.customers enable row level security;
alter table public.bills     enable row level security;
alter table public.payments  enable row level security;
alter table public.team_members enable row level security;

drop policy if exists own_rows on public.settings;
drop policy if exists own_rows on public.customers;
drop policy if exists own_rows on public.bills;
drop policy if exists own_rows on public.payments;
drop policy if exists business_read on public.settings;
drop policy if exists business_manage on public.settings;
drop policy if exists business_access on public.customers;
drop policy if exists business_access on public.bills;
drop policy if exists business_access on public.payments;
drop policy if exists team_read on public.team_members;

create policy business_read on public.settings for select to authenticated
  using (public.is_business_member(owner_id));
create policy business_manage on public.settings for all to authenticated
  using (public.can_manage_business(owner_id))
  with check (public.can_manage_business(owner_id));
create policy business_access on public.customers for all to authenticated
  using (public.is_business_member(owner_id))
  with check (public.is_business_member(owner_id));
create policy business_access on public.bills for all to authenticated
  using (public.is_business_member(owner_id))
  with check (public.is_business_member(owner_id));
create policy business_access on public.payments for all to authenticated
  using (public.is_business_member(owner_id))
  with check (public.is_business_member(owner_id));
create policy team_read on public.team_members for select to authenticated
  using (user_id = auth.uid() or public.can_manage_business(owner_id));

revoke all on public.settings, public.customers, public.bills, public.payments, public.team_members from anon, authenticated;
revoke all on function public.is_business_member(uuid) from public;
revoke all on function public.can_manage_business(uuid) from public;
revoke all on function public.ensure_team_membership() from public;
grant execute on function public.is_business_member(uuid), public.can_manage_business(uuid), public.ensure_team_membership() to authenticated;

grant select, insert, update on public.settings to authenticated;
grant select, insert, update, delete on public.customers to authenticated;
grant select, insert, delete on public.bills to authenticated;
-- Money received can never be edited or deleted, only marked as cancelled.
grant select, insert on public.payments to authenticated;
grant update (voided) on public.payments to authenticated;
grant select on public.team_members to authenticated;
