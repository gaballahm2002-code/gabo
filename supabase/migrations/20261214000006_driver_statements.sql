update public.kind_rules set numbered = true
  where kind in ('cars', 'drivers', 'handovers', 'contractTemplates', 'owners18');

-- Driver statement as calculated by the app's own ledger (same numbers the owner sees).
create table public.driver_statements (
  driver_id   text primary key,
  rows        jsonb not null default '[]'::jsonb,
  totals      jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  computed_by uuid default auth.uid()
);
alter table public.driver_statements enable row level security;
create policy statements_staff_all on public.driver_statements for all to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy statements_driver_read on public.driver_statements for select to authenticated
  using (driver_id = (select public.my_driver_id()));
revoke all on public.driver_statements from anon;
