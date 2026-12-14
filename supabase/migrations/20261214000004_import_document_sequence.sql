-- Used once by the backup import (service role only).
create function public.import_set_document_sequence(p_next bigint) returns void
language sql security definer set search_path = '' as $$
  select setval('public.document_number_seq', greatest(p_next, 1), false)
$$;
revoke all on function public.import_set_document_sequence(bigint) from public, anon, authenticated;
grant execute on function public.import_set_document_sequence(bigint) to service_role;
