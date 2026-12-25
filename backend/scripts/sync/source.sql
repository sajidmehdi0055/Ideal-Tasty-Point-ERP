-- Restaurant server: offers every table for the live copy (ADR-0028 D-02). Run as a superuser, once:
--   psql ... -v schema_name=public -v publication=itp_copy -f scripts/sync/source.sql
-- Needs wal_level = logical. New tables of later migrations belong to it by themselves. Changes no data.
SELECT format('CREATE PUBLICATION %I FOR TABLES IN SCHEMA %I', :'publication', :'schema_name')
 WHERE NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = :'publication') \gexec
