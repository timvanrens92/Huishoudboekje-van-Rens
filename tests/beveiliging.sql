insert into auth.users values
  ('00000000-0000-0000-0000-000000000001', 'Een@voorbeeld.nl'),
  ('00000000-0000-0000-0000-000000000002', 'twee@voorbeeld.nl'),
  ('00000000-0000-0000-0000-000000000003', 'vreemde@voorbeeld.nl');
insert into public.members values ('een@voorbeeld.nl', 'Een'), ('twee@voorbeeld.nl', 'Twee');

create function pg_temp.als(n int, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || n, 'aal', aal)::text, false)
$$;
create function pg_temp.moet(ok boolean, wat text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'MISLUKT: %', wat; end if; end $$;
create function pg_temp.geweigerd(q text, wat text) returns void language plpgsql as $$
begin
  begin execute q; exception when insufficient_privilege then return; end;
  raise exception 'MISLUKT, niet geweigerd: %', wat;
end $$;

-- Eén lid schrijft, het andere lid ziet en wijzigt het.
set role authenticated;
select pg_temp.als(1);
insert into public.transactions (kind, amount_cents, category_id, date)
  select kind, 1250, id, '2026-01-01' from public.categories where name = 'Boodschappen';
select pg_temp.als(2);
select pg_temp.moet((select count(*) = 1 from public.transactions), 'partner ziet de boeking');
update public.transactions set amount_cents = 1300;
select pg_temp.moet((select amount_cents = 1300 from public.transactions), 'partner wijzigt de boeking');
select pg_temp.geweigerd($$insert into public.members values ('x@y.nl', 'X')$$, 'lid voegt lid toe');

-- Dezelfde bankregel kan maar één keer geboekt worden, ook als beide leden hem importeren.
insert into public.transactions (kind, amount_cents, category_id, date, import_key)
  select kind, 500, id, '2026-01-02', 'bankregel' from public.categories where name = 'Boodschappen';
select pg_temp.als(1);
insert into public.transactions (kind, amount_cents, category_id, date, import_key)
  select kind, 500, id, '2026-01-02', 'bankregel' from public.categories where name = 'Boodschappen'
  on conflict (import_key) do nothing;
select pg_temp.moet((select count(*) = 1 from public.transactions where import_key = 'bankregel'), 'bankregel dubbel geboekt');
delete from public.transactions where import_key = 'bankregel';

-- Een import terugdraaien raakt alleen die import.
insert into public.transactions (kind, amount_cents, category_id, date, description, import_key, import_id, import_linked)
  select c.kind, 100, c.id, '2026-01-03', v.d, v.k, v.i::uuid, v.l from public.categories c, (values
    ('nieuw', 'k1', '00000000-0000-0000-0000-0000000000c1', false), ('bestond al', 'k2', '00000000-0000-0000-0000-0000000000c1', true),
    ('andere import', 'k3', '00000000-0000-0000-0000-0000000000c2', false), ('zelf ingevoerd', null, null, false)) v(d, k, i, l)
  where c.name = 'Boodschappen';
select pg_temp.als(3);
select pg_temp.moet(public.undo_import('00000000-0000-0000-0000-0000000000c1') = 0, 'vreemde draait import terug');
select pg_temp.als(2);
select pg_temp.moet(public.undo_import('00000000-0000-0000-0000-0000000000c1') = 1, 'import terugdraaien');
select pg_temp.moet((select array_agg(description order by description) = '{andere import,bestond al,zelf ingevoerd}'
  from public.transactions where date = '2026-01-03'), 'andere boekingen blijven');
select pg_temp.moet((select import_key is null and import_id is null and not import_linked from public.transactions where description = 'bestond al'), 'losgekoppeld');
delete from public.transactions where date = '2026-01-03';
select pg_temp.als(1);

-- Rekeningen en potjes: samen te zien, en een potje hoort altijd bij een rekening.
insert into public.accounts (id, kind, name, balance_cents)
  values ('00000000-0000-0000-0000-0000000000cc', 'spaar', 'Spaarrekening', 0);
insert into public.accounts (parent_id, kind, name, balance_cents)
  values ('00000000-0000-0000-0000-0000000000cc', 'potje', 'Vakantie', 5000);
update public.accounts set interest = '[{"from_cents": 0, "percent": 1.5}]', monthly_cents = -500, same_day = '{"x": true}' where kind = 'spaar';
insert into public.transfers (from_id, to_id, amount_cents, date, import_id)
  select parent_id, id, 100, '2026-12-01', i from public.accounts,
    unnest('{00000000-0000-0000-0000-0000000000d1,00000000-0000-0000-0000-0000000000d2}'::uuid[]) i where kind = 'potje';
select public.undo_import('00000000-0000-0000-0000-0000000000d1');
update public.transfers set one_off = true;
insert into public.goals (account_id, name, target_cents, saved_cents)
  select id, 'Fiets', 80000, 2000 from public.accounts where kind = 'potje';
select pg_temp.als(2);
select pg_temp.moet((select count(*) = 1 from public.transfers), 'terugdraaien neemt eigen overboekingen mee, partner ziet de rest');
select pg_temp.moet((select count(*) = 1 from public.goals), 'partner ziet het doel');
select pg_temp.moet((select count(*) = 2 from public.accounts), 'partner ziet de rekeningen');
do $$ begin
  begin insert into public.accounts (kind, name) values ('potje', 'Los'); exception when check_violation then return; end;
  raise exception 'MISLUKT: potje zonder rekening';
end $$;

-- Een vreemde met een account ziet en doet niets.
select pg_temp.als(3);
select pg_temp.moet((select count(*) = 0 from public.members), 'vreemde ziet leden');
select pg_temp.moet((select count(*) = 0 from public.categories), 'vreemde ziet categorieën');
select pg_temp.moet((select count(*) = 0 from public.transactions), 'vreemde ziet boekingen');
select pg_temp.moet((select count(*) = 0 from public.accounts), 'vreemde ziet rekeningen');
select pg_temp.moet((select count(*) = 0 from public.transfers), 'vreemde ziet overboekingen');
select pg_temp.moet((select count(*) = 0 from public.goals), 'vreemde ziet doelen');
select pg_temp.geweigerd($$insert into public.categories (kind, name) values ('uitgave', 'X')$$, 'vreemde schrijft');
select pg_temp.geweigerd($$insert into public.accounts (kind, name) values ('betaal', 'X')$$, 'vreemde maakt rekening');
select pg_temp.geweigerd($$insert into public.goals (account_id, name, target_cents) values (gen_random_uuid(), 'X', 1)$$, 'vreemde maakt doel');
delete from public.goals;
delete from public.transactions;
delete from public.accounts;
reset role;
select pg_temp.moet((select count(*) = 1 from public.transactions), 'vreemde verwijdert boeking');
select pg_temp.moet((select count(*) = 2 from public.accounts), 'vreemde verwijdert rekening');
select pg_temp.moet((select count(*) = 1 from public.goals), 'vreemde verwijdert doel');
delete from public.accounts where parent_id is null;
select pg_temp.moet((select count(*) = 0 from public.accounts), 'potjes verdwijnen met de rekening');
select pg_temp.moet((select count(*) = 0 from public.transfers), 'overboekingen verdwijnen met het potje');
select pg_temp.moet((select count(*) = 0 from public.goals), 'doelen verdwijnen met het potje');

-- Zonder inloggen is alles dicht.
select set_config('request.jwt.claims', '', false);
set role anon;
select pg_temp.geweigerd('select * from public.transactions', 'anoniem leest boekingen');
select pg_temp.geweigerd('select * from public.members', 'anoniem leest leden');
select pg_temp.geweigerd('select * from public.accounts', 'anoniem leest rekeningen');
select pg_temp.geweigerd('select * from public.transfers', 'anoniem leest overboekingen');
select pg_temp.geweigerd('select * from public.goals', 'anoniem leest doelen');
select pg_temp.geweigerd('select public.book_recurring()', 'anoniem boekt vaste posten');
select pg_temp.geweigerd('select public.undo_import(gen_random_uuid())', 'anoniem draait import terug');
reset role;

-- Inloggen in twee stappen: wachtwoord alleen is niet meer genoeg.
insert into auth.mfa_factors values ('00000000-0000-0000-0000-000000000001', 'verified');
set role authenticated;
select pg_temp.als(1, 'aal1');
select pg_temp.moet((select count(*) = 0 from public.transactions), 'zonder code toch toegang');
select pg_temp.als(1, 'aal2');
select pg_temp.moet((select count(*) = 1 from public.transactions), 'met code geen toegang');

-- Vaste posten: elke datum één keer, en weggooien blijft weg.
insert into public.recurring (kind, amount_cents, category_id, start_date, description)
  select kind, 90000, id, (date_trunc('month', now() at time zone 'Europe/Amsterdam') - interval '2 months')::date, 'Huur'
  from public.categories where name = 'Wonen';
select pg_temp.moet(public.book_recurring() = 3, 'drie maanden geboekt');
select pg_temp.moet(public.book_recurring() = 0, 'tweede keer niets');
delete from public.transactions where description = 'Huur'
  and date < (date_trunc('month', now() at time zone 'Europe/Amsterdam'))::date;
select pg_temp.moet(public.book_recurring() = 0, 'weggegooid blijft weg');
select pg_temp.moet((select count(*) = 1 from public.transactions where description = 'Huur'), 'één huur over');
reset role;

-- Maandeinde en vierwekelijks rekenen net als in src/lib.js.
insert into public.recurring (id, kind, amount_cents, category_id, start_date, end_date)
  select '00000000-0000-0000-0000-0000000000aa', kind, 1, id, '2026-01-31', '2026-04-30' from public.categories where name = 'Wonen';
insert into public.recurring (id, kind, amount_cents, category_id, start_date, end_date, every, unit)
  select '00000000-0000-0000-0000-0000000000bb', kind, 1, id, '2025-10-05', '2025-11-30', 4, 'week' from public.categories where name = 'Wonen';
select public.book_recurring();
select pg_temp.moet((select array_agg(date order by date) = '{2026-01-31,2026-02-28,2026-03-31,2026-04-30}'::date[]
  from public.transactions where recurring_id = '00000000-0000-0000-0000-0000000000aa'), 'maandeinde');
select pg_temp.moet((select array_agg(date order by date) = '{2025-10-05,2025-11-02,2025-11-30}'::date[]
  from public.transactions where recurring_id = '00000000-0000-0000-0000-0000000000bb'), 'vier weken');
