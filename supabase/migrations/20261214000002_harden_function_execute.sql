-- Signed-out visitors can't call any helper.
revoke execute on function public.my_role(), public.my_driver_id(), public.is_staff(), public.is_owner(),
  public.closed_through(), public.guard_auth_signup(), public.link_auth_user(), public.write_audit(),
  public.next_document_number(), public.auth_user_id_for(text), public.public_settings(),
  public.driver_cars(), public.load_state(), public.save_changes(jsonb, jsonb, int),
  public.records_before(), public.settings_before(), public.members_before(),
  public.is_trusted_backend(), public.cairo_today(), public.extract_driver_ids(text, text, jsonb)
  from public, anon;

-- Trigger functions are never called directly.
revoke execute on function public.guard_auth_signup(), public.link_auth_user(), public.write_audit(),
  public.records_before(), public.settings_before(), public.members_before() from authenticated;

-- Helpers still needed by signed-in users (policies / triggers run as them).
grant execute on function public.my_role(), public.my_driver_id(), public.is_staff(), public.is_owner(),
  public.closed_through(), public.is_trusted_backend(), public.cairo_today(),
  public.extract_driver_ids(text, text, jsonb) to authenticated;

-- Document numbers can only be taken while saving a record (no gaps from direct API calls).
create or replace function public.next_document_number() returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 0 then
    raise exception 'next_document_number is internal';
  end if;
  return 'MG-' || lpad(nextval('public.document_number_seq')::text, 7, '0');
end $$;
