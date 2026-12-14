-- Evaluate the role helpers once per query instead of once per row.
drop policy members_self_read on public.members;
create policy members_self_read on public.members for select to authenticated
  using (user_id = (select auth.uid()));

drop policy records_staff_read on public.records;
drop policy records_driver_read on public.records;
create policy records_read on public.records for select to authenticated
  using ((select public.is_staff())
         or ((select public.my_driver_id()) = any (driver_ids)
             and exists (select 1 from public.kind_rules k where k.kind = records.kind and k.driver_visible)));
