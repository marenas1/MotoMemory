-- Support maintenance tasks specified solely as a time interval.
alter table public.maintenance_definitions
  alter column interval_miles drop not null;

alter table public.maintenance_definitions
  drop constraint if exists maintenance_definitions_interval_unit_check;
alter table public.maintenance_definitions
  add constraint maintenance_definitions_interval_unit_check
  check (interval_unit in ('mi', 'km', 'months'));

alter table public.maintenance_definitions
  drop constraint if exists maintenance_definitions_interval_kind_check;
alter table public.maintenance_definitions
  add constraint maintenance_definitions_interval_kind_check
  check ((interval_unit = 'months' and interval_miles is null)
      or (interval_unit in ('mi', 'km') and interval_miles is not null));
