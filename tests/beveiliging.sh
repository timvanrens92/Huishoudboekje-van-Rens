#!/bin/sh
# Draait het echte schema op een lege PostgreSQL-database en controleert de afscherming.
# Verbinding via de gewone PG*-variabelen (PGHOST, PGUSER, PGPASSWORD).
set -eu
cd "$(dirname "$0")/.."
DB=huishoudboekje_test
psql -qv ON_ERROR_STOP=1 -d postgres -c "drop database if exists $DB" -c "create database $DB"
run() { psql -qv ON_ERROR_STOP=1 -d "$DB" -o /dev/null "$@"; }
run -f tests/supabase-nabootsing.sql
run -f supabase/schema.sql
run -f supabase/schema.sql   # tweede keer mag niets stukmaken
run -f tests/beveiliging.sql
echo "Beveiliging en vaste posten: in orde"
