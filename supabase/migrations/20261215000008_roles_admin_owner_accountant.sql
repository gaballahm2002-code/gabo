-- =====================================================================
-- Roles v2
--   admin      الحساب الرئيسي: كل الصلاحيات، الحذف، المستخدمين، الإعدادات
--   owner      مالك العربيات: يقرأ كشفه فقط (owner_statements)، مربوط بسجل owners18
--   accountant المحاسب: صلاحيات يحددها الحساب الرئيسي واحدة واحدة (grants)
--   driver     السائق: بياناته فقط
-- =====================================================================

-- ---------- members ----------
alter table public.members
  add column owner_id text,
  add column grants text[] not null default '{}';

alter table public.members disable trigger members_before;
update public.members set role = 'admin' where role = 'owner';
update public.members set role = 'accountant', grants = array['open_close','revenue','loan','remit']
  where role = 'cashier';
update public.members set grants = array['open_close','revenue','loan','remit','expenses','payroll','fleet','edit_past','reports']
  where role = 'accountant' and grants = '{}';
alter table public.members enable trigger members_before;

alter table public.members
  add constraint members_no_cashier check (role <> 'cashier'),
  add constraint members_owner_link check ((role = 'owner') = (owner_id is not null)),
  add constraint members_grants_valid check (grants <@ array['open_close','revenue','loan','remit','expenses','payroll','fleet','edit_past','reports']::text[]);

-- ---------- helpers ----------
create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() in ('admin', 'accountant'), false)
$$;

create function public.my_grants() returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.grants from public.members m
                   where m.user_id = auth.uid() and m.active and m.role = 'accountant'), '{}')
$$;

create function public.my_owner_id() returns text
language sql stable security definer set search_path = '' as $$
  select m.owner_id from public.members m
  where m.user_id = auth.uid() and m.active and m.role = 'owner'
$$;

revoke execute on function public.is_admin(), public.my_grants(), public.my_owner_id() from public, anon;
grant execute on function public.is_admin(), public.my_grants(), public.my_owner_id() to authenticated;

create or replace function public.auth_user_id_for(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
  where lower(u.email) = lower(p_email)
    and (public.is_admin() or auth.uid() is null)
  limit 1
$$;

-- ---------- policies that meant "full control" ----------
drop policy members_owner_all on public.members;
create policy members_admin_all on public.members for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy kind_rules_owner on public.kind_rules;
create policy kind_rules_admin on public.kind_rules for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated
  using ((select public.is_admin()));

drop function public.is_owner();

-- ---------- which permission each kind of record needs ----------
-- grant: the accountant permission needed to add/edit it
--        null = any staff member, 'admin' = main account only
alter table public.kind_rules add column "grant" text;
alter table public.kind_rules drop column cashier_write, drop column accountant_write;

update public.kind_rules set "grant" = case
  when kind in ('openings','handovers','custodyHandovers','inspections11','$deviceConfirmations') then 'open_close'
  when kind in ('shifts','cardReceipts','cardRemittances','fuelLogs') then 'revenue'
  when kind in ('cashMoves18','companyExpenses','fundEntries','reconciliations','bankMatches11','visa','maintenance','oils') then 'expenses'
  when kind in ('driverReserves21','offsets11') then 'payroll'
  when kind in ('cars','drivers','owners18','cashboxes18','contractTemplates','documents','incidents') then 'fleet'
  when kind in ('dailyReports','reportCopies11') then null
  else 'admin' end;
-- generated documents are not locked by the closed period
update public.kind_rules set period_locked = false where kind in ('dailyReports','reportCopies11');

create or replace function public.records_before() returns trigger
language plpgsql set search_path = '' as $$
declare
  r        public.app_role := public.my_role();
  g        text[] := public.my_grants();
  rule     public.kind_rules;
  trusted  boolean := public.is_trusted_backend();
  lock_to  date := public.closed_through();
  today    date := public.cairo_today();
  d        text;
  needs    text[];
  n        text;
begin
  select * into rule from public.kind_rules k where k.kind = coalesce(new.kind, old.kind);
  if not found then  -- unknown kind: main account only, period locked
    rule.kind := coalesce(new.kind, old.kind); rule.period_locked := true;
    rule.numbered := false; rule.driver_visible := false; rule."grant" := 'admin';
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    if tg_op = 'UPDATE' and (new.kind <> old.kind or new.id <> old.id) then
      raise exception 'لا يمكن تغيير نوع أو معرّف السجل';
    end if;
    d := new.data->>'date';
    new.rec_date   := case when d ~ '^\d{4}-\d{2}-\d{2}$' then d::date end;
    new.car_id     := nullif(new.data->>'car', '');
    new.driver_ids := public.extract_driver_ids(new.kind, new.id, new.data);
  end if;

  if not trusted then
    if r is null or r in ('driver', 'owner') then
      raise exception 'حسابك لا يملك صلاحية التعديل';
    end if;
    if tg_op = 'DELETE' and r <> 'admin' then
      raise exception 'الحذف للحساب الرئيسي فقط';
    end if;
    if r = 'accountant' then
      -- driver transactions: the permission depends on the type (old and new)
      if coalesce(new.kind, old.kind) = 'transactions' then
        needs := array(select case t when 'loan' then 'loan' when 'remit' then 'remit' else 'payroll' end
                       from unnest(array[new.data->>'type', old.data->>'type']) t where t is not null);
      else
        needs := array[rule."grant"];
      end if;
      foreach n in array needs loop
        if n = 'admin' then
          raise exception 'هذا القسم للحساب الرئيسي فقط: %', coalesce(rule.label, rule.kind);
        elsif n is not null and not (n = any (g)) then
          raise exception 'ليس لديك صلاحية: %', coalesce(rule.label, rule.kind);
        end if;
      end loop;
      if rule.period_locked and not ('edit_past' = any (g)) and (
           new.rec_date is distinct from today
           or (tg_op = 'UPDATE' and old.rec_date is distinct from today)) then
        raise exception 'تقدر تسجل وتعدّل حركات النهارده بس';
      end if;
    end if;

    if rule.period_locked and lock_to is not null and (
         (tg_op <> 'DELETE' and new.rec_date <= lock_to) or
         (tg_op <> 'INSERT' and old.rec_date <= lock_to)) then
      raise exception 'الفترة مقفلة حتى %؛ أعد فتحها من الإعدادات قبل التعديل', lock_to;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if new.version <> old.version then
      raise exception 'CONFLICT: السجل اتعدل من مستخدم تاني؛ حدّث الصفحة';
    end if;
    new.version    := old.version + 1;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  else
    new.version := 1;
    new.created_at := now();
    new.created_by := auth.uid();
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();

  if rule.numbered and jsonb_typeof(new.data) = 'object'
     and coalesce(new.data->>'number10', '') = '' then
    new.data := jsonb_set(new.data, '{number10}', to_jsonb(public.next_document_number()));
  end if;
  return new;
end $$;

create or replace function public.settings_before() returns trigger
language plpgsql set search_path = '' as $$
declare
  changed text[];
begin
  if not public.is_trusted_backend() then
    if not public.is_staff() then
      raise exception 'حسابك لا يملك صلاحية تعديل الإعدادات';
    end if;
    if new.version <> old.version then
      raise exception 'CONFLICT: الإعدادات اتعدلت من مستخدم تاني؛ حدّث الصفحة';
    end if;
    if not public.is_admin() then
      select array_agg(k) into changed
      from (select jsonb_object_keys(old.data) k union select jsonb_object_keys(new.data)) keys
      where old.data->k is distinct from new.data->k
        and k not in ('printCounts11', 'sequence10');
      if changed is not null then
        raise exception 'إعدادات النظام للحساب الرئيسي فقط (%)', array_to_string(changed, '، ');
      end if;
    end if;
  end if;
  new.data := new.data - 'sequence10';
  new.version := old.version + 1;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create or replace function public.members_before() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'DELETE' then
    new.email := lower(btrim(new.email));
    if new.role <> 'accountant' then new.grants := '{}'; end if;
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
      new.user_id := public.auth_user_id_for(new.email);
    elsif new.user_id is distinct from old.user_id and not public.is_trusted_backend() then
      raise exception 'لا يمكن ربط الحساب يدويًا';
    end if;
    if new.role = 'driver' and not exists (
         select 1 from public.records r where r.kind = 'drivers' and r.id = new.driver_id) then
      raise exception 'السائق المختار غير موجود';
    end if;
    if new.role = 'owner' and not exists (
         select 1 from public.records r where r.kind = 'owners18' and r.id = new.owner_id) then
      raise exception 'المالك المختار غير موجود';
    end if;
  end if;
  -- keep at least one active main account
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active)
     and not exists (select 1 from public.members m
                     where m.role = 'admin' and m.active and m.email <> old.email) then
    raise exception 'لازم يفضل حساب رئيسي واحد فعال على الأقل';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

-- ---------- owner statements (calculated by the app, read by the owner) ----------
create table public.owner_statements (
  owner_id    text primary key,
  data        jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  computed_by uuid default auth.uid()
);
alter table public.owner_statements enable row level security;
create policy owner_statements_staff_all on public.owner_statements for all to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy owner_statements_owner_read on public.owner_statements for select to authenticated
  using (owner_id = (select public.my_owner_id()));
revoke all on public.owner_statements from anon;

-- ---------- load_state: tell the app who is signed in ----------
create or replace function public.load_state() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'me', (select jsonb_build_object('email', m.email, 'role', m.role, 'driverId', m.driver_id,
                                     'ownerId', m.owner_id, 'grants', m.grants, 'name', m.display_name)
           from public.members m where m.user_id = auth.uid() and m.active),
    'settings', (select jsonb_build_object('data', s.data, 'version', s.version)
                 from public.app_settings s where s.id = 1),
    'publicSettings', public.public_settings(),
    'records', coalesce((select jsonb_agg(jsonb_build_object(
                  'kind', r.kind, 'id', r.id, 'version', r.version, 'data', r.data)
                  order by r.kind, r.rec_date, r.id)
                from public.records r), '[]'::jsonb))
$$;
