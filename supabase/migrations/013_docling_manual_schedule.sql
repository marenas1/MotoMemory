-- Page-local table evidence and explicit schedule checkpoints.
-- Existing definitions and service-record foreign keys retain their identities.
alter table public.manual_pages
  add column if not exists table_schedule jsonb;

alter table public.maintenance_definitions
  add column if not exists schedule_checkpoints jsonb;
