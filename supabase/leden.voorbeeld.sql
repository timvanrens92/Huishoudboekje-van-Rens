-- Wie heeft toegang? Vul in de SQL Editor van Supabase jullie eigen adressen in
-- (kleine letters). Zet de ingevulde versie niet in deze repository.
insert into public.members (email, name) values
  ('jij@voorbeeld.nl',     'Jij'),
  ('partner@voorbeeld.nl', 'Partner')
on conflict (email) do update set name = excluded.name;
