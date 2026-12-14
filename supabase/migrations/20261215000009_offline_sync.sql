-- =====================================================================
-- Offline-first sync support
--   * idempotent saves: every queued batch carries an operation id; a retried
--     batch returns the stored result instead of being applied twice
--   * incremental pull: sync_since() returns only rows changed after a time,
--     plus deletions (tombstones)
--   * duplicate guards for money that may be posted from two offline devices
-- =====================================================================

create index if not exists records_updated_idx on public.records (updated_at);

-- ---------- processed operations (idempotency keys) ----------
create table public.processed_ops (
  op_id      uuid primary key,
  user_id    uuid not null default auth.uid(),
  device_id  text,
  result     jsonb,
  at         timestamptz not null default now()
);
alter table public.processed_ops enable row level security;
create policy processed_ops_own on public.processed_ops for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.processed_ops from anon;

-- ---------- tombstones for deletions ----------
create table public.deleted_records (
  kind       text not null,
  id         text not null,
  deleted_at timestamptz not null default now(),
  deleted_by uuid default auth.uid(),
  primary key (kind, id)
);
create index deleted_records_at_idx on public.deleted_records (deleted_at);
alter table public.deleted_records enable row level security;
create policy deleted_records_staff_read on public.deleted_records for select to authenticated
  using ((select public.is_staff()));
revoke all on public.deleted_records from anon;

create function public.records_tombstone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    insert into public.deleted_records (kind, id) values (old.kind, old.id)
      on conflict (kind, id) do update set deleted_at = now(), deleted_by = auth.uid();
  else -- re-created after a delete
    delete from public.deleted_records where kind = new.kind and id = new.id;
  end if;
  return null;
end $$;
create trigger records_tombstone after insert or delete on public.records
  for each row execute function public.records_tombstone();
revoke execute on function public.records_tombstone() from public, anon, authenticated;

-- ---------- incremental pull ----------
create function public.sync_since(p_since timestamptz) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select jsonb_build_object('data', s.data, 'version', s.version)
                 from public.app_settings s where s.id = 1 and s.updated_at > p_since),
    'records', coalesce((select jsonb_agg(jsonb_build_object(
                  'kind', r.kind, 'id', r.id, 'version', r.version, 'data', r.data))
                from public.records r where r.updated_at > p_since), '[]'::jsonb),
    'deleted', coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'id', d.id))
                from public.deleted_records d where d.deleted_at > p_since), '[]'::jsonb))
$$;
revoke all on function public.sync_since(timestamptz) from public, anon;
grant execute on function public.sync_since(timestamptz) to authenticated;

-- ---------- money posted from two offline devices ----------
-- p_since: when this device last pulled from the server. A new payout created
-- after that by someone else for the same driver / owner is a conflict to review.
create function public.money_conflict(p_kind text, p_data jsonb, p_since timestamptz)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p_kind = 'visa' and jsonb_typeof(p_data->'shiftIds') = 'array' and exists (
           select 1 from public.records v
           where v.kind = 'visa' and v.data->'shiftIds' ?| array(select jsonb_array_elements_text(p_data->'shiftIds')))
      then 'الفيزا دي اتحصّلت قبل كده من جهاز تاني'
    when p_since is null then null
    when p_kind = 'transactions' and p_data->>'type' = 'payment' and exists (
           select 1 from public.records t
           where t.kind = 'transactions' and t.data->>'type' = 'payment'
             and t.data->>'driver' = p_data->>'driver' and t.created_at > p_since)
      then 'اتسجل صرف مستحقات لنفس السائق من جهاز تاني أثناء انقطاع النت'
    when p_kind = 'cashMoves18' and p_data->>'type' = 'payout' and exists (
           select 1 from public.records c
           where c.kind = 'cashMoves18' and c.data->>'type' = 'payout'
             and c.data->>'owner' = p_data->>'owner' and c.created_at > p_since)
      then 'اتسجل تحويل لنفس المالك من جهاز تاني أثناء انقطاع النت'
  end
$$;
revoke all on function public.money_conflict(text, jsonb, timestamptz) from public, anon;
grant execute on function public.money_conflict(text, jsonb, timestamptz) to authenticated;

-- ---------- save_changes v2: idempotent, with duplicate guards ----------
drop function public.save_changes(jsonb, jsonb, int);
create function public.save_changes(
  p_changes jsonb,
  p_settings jsonb default null,
  p_settings_version int default null,
  p_op_id uuid default null,
  p_since timestamptz default null,
  p_device text default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  c          jsonb;
  out_rows   jsonb := '[]'::jsonb;
  s_version  int;
  r_version  int;
  r_number   text;
  n          int;
  done       jsonb;
  why        text;
  v_result   jsonb;
begin
  if p_op_id is not null then
    select p.result into done from public.processed_ops p where p.op_id = p_op_id;
    if found then return done || '{"replayed": true}'::jsonb; end if;
    insert into public.processed_ops (op_id, device_id) values (p_op_id, p_device);
  end if;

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
        why := public.money_conflict(c->>'kind', c->'data', p_since);
        if why is not null then
          raise exception 'CONFLICT: %', why;
        end if;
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

  v_result := jsonb_strip_nulls(jsonb_build_object('settingsVersion', s_version, 'records', out_rows, 'at', now()));
  if p_op_id is not null then
    update public.processed_ops set result = v_result where op_id = p_op_id;
  end if;
  return v_result;
end $$;

revoke all on function public.save_changes(jsonb, jsonb, int, uuid, timestamptz, text) from public, anon;
grant execute on function public.save_changes(jsonb, jsonb, int, uuid, timestamptz, text) to authenticated;
