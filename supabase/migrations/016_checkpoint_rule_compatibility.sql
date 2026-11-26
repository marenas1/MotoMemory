-- Older readers treat every definition as a repeating mileage interval.
-- Hide fixed-checkpoint rules from those readers until they are upgraded.
alter table public.maintenance_definitions
  add column if not exists checkpoint_rule_active boolean not null default false;

update public.maintenance_definitions
   set checkpoint_rule_active = true, status = 'disabled'
 where schedule_checkpoints is not null and status = 'active';

alter table public.maintenance_definitions
  drop constraint if exists maintenance_definitions_checkpoint_rule_visibility_check;
alter table public.maintenance_definitions
  add constraint maintenance_definitions_checkpoint_rule_visibility_check
  check (not checkpoint_rule_active or
    (schedule_checkpoints is not null and interval_unit in ('mi', 'km') and status = 'disabled'));
