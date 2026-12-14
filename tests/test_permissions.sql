\set ON_ERROR_STOP on
set client_min_messages = warning;

-- ---------- helpers ----------
create schema t;
grant usage on schema t to authenticated;
create table t.results (n serial, name text, ok boolean, detail text);
grant all on t.results to authenticated; grant all on sequence t.results_n_seq to authenticated;

create function t.ok(name text, q text) returns void language plpgsql as $$
begin execute q; insert into t.results(name, ok) values (name, true);
exception when others then insert into t.results(name, ok, detail) values (name, false, sqlerrm); end $$;

create function t.fails(name text, q text, pattern text) returns void language plpgsql as $$
begin execute q; insert into t.results(name, ok, detail) values (name, false, 'expected error, got success');
exception when others then
  insert into t.results(name, ok, detail) values (name, sqlerrm ~ pattern, sqlerrm); end $$;

create function t.eq(name text, q text, expected text) returns void language plpgsql as $$
declare v text;
begin execute q into v;
  insert into t.results(name, ok, detail) values (name, v is not distinct from expected, 'got ' || coalesce(v, 'NULL'));
exception when others then insert into t.results(name, ok, detail) values (name, false, sqlerrm); end $$;
grant execute on all functions in schema t to authenticated;

create function t.login(p_email text) returns void language sql security definer as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', (select id from auth.users where email = p_email), 'role', 'authenticated')::text, false)
$$;
grant execute on function t.login(text) to authenticated;

-- ---------- seed as backend (trusted) ----------
insert into public.records(kind, id, data) values
  ('drivers', 'd1', '{"id":"d1","name":"أحمد"}'),
  ('drivers', 'd2', '{"id":"d2","name":"محمود"}'),
  ('cars', 'c1', '{"id":"c1","plate":"أ ب ج 123","name":"تويوتا","ownerPhone":"0100"}'),
  ('cars', 'c2', '{"id":"c2","plate":"س ص 9","name":"هيونداي"}');
insert into public.records(kind, id, data) values
  ('shifts', 's-today-d1', jsonb_build_object('id','s-today-d1','driver','d1','car','c1','date',public.cairo_today()::text,'cash',1000,'card',0,'expense',0,'fuel',200,'remit',800,'rate',33,'funding','revenue','slot','صباحية')),
  ('shifts', 's-old-d1',   jsonb_build_object('id','s-old-d1','driver','d1','car','c1','date',(public.cairo_today()-10)::text,'cash',500)),
  ('shifts', 's-today-d2', jsonb_build_object('id','s-today-d2','driver','d2','car','c2','date',public.cairo_today()::text,'cash',700)),
  ('oils', 'o1', jsonb_build_object('id','o1','car','c1','d1','d2','d2','d1','date',public.cairo_today()::text,'amount',300)),
  ('cashMoves18', 'cm1', jsonb_build_object('id','cm1','date',public.cairo_today()::text,'amount',5000));

insert into public.members(email, role) values ('owner@mg.test','owner'), ('acc@mg.test','accountant'), ('cash@mg.test','cashier');
insert into public.members(email, role, driver_id) values ('d1@mg.test','driver','d1'), ('d2@mg.test','driver','d2');
insert into auth.users(email) values ('owner@mg.test'),('acc@mg.test'),('cash@mg.test'),('d1@mg.test'),('d2@mg.test');
update public.app_settings set data = '{"name":"شركة التوصيل","expense":100,"sequence10":12}';

select t.fails('signup blocked for unknown email', $$insert into auth.users(email) values ('stranger@x.com')$$, 'غير مسجل');
select t.eq('auth user linked to member', $$select count(*)::text from public.members where user_id is not null$$, '5');
select t.eq('numbering assigned on insert', $$select (data->>'number10' ~ '^MG-\d{7}$')::text from public.records where id='s-old-d1'$$, 'true');
select t.eq('sequence10 stripped from settings', $$select (data ? 'sequence10')::text from public.app_settings$$, 'false');
select t.eq('driver ids extracted from oils d1/d2', $$select array_to_string(driver_ids, ',') from public.records where id='o1'$$, 'd1,d2');

-- ---------- driver d1 ----------
set role authenticated; select t.login('d1@mg.test');
select t.eq('driver sees own shifts only', $$select string_agg(id, ',' order by id) from public.records where kind='shifts'$$, 's-old-d1,s-today-d1');
select t.eq('driver sees own driver row only', $$select string_agg(id, ',') from public.records where kind='drivers'$$, 'd1');
select t.eq('driver sees shared oil row', $$select count(*)::text from public.records where kind='oils'$$, '1');
select t.eq('driver cannot see cars table', $$select count(*)::text from public.records where kind='cars'$$, '0');
select t.eq('driver cannot see treasury', $$select count(*)::text from public.records where kind='cashMoves18'$$, '0');
select t.eq('driver cannot read settings', $$select count(*)::text from public.app_settings$$, '0');
select t.eq('driver gets public settings name', $$select public.public_settings()->>'name'$$, 'شركة التوصيل');
select t.eq('driver_cars returns only his car, no owner data', $$select public.driver_cars()::text$$, '[{"id": "c1", "name": "تويوتا", "plate": "أ ب ج 123"}]');
select t.fails('driver cannot insert', $$select public.save_changes('[{"op":"upsert","kind":"transactions","id":"x1","data":{"driver":"d1","type":"bonus","amount":9999,"date":"2026-12-14"}}]')$$, 'row-level security|صلاحية');
select t.eq('driver update affects nothing', $$with u as (update public.records set data='{}' where id='s-today-d1' returning 1) select count(*)::text from u$$, '0');
select t.eq('driver cannot see audit', $$select count(*)::text from public.audit_log$$, '0');
select t.eq('driver cannot see other members', $$select count(*)::text from public.members$$, '1');
select t.eq('load_state for driver has role', $$select public.load_state()->'me'->>'role'$$, 'driver');
select t.eq('load_state for driver returns his 4 records', $$select jsonb_array_length(public.load_state()->'records')::text$$, '4');
reset role;

-- ---------- cashier ----------
set role authenticated; select t.login('cash@mg.test');
select t.eq('cashier sees all records', $$select count(*)::text from public.records$$, '9');
select t.ok('cashier adds today shift', format($$select public.save_changes('[{"op":"upsert","kind":"shifts","id":"s-new","data":{"id":"s-new","driver":"d2","car":"c2","date":"%s","cash":300}}]')$$, public.cairo_today()));
select t.fails('cashier cannot add old-date shift', $$select public.save_changes('[{"op":"upsert","kind":"shifts","id":"s-back","data":{"driver":"d2","date":"2020-01-01","cash":300}}]')$$, 'اليوم فقط');
select t.fails('cashier cannot edit old shift', $$select public.save_changes('[{"op":"upsert","kind":"shifts","id":"s-old-d1","version":1,"data":{"driver":"d1","date":"2026-12-14","cash":1}}]')$$, 'اليوم فقط');
select t.fails('cashier cannot post bonus', format($$select public.save_changes('[{"op":"upsert","kind":"transactions","id":"t-b","data":{"driver":"d1","type":"bonus","amount":50,"date":"%s"}}]')$$, public.cairo_today()), 'السلف والتوريد');
select t.ok('cashier posts loan', format($$select public.save_changes('[{"op":"upsert","kind":"transactions","id":"t-l","data":{"driver":"d1","type":"loan","amount":50,"date":"%s"}}]')$$, public.cairo_today()));
select t.fails('cashier cannot touch treasury', format($$select public.save_changes('[{"op":"upsert","kind":"cashMoves18","id":"cm2","data":{"date":"%s","amount":1}}]')$$, public.cairo_today()), 'الكاشير لا يملك');
select t.fails('cashier cannot delete', $$select public.save_changes('[{"op":"delete","kind":"shifts","id":"s-new","version":1}]')$$, 'الحذف للمالك');
select t.fails('cashier cannot change settings name', $$select public.save_changes('[]', '{"name":"hack","expense":100}', 2)$$, 'للمالك فقط');
select t.ok('cashier may bump print counter', $$select public.save_changes('[]', '{"name":"شركة التوصيل","expense":100,"printCounts11":{"MG-1":1}}', 2)$$);
select t.fails('cashier cannot add members', $$insert into public.members(email, role) values ('evil@x.com','owner')$$, 'row-level security');
select t.fails('stale version is a conflict', format($$select public.save_changes('[{"op":"upsert","kind":"shifts","id":"s-today-d1","version":7,"data":{"driver":"d1","date":"%s"}}]')$$, public.cairo_today()), 'CONFLICT');
select t.fails('partial batch rolls back', format($$select public.save_changes('[{"op":"upsert","kind":"shifts","id":"s-atomic","data":{"driver":"d1","date":"%s"}},{"op":"upsert","kind":"cashMoves18","id":"cm9","data":{"date":"%s"}}]')$$, public.cairo_today(), public.cairo_today()), 'الكاشير لا يملك');
select t.eq('...and first change of failed batch not saved', $$select count(*)::text from public.records where id='s-atomic'$$, '0');
reset role;

-- ---------- accountant ----------
set role authenticated; select t.login('acc@mg.test');
select t.ok('accountant posts old-date expense', $$select public.save_changes('[{"op":"upsert","kind":"cashMoves18","id":"cm3","data":{"date":"2026-11-01","amount":10}}]')$$);
select t.ok('accountant posts bonus', $$select public.save_changes('[{"op":"upsert","kind":"transactions","id":"t-b2","data":{"driver":"d1","type":"bonus","amount":50,"date":"2026-11-02"}}]')$$);
select t.fails('accountant cannot delete', $$select public.save_changes('[{"op":"delete","kind":"cashMoves18","id":"cm3","version":1}]')$$, 'الحذف للمالك');
select t.fails('accountant cannot edit system images', $$select public.save_changes('[{"op":"upsert","kind":"$imagePool37","id":"value","data":{}}]')$$, 'للمالك فقط');
select t.eq('accountant reads audit', $$select (count(*) > 0)::text from public.audit_log$$, 'true');
select t.fails('audit is append-only', $$delete from public.audit_log$$, 'permission denied');
reset role;

-- ---------- owner ----------
set role authenticated; select t.login('owner@mg.test');
select t.ok('owner closes period through 2026-11-30', $$select public.save_changes('[]', (select data || '{"closedThrough10":"2026-11-30"}' from public.app_settings), (select version from public.app_settings))$$);
select t.fails('closed period blocks owner edit', $$select public.save_changes('[{"op":"upsert","kind":"cashMoves18","id":"cm4","data":{"date":"2026-11-15","amount":10}}]')$$, 'الفترة مقفلة');
select t.fails('closed period blocks moving a record out of it', $$select public.save_changes('[{"op":"upsert","kind":"cashMoves18","id":"cm3","version":1,"data":{"date":"2026-12-10","amount":10}}]')$$, 'الفترة مقفلة');
select t.ok('owner edits car (not period locked)', $$select public.save_changes('[{"op":"upsert","kind":"cars","id":"c1","version":1,"data":{"id":"c1","plate":"أ ب ج 123","name":"تويوتا كورولا"}}]')$$);
select t.ok('owner deletes a record', $$select public.save_changes('[{"op":"delete","kind":"shifts","id":"s-new","version":1}]')$$);
select t.ok('owner adds a member', $$insert into public.members(email, role) values ('New.Cashier@MG.test ', 'cashier')$$);
select t.eq('member email normalised', $$select count(*)::text from public.members where email='new.cashier@mg.test'$$, '1');
select t.fails('driver member needs existing driver', $$insert into public.members(email, role, driver_id) values ('d9@mg.test','driver','nope')$$, 'السائق المختار غير موجود');
select t.fails('cannot remove last owner', $$update public.members set active=false where email='owner@mg.test'$$, 'مالك واحد');
select t.eq('audit records who did it', $$select email from public.audit_log where kind='cars' and op='update' limit 1$$, 'owner@mg.test');
reset role;

select t.eq('deactivated driver loses access', $$select 'x'$$, 'x');
update public.members set active = false where email = 'd2@mg.test';
set role authenticated; select t.login('d2@mg.test');
select t.eq('...sees nothing', $$select count(*)::text from public.records$$, '0');
reset role;

-- ---------- report ----------
\echo
select n, case when ok then 'PASS' else 'FAIL' end as result, name, case when not ok then detail end as detail from t.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
