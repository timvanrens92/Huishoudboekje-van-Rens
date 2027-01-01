-- Huishoudboekje: database-opzet voor Supabase.
-- Plak dit hele bestand in Supabase → SQL Editor → New query → Run.
-- Het is veilig om het later nog eens te draaien.

begin;

-- 1. Leden: alleen deze e-mailadressen hebben toegang.
create table if not exists public.members (
  email text primary key check (email = lower(email)),
  name  text not null check (length(name) between 1 and 40)
);

-- Lid zijn betekent: e-mailadres staat in members, én wie inloggen in twee
-- stappen heeft aangezet, heeft in deze sessie ook echt de code ingevoerd.
create or replace function public.is_member()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.members m
    join auth.users u on lower(u.email) = m.email
    where u.id = (select auth.uid())
  ) and (
    coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
    or not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = (select auth.uid()) and f.status = 'verified'
    )
  );
$$;

-- 2. Gegevens. Bedragen staan in hele centen, zodat er nooit afrondingsfouten ontstaan.
create table if not exists public.categories (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('uitgave', 'inkomst')),
  name         text not null check (length(name) between 1 and 40),
  budget_cents integer check (budget_cents > 0),
  archived     boolean not null default false,
  created_at   timestamptz not null default now(),
  unique (id, kind)
);

create table if not exists public.recurring (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('uitgave', 'inkomst')),
  amount_cents integer not null check (amount_cents > 0),
  category_id  uuid not null,
  description  text not null default '' check (length(description) <= 200),
  paid_by      text references public.members (email) on update cascade on delete set null,
  every        integer not null default 1 check (every between 1 and 12),
  unit         text not null default 'month' check (unit in ('week', 'month')),
  start_date   date not null,
  end_date     date,
  booked_until date,
  created_at   timestamptz not null default now(),
  foreign key (category_id, kind) references public.categories (id, kind)
);

create table if not exists public.transactions (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('uitgave', 'inkomst')),
  amount_cents integer not null check (amount_cents > 0),
  category_id  uuid not null,
  date         date not null,
  description  text not null default '' check (length(description) <= 200),
  paid_by      text references public.members (email) on update cascade on delete set null,
  recurring_id uuid references public.recurring (id) on delete set null,
  created_at   timestamptz not null default now(),
  foreign key (category_id, kind) references public.categories (id, kind),
  unique (recurring_id, date)
);
create index if not exists transactions_date on public.transactions (date);
-- Kenmerk van de bankregel (een hash), zodat dezelfde regel maar één keer geboekt kan worden.
alter table public.transactions add column if not exists import_key text unique;
-- Bij welke import een boeking hoort. import_linked: de boeking bestond al en is er alleen aan gekoppeld.
alter table public.transactions add column if not exists import_id uuid;
alter table public.transactions add column if not exists import_linked boolean not null default false;

-- Rekeningen, met de potjes erbinnen. Het saldo vul je zelf in; balance_date is de dag waarop het klopte.
-- Bij spaarrekeningen en potjes telt de app de overboekingen van na die dag erbij op.
create table if not exists public.accounts (
  id            uuid primary key default gen_random_uuid(),
  parent_id     uuid references public.accounts (id) on delete cascade,
  kind          text not null check (kind in ('betaal', 'spaar', 'schuld', 'potje')),
  bank          text not null default '' check (length(bank) <= 40),
  name          text not null check (length(name) between 1 and 60),
  iban          text check (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$'), -- om eigen overboekingen te herkennen
  balance_cents integer not null default 0,
  balance_date  date not null default (now() at time zone 'Europe/Amsterdam')::date,
  created_at    timestamptz not null default now(),
  check ((kind = 'potje') = (parent_id is not null))
);
-- Voor het verloop bij Voorspelling. interest: rente per schijf, zoals [{"from_cents": 0, "percent": 1.5}].
-- monthly_cents: wat er per maand bij komt of af gaat; leeg betekent dat de app het schat.
alter table public.accounts add column if not exists interest jsonb check (jsonb_typeof(interest) = 'array');
alter table public.accounts add column if not exists monthly_cents integer;
-- Overboekingen van balance_date zelf: {"id": true} telt nog mee, {"id": false} zat al in het saldo.
alter table public.accounts add column if not exists same_day jsonb not null default '{}' check (jsonb_typeof(same_day) = 'object');

-- Overboekingen tussen eigen rekeningen en potjes; geen inkomsten of uitgaven.
-- Beide rekeningen hebben hun eigen bankregel, vandaar twee kenmerken.
create table if not exists public.transfers (
  id           uuid primary key default gen_random_uuid(),
  from_id      uuid not null references public.accounts (id) on delete cascade,
  to_id        uuid not null references public.accounts (id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  date         date not null,
  description  text not null default '' check (length(description) <= 200),
  key_out      text unique,
  key_in       text unique,
  import_id    uuid,
  created_at   timestamptz not null default now(),
  check (from_id <> to_id)
);
-- Eenmalig: telt niet mee in het gemiddelde per maand bij Voorspelling.
alter table public.transfers add column if not exists one_off boolean not null default false;

-- Doelen: een deel van het saldo van een rekening of potje dat je opzij zet. Het geld blijft daar gewoon staan.
create table if not exists public.goals (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references public.accounts (id) on delete cascade,
  name         text not null check (length(name) between 1 and 60),
  target_cents integer not null check (target_cents > 0),
  saved_cents  integer not null default 0 check (saved_cents >= 0),
  created_at   timestamptz not null default now()
);

-- 3. Beveiliging: zonder lidmaatschap is er niets te lezen of te schrijven.
alter table public.members      enable row level security;
alter table public.categories   enable row level security;
alter table public.recurring    enable row level security;
alter table public.transactions enable row level security;
alter table public.accounts     enable row level security;
alter table public.transfers    enable row level security;
alter table public.goals        enable row level security;

revoke all on public.members, public.categories, public.recurring, public.transactions, public.accounts, public.transfers, public.goals from anon, authenticated;
grant select on public.members to authenticated;
grant select, insert, update, delete on public.categories, public.recurring, public.transactions, public.accounts, public.transfers, public.goals to authenticated;

drop policy if exists "alleen leden" on public.members;
create policy "alleen leden" on public.members for select to authenticated
  using ((select public.is_member()));
drop policy if exists "alleen leden" on public.categories;
create policy "alleen leden" on public.categories for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "alleen leden" on public.recurring;
create policy "alleen leden" on public.recurring for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "alleen leden" on public.transactions;
create policy "alleen leden" on public.transactions for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "alleen leden" on public.accounts;
create policy "alleen leden" on public.accounts for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "alleen leden" on public.transfers;
create policy "alleen leden" on public.transfers for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "alleen leden" on public.goals;
create policy "alleen leden" on public.goals for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));

-- 4. Vaste posten boeken tot en met vandaag. De app roept dit aan bij het openen.
--    Elke datum wordt één keer geboekt, ook als twee telefoons tegelijk openen,
--    en een boeking die je weggooit komt niet terug.
create or replace function public.book_recurring()
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  r       public.recurring;
  vandaag date := (now() at time zone 'Europe/Amsterdam')::date;
  aantal  integer := 0;
  n       integer;
begin
  for r in
    select * from public.recurring
    where start_date <= vandaag and (booked_until is null or booked_until < vandaag)
    for update
  loop
    insert into public.transactions (kind, amount_cents, category_id, date, description, paid_by, recurring_id)
    select r.kind, r.amount_cents, r.category_id, d.dag, r.description, r.paid_by, r.id
    from generate_series(0, 2000) as g(i)
    cross join lateral (
      select (r.start_date + g.i * r.every * ('1 ' || r.unit)::interval)::date as dag
    ) d
    where d.dag <= vandaag
      and (r.booked_until is null or d.dag > r.booked_until)
      and (r.end_date is null or d.dag <= r.end_date)
    on conflict (recurring_id, date) do nothing;
    get diagnostics n = row_count;
    aantal := aantal + n;
    update public.recurring set booked_until = vandaag where id = r.id;
  end loop;
  return aantal;
end;
$$;

-- Draait één import terug: wat erbij kwam verdwijnt, wat er al stond blijft en wordt losgekoppeld.
create or replace function public.undo_import(which uuid)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare n integer;
begin
  update public.transactions set import_key = null, import_id = null, import_linked = false
    where import_id = which and import_linked;
  delete from public.transfers where import_id = which;
  delete from public.transactions where import_id = which;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.is_member(), public.book_recurring(), public.undo_import(uuid) from public, anon;
grant execute on function public.is_member(), public.book_recurring(), public.undo_import(uuid) to authenticated;

-- 5. Startcategorieën (alleen als er nog geen zijn; in de app aan te passen).
insert into public.categories (kind, name)
select * from (values
  ('uitgave', 'Boodschappen'), ('uitgave', 'Wonen'), ('uitgave', 'Energie en water'),
  ('uitgave', 'Verzekeringen'), ('uitgave', 'Abonnementen'), ('uitgave', 'Vervoer'),
  ('uitgave', 'Zorg'), ('uitgave', 'Kleding'), ('uitgave', 'Uit en vrije tijd'),
  ('uitgave', 'Sparen'), ('uitgave', 'Overig'),
  ('inkomst', 'Salaris'), ('inkomst', 'Toeslagen'), ('inkomst', 'Overig')
) v
where not exists (select 1 from public.categories);

-- 6. Live bijwerken op elkaars telefoon.
do $$
declare t text;
begin
  foreach t in array array['categories', 'recurring', 'transactions', 'accounts', 'transfers', 'goals'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

commit;
