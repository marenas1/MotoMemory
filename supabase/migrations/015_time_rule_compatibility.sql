-- Older deployed readers only understand distance intervals. Keep month-only
-- rules hidden from those readers while exposing them to schedule-aware code.
alter table public.maintenance_definitions
  add column if not exists time_rule_active boolean not null default false;

update public.maintenance_definitions
   set time_rule_active = true, status = 'disabled'
 where interval_unit = 'months' and status = 'active';

alter table public.maintenance_definitions
  drop constraint if exists maintenance_definitions_time_rule_visibility_check;
alter table public.maintenance_definitions
  add constraint maintenance_definitions_time_rule_visibility_check
  check (not time_rule_active or (interval_unit = 'months' and status = 'disabled'));
