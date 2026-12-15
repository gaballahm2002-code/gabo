-- Settings saved as a patch of changed keys (no more uploading the whole settings with images).
drop function public.save_changes(jsonb, jsonb, int, uuid, timestamptz, text);
create function public.save_changes(
  p_changes jsonb,
  p_settings jsonb default null,
  p_settings_version int default null,
  p_op_id uuid default null,
  p_since timestamptz default null,
  p_device text default null,
  p_settings_patch jsonb default null,
  p_settings_remove text[] default null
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
  elsif p_settings_patch is not null or p_settings_remove is not null then
    -- only the changed keys travel (the logo and backgrounds are large)
    update public.app_settings
      set data = (data - coalesce(p_settings_remove, '{}'::text[])) || coalesce(p_settings_patch, '{}'::jsonb)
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

revoke all on function public.save_changes(jsonb, jsonb, int, uuid, timestamptz, text, jsonb, text[]) from public, anon;
grant execute on function public.save_changes(jsonb, jsonb, int, uuid, timestamptz, text, jsonb, text[]) to authenticated;
