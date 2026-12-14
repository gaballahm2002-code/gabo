-- Attachments (fingerprint images, contract PDFs, ...) kept apart from records so
-- load_state stays small. Staff only; drivers never see them.
create table public.assets (
  id         text primary key check (char_length(id) between 1 and 250),
  kind       text,
  driver_id  text,
  body       jsonb not null check (jsonb_typeof(body) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
create index assets_driver_idx on public.assets (driver_id);

create function public.assets_before() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then return old; end if;
  if octet_length(new.body::text) > 12000000 then
    raise exception 'المرفق أكبر من الحد المسموح';
  end if;
  new.kind := new.body->>'kind';
  new.driver_id := nullif(new.body->>'driver', '');
  new.updated_at := now();
  return new;
end $$;
create trigger assets_before before insert or update on public.assets
  for each row execute function public.assets_before();

create function public.write_asset_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m public.members; r public.assets := case when tg_op = 'DELETE' then old else new end;
begin
  select * into m from public.members where user_id = auth.uid();
  insert into public.audit_log (user_id, email, role, op, kind, record_id, before, after)
  values (auth.uid(), m.email, m.role, lower(tg_op), 'assets', r.id, null,
          jsonb_build_object('kind', r.kind, 'driver', r.driver_id, 'name', r.body->>'name'));
  return null;
end $$;
create trigger assets_audit after insert or update or delete on public.assets
  for each row execute function public.write_asset_audit();
revoke execute on function public.assets_before(), public.write_asset_audit() from public, anon, authenticated;

alter table public.assets enable row level security;
create policy assets_staff_read on public.assets for select to authenticated using ((select public.is_staff()));
create policy assets_staff_insert on public.assets for insert to authenticated with check ((select public.is_staff()));
create policy assets_staff_update on public.assets for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy assets_staff_delete on public.assets for delete to authenticated using ((select public.is_staff()));
revoke all on public.assets from anon;

update public.kind_rules set driver_visible = true where kind in ('cardReceipts', 'cardRemittances');
