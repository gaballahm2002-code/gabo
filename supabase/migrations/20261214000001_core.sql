-- =====================================================================
-- MG Fleet Cloud — Step 1: core schema, roles, permissions, audit
-- Target: Supabase (PostgreSQL 15+)
--
-- Design:
--   * Every record from the desktop app (cars, drivers, shifts, transactions,
--     cashMoves18, ...) is stored as one row in public.records (kind, id, data).
--     Nothing from the current data model is lost, and the existing screens
--     keep working on the same JSON shape.
--   * Indexed columns (rec_date, driver_ids, car_id) are filled by a trigger,
--     so permissions and the driver portal can filter on them.
--   * All permission checks run inside the database (RLS + triggers), so a
--     user cannot bypass them from the browser.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Roles and members (managed by the owner from Settings)
-- ---------------------------------------------------------------------
create type public.app_role as enum ('owner', 'accountant', 'cashier', 'driver');

create table public.members (
  email        text primary key
               check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role         public.app_role not null,
  driver_id    text,                       -- records(kind='drivers').id, drivers only
  display_name text check (char_length(display_name) <= 120),
  active       boolean not null default true,
  user_id      uuid unique references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  constraint members_driver_link check ((role = 'driver') = (driver_id is not null))
);

comment on table public.members is
  'Who may sign in and with which role. Only emails listed here can create an account.';

-- Helpers (security definer so they can read members under RLS)
create function public.my_role() returns public.app_role
language sql stable security definer set search_path = '' as $$
  select m.role from public.members m where m.user_id = auth.uid() and m.active
$$;

create function public.my_driver_id() returns text
language sql stable security definer set search_path = '' as $$
  select m.driver_id from public.members m
  where m.user_id = auth.uid() and m.active and m.role = 'driver'
$$;

create function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() in ('owner', 'accountant', 'cashier'), false)
$$;

create function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = 'owner', false)
$$;

-- Requests made with the service key / SQL editor (imports, Edge Functions)
-- are trusted and skip the per-user checks below.
create function public.is_trusted_backend() returns boolean
language sql stable set search_path = '' as $$
  select current_user not in ('authenticated', 'anon')
$$;

create function public.cairo_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Africa/Cairo')::date
$$;

-- Only emails added by the owner can create an account.
create function public.guard_auth_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is null or not exists (
       select 1 from public.members m where m.email = lower(new.email) and m.active) then
    raise exception 'هذا الإيميل غير مسجل في MG Fleet. اطلب من المالك إضافته من الإعدادات.';
  end if;
  return new;
end $$;

create function public.link_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.members set user_id = new.id where email = lower(new.email);
  return new;
end $$;

create trigger guard_signup before insert on auth.users
  for each row execute function public.guard_auth_signup();
create trigger link_member after insert or update of email on auth.users
  for each row execute function public.link_auth_user();

-- ---------------------------------------------------------------------
-- 2. Per-kind rules (editable by the owner, seeded below)
-- ---------------------------------------------------------------------
create table public.kind_rules (
  kind             text primary key,
  label            text,
  driver_visible   boolean not null default false, -- driver sees own rows
  cashier_write    boolean not null default false, -- cashier may add/edit (same day only)
  accountant_write boolean not null default true,
  period_locked    boolean not null default true,  -- blocked by "closed through" date
  numbered         boolean not null default false  -- gets an MG-0000001 document number
);

insert into public.kind_rules
  (kind, label, driver_visible, cashier_write, accountant_write, period_locked, numbered) values
  ('cars',             'السيارات',                false, false, true,  false, false),
  ('drivers',          'السائقون',                true,  false, true,  false, false),
  ('owners18',         'الملاك',                  false, false, true,  false, false),
  ('cashboxes18',      'الخزائن',                 false, false, true,  false, false),
  ('contractTemplates','قوالب العقود',            false, false, true,  false, false),
  ('shifts',           'الورديات',                true,  true,  true,  true,  true),
  ('openings',         'فتح الورديات',            true,  true,  true,  true,  true),
  ('handovers',        'عقود الاستلام',           true,  true,  true,  true,  false),
  ('custodyHandovers', 'تسليم العهدة',            true,  true,  true,  true,  false),
  ('transactions',     'حركات السائقين',          true,  true,  true,  true,  true),
  ('oils',             'الزيت',                   true,  false, true,  true,  true),
  ('visa',             'تحصيل الفيزا',            false, false, true,  true,  true),
  ('cardReceipts',     'استلام الفيزا',           false, true,  true,  true,  true),
  ('cardRemittances',  'توريد الفيزا',            false, true,  true,  true,  true),
  ('dailyReports',     'التقارير اليومية',        false, true,  true,  true,  false),
  ('inspections11',    'فحص الاستلام',            false, true,  true,  true,  false),
  ('fuelLogs',         'سجل الوقود',              false, true,  true,  true,  true),
  ('driverReserves21', 'تأمينات السائقين',        true,  false, true,  true,  true),
  ('offsets11',        'المقاصات',                true,  false, true,  true,  true),
  ('cashMoves18',      'حركات الخزنة',            false, false, true,  true,  true),
  ('fundEntries',      'قيود الصندوق',            false, false, true,  true,  true),
  ('companyExpenses',  'مصروفات الشركة',          false, false, true,  true,  true),
  ('maintenance',      'الصيانة',                 false, false, true,  true,  true),
  ('reconciliations',  'المطابقات',               false, false, true,  true,  true),
  ('documents',        'المستندات',               false, false, true,  false, false),
  ('incidents',        'الحوادث',                 false, false, true,  true,  false),
  ('voidRecords',      'سجل الإلغاءات',           false, false, true,  false, false),
  ('reportCopies11',   'نسخ التقارير',            false, false, true,  false, false),
  ('bankMatches11',    'مطابقة البنك',            false, false, true,  true,  false),
  ('$deviceConfirmations', 'تأكيدات الأجهزة',     false, true,  true,  false, false),
  ('$imagePool37',     'صور النظام',              false, false, false, false, false);

-- ---------------------------------------------------------------------
-- 3. Settings (single row, same JSON as db.settings today)
-- ---------------------------------------------------------------------
create table public.app_settings (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  version    int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.app_settings (id, data) values (1, '{}'::jsonb);

create function public.closed_through() returns date
language sql stable security definer set search_path = '' as $$
  select case when s.data->>'closedThrough10' ~ '^\d{4}-\d{2}-\d{2}$'
              then (s.data->>'closedThrough10')::date end
  from public.app_settings s where s.id = 1
$$;

-- Server-side document numbers (replaces settings.sequence10, safe with many users)
create sequence public.document_number_seq;

create function public.next_document_number() returns text
language sql volatile security definer set search_path = '' as $$
  select 'MG-' || lpad(nextval('public.document_number_seq')::text, 7, '0')
$$;
revoke all on function public.next_document_number() from public, anon;
grant execute on function public.next_document_number() to authenticated;

create function public.auth_user_id_for(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
  where lower(u.email) = lower(p_email)
    and (public.is_owner() or auth.uid() is null)  -- owner, or backend/service calls
  limit 1
$$;
revoke all on function public.auth_user_id_for(text) from public, anon;
grant execute on function public.auth_user_id_for(text) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Records
-- ---------------------------------------------------------------------
create table public.records (
  kind       text not null check (kind ~ '^\$?[A-Za-z][A-Za-z0-9_]{0,63}$'),
  id         text not null check (char_length(id) between 1 and 250),
  data       jsonb not null check (jsonb_typeof(data) in ('object', 'array')),
  version    int not null default 1,
  rec_date   date,          -- from data.date
  car_id     text,          -- from data.car
  driver_ids text[] not null default '{}', -- from data.driver / d1 / d2 / drivers[]
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (kind, id)
);

create index records_kind_date_idx on public.records (kind, rec_date);
create index records_driver_ids_idx on public.records using gin (driver_ids);
create index records_car_idx on public.records (car_id) where car_id is not null;

create function public.extract_driver_ids(p_kind text, p_id text, p_data jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'drivers' then array[p_id]
    when jsonb_typeof(p_data) <> 'object' then '{}'::text[]
    else coalesce(array(
      select distinct v from (
        select p_data->>'driver' as v
        union all select p_data->>'d1'
        union all select p_data->>'d2'
        union all select e #>> '{}'
          from jsonb_array_elements(case when jsonb_typeof(p_data->'drivers') = 'array'
                                         then p_data->'drivers' else '[]'::jsonb end) e
          where jsonb_typeof(e) = 'string'
      ) s where v is not null and v <> ''), '{}')
  end
$$;

create function public.records_before() returns trigger
language plpgsql set search_path = '' as $$
declare
  r        public.app_role := public.my_role();
  rule     public.kind_rules;
  trusted  boolean := public.is_trusted_backend();
  lock_to  date := public.closed_through();
  today    date := public.cairo_today();
  d        text;
begin
  select * into rule from public.kind_rules k where k.kind = coalesce(new.kind, old.kind);
  if not found then  -- unknown kind: owner/accountant only, period locked
    rule := row(coalesce(new.kind, old.kind), null, false, false, true, true, false)::public.kind_rules;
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
    -- who may write
    if r is null or r = 'driver' then
      raise exception 'حسابك لا يملك صلاحية التعديل';
    end if;
    if tg_op = 'DELETE' and r <> 'owner' then
      raise exception 'الحذف للمالك فقط؛ استخدم الإلغاء بدلًا منه';
    end if;
    if r = 'accountant' and not rule.accountant_write then
      raise exception 'هذا القسم للمالك فقط: %', coalesce(rule.label, rule.kind);
    end if;
    if r = 'cashier' then
      if not rule.cashier_write then
        raise exception 'الكاشير لا يملك صلاحية: %', coalesce(rule.label, rule.kind);
      end if;
      if rule.period_locked and (new.rec_date is distinct from today
         or (tg_op = 'UPDATE' and old.rec_date is distinct from today)) then
        raise exception 'الكاشير يسجل ويعدل حركات اليوم فقط';
      end if;
      if new.kind = 'transactions' and coalesce(new.data->>'type', '') not in ('loan', 'remit') then
        raise exception 'الكاشير يسجل السلف والتوريد فقط';
      end if;
    end if;

    -- closed period (applies to the owner too, like the desktop app)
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
    new.data := jsonb_set(new.data, '{number10}',
      to_jsonb(public.next_document_number()));
  end if;
  return new;
end $$;

create trigger records_before before insert or update or delete on public.records
  for each row execute function public.records_before();

-- ---------------------------------------------------------------------
-- 5. Audit log (append-only, written by triggers only)
-- ---------------------------------------------------------------------
create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  email      text,
  role       public.app_role,
  op         text not null,
  kind       text not null,
  record_id  text,
  before     jsonb,
  after      jsonb
);
create index audit_log_record_idx on public.audit_log (kind, record_id);
create index audit_log_at_idx on public.audit_log (at desc);

create function public.write_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m   public.members;
  row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  select * into m from public.members where user_id = auth.uid();
  insert into public.audit_log (user_id, email, role, op, kind, record_id, before, after)
  values (auth.uid(), m.email, m.role, lower(tg_op),
          case tg_table_name when 'records' then row->>'kind' else tg_table_name end,
          case tg_table_name when 'records' then row->>'id'
                             when 'members' then row->>'email' else '1' end,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;

create trigger records_audit after insert or update or delete on public.records
  for each row execute function public.write_audit();

-- ---------------------------------------------------------------------
-- 6. Settings & members triggers
-- ---------------------------------------------------------------------
create function public.settings_before() returns trigger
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
    if not public.is_owner() then
      select array_agg(k) into changed
      from (select jsonb_object_keys(old.data) k union select jsonb_object_keys(new.data)) keys
      where old.data->k is distinct from new.data->k
        and k not in ('printCounts11', 'sequence10');
      if changed is not null then
        raise exception 'إعدادات النظام للمالك فقط (%)', array_to_string(changed, '، ');
      end if;
    end if;
  end if;
  -- numbering now lives in public.document_number_seq
  new.data := new.data - 'sequence10';
  new.version := old.version + 1;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create trigger settings_before before update on public.app_settings
  for each row execute function public.settings_before();
create trigger settings_audit after update on public.app_settings
  for each row execute function public.write_audit();

create function public.members_before() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'DELETE' then
    new.email := lower(btrim(new.email));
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
  end if;
  -- keep at least one active owner
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'owner' and old.active
     and (tg_op = 'DELETE' or new.role <> 'owner' or not new.active)
     and not exists (select 1 from public.members m
                     where m.role = 'owner' and m.active and m.email <> old.email) then
    raise exception 'لازم يفضل مالك واحد فعال على الأقل';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger members_before before insert or update or delete on public.members
  for each row execute function public.members_before();
create trigger members_audit after insert or update or delete on public.members
  for each row execute function public.write_audit();

-- ---------------------------------------------------------------------
-- 7. Row Level Security
-- ---------------------------------------------------------------------
alter table public.members      enable row level security;
alter table public.kind_rules   enable row level security;
alter table public.app_settings enable row level security;
alter table public.records      enable row level security;
alter table public.audit_log    enable row level security;

-- members
create policy members_owner_all on public.members for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy members_self_read on public.members for select to authenticated
  using (user_id = auth.uid());

-- kind rules
create policy kind_rules_read on public.kind_rules for select to authenticated using (true);
create policy kind_rules_owner on public.kind_rules for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- settings: staff read; staff update (trigger limits non-owners)
create policy settings_staff_read on public.app_settings for select to authenticated
  using (public.is_staff());
create policy settings_staff_update on public.app_settings for update to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- records: staff see everything; driver sees own rows of driver-visible kinds
create policy records_staff_read on public.records for select to authenticated
  using (public.is_staff());
create policy records_driver_read on public.records for select to authenticated
  using (public.my_driver_id() = any (driver_ids)
         and exists (select 1 from public.kind_rules k where k.kind = records.kind and k.driver_visible));
create policy records_staff_insert on public.records for insert to authenticated
  with check (public.is_staff());
create policy records_staff_update on public.records for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy records_staff_delete on public.records for delete to authenticated
  using (public.is_staff());

-- audit: owner and accountant read only
create policy audit_read on public.audit_log for select to authenticated
  using (public.my_role() in ('owner', 'accountant'));

revoke all on all tables in schema public from anon;
revoke insert, update, delete on public.audit_log from authenticated;
revoke all on sequence public.document_number_seq from anon, authenticated;

-- ---------------------------------------------------------------------
-- 8. RPCs used by the app
-- ---------------------------------------------------------------------

-- What a driver may see from settings (company name and logo only).
create function public.public_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else
    jsonb_strip_nulls(jsonb_build_object(
      'name', s.data->'name',
      'systemName', s.data->'ui'->'systemName',
      'systemImage', s.data->'systemImage')) end
  from public.app_settings s where s.id = 1
$$;

-- Everything the signed-in user is allowed to see, in one call.
create function public.load_state() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'me', (select jsonb_build_object('email', m.email, 'role', m.role,
                                     'driverId', m.driver_id, 'name', m.display_name)
           from public.members m where m.user_id = auth.uid() and m.active),
    'settings', (select jsonb_build_object('data', s.data, 'version', s.version)
                 from public.app_settings s where s.id = 1),
    'publicSettings', public.public_settings(),
    'records', coalesce((select jsonb_agg(jsonb_build_object(
                  'kind', r.kind, 'id', r.id, 'version', r.version, 'data', r.data)
                  order by r.kind, r.rec_date, r.id)
                from public.records r), '[]'::jsonb))
$$;

-- Car names/plates for the cars that appear in the driver's own records.
create function public.driver_cars() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'plate', c.data->'plate', 'name', c.data->'name')), '[]'::jsonb)
  from public.records c
  where c.kind = 'cars'
    and c.id in (select r.car_id from public.records r
                 where public.my_driver_id() = any (r.driver_ids) and r.car_id is not null)
$$;

-- Save one user action atomically: all changes succeed or none do.
-- p_changes: [{op:'upsert'|'delete', kind, id, data, version}]
--   version null/missing on upsert = new record.
create function public.save_changes(
  p_changes jsonb,
  p_settings jsonb default null,
  p_settings_version int default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  c          jsonb;
  out_rows   jsonb := '[]'::jsonb;
  s_version  int;
  r_version  int;
  r_number   text;
  n          int;
begin
  if jsonb_typeof(coalesce(p_changes, '[]'::jsonb)) <> 'array' then
    raise exception 'Invalid changes payload';
  end if;
  if jsonb_array_length(coalesce(p_changes, '[]'::jsonb)) > 500 then
    raise exception 'عدد التغييرات كبير جدًا في عملية واحدة';
  end if;

  if p_settings is not null then
    update public.app_settings set data = p_settings, version = p_settings_version
      where id = 1 returning version into s_version;
    if not found then
      raise exception 'حسابك لا يملك صلاحية تعديل الإعدادات';
    end if;
  end if;

  for c in select value from jsonb_array_elements(coalesce(p_changes, '[]'::jsonb)) loop
    if c->>'op' = 'delete' then
      delete from public.records
        where kind = c->>'kind' and id = c->>'id' and version = (c->>'version')::int;
      get diagnostics n = row_count;
      if n = 0 then
        raise exception 'CONFLICT: السجل % اتعدل أو اتحذف؛ حدّث الصفحة', c->>'id';
      end if;
      out_rows := out_rows || jsonb_build_object('kind', c->>'kind', 'id', c->>'id', 'deleted', true);
    elsif c->>'op' = 'upsert' then
      if c->'version' is null or jsonb_typeof(c->'version') = 'null' then
        begin
          insert into public.records (kind, id, data)
            values (c->>'kind', c->>'id', c->'data')
            returning version, data->>'number10' into r_version, r_number;
        exception when unique_violation then
          raise exception 'CONFLICT: السجل % موجود بالفعل؛ حدّث الصفحة', c->>'id';
        end;
      else
        update public.records set data = c->'data', version = (c->>'version')::int
          where kind = c->>'kind' and id = c->>'id'
          returning version, data->>'number10' into r_version, r_number;
        if not found then
          raise exception 'CONFLICT: السجل % غير موجود أو اتحذف؛ حدّث الصفحة', c->>'id';
        end if;
      end if;
      out_rows := out_rows || jsonb_strip_nulls(jsonb_build_object(
        'kind', c->>'kind', 'id', c->>'id', 'version', r_version, 'number10', r_number));
    else
      raise exception 'Invalid change op: %', c->>'op';
    end if;
  end loop;

  return jsonb_strip_nulls(jsonb_build_object('settingsVersion', s_version, 'records', out_rows));
end $$;

revoke all on function public.load_state(), public.public_settings(), public.driver_cars(),
  public.save_changes(jsonb, jsonb, int) from public, anon;
grant execute on function public.load_state(), public.public_settings(), public.driver_cars(),
  public.save_changes(jsonb, jsonb, int) to authenticated;
