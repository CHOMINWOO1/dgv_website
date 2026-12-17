-- ISOLATED POSTGRES/PGlite ONLY. Synthetic timestamps are shifted below with
-- USER triggers suspended, and everything is rolled back. Never run on live.
-- The punch RPC uses the real server clock, so the new-arrival expectation
-- follows the actual Vietnam time of this run: allowed from 03:00, else rejected.
begin;
do $$begin
  if current_setting('app.payroll_test_vault_stub',true) is distinct from 'true' then
    raise exception 'ISOLATED_PAYROLL_TEST_REQUIRED';
  end if;
end;$$;
create function pg_temp.face_rollover_assert(p_ok boolean,p_message text) returns void language plpgsql as $$
begin if p_ok is distinct from true then raise exception 'FAIL: %',p_message;end if;end;$$;
create function pg_temp.face_rollover_set_time(p_id uuid,p_at timestamp) returns void language plpgsql as $$
begin
  if current_user<>'postgres' or current_setting('app.payroll_test_vault_stub',true) is distinct from 'true' then
    raise exception 'ISOLATED_PAYROLL_TEST_REQUIRED';
  end if;
  set constraints public.payroll_attendance_raw_import_id_fkey immediate;
  alter table public.payroll_attendance_raw disable trigger user;
  update public.payroll_attendance_raw set occurred_at=p_at where id=p_id;
  if not found then raise exception 'MISSING_SYNTHETIC_RECORD';end if;
  alter table public.payroll_attendance_raw enable trigger user;
end;$$;
do $$
declare
  actor uuid:='00000000-0000-4000-8000-000000000073';
  emp_oldin uuid:=gen_random_uuid();emp_sameday uuid:=gen_random_uuid();emp_oldout uuid:=gen_random_uuid();
  emp_future uuid:=gen_random_uuid();emp_night uuid:=gen_random_uuid();
  dev uuid:=gen_random_uuid();token text:=repeat('6',64);
  local_now timestamp;old_time timestamp;old_event jsonb;event jsonb;replay jsonb;request uuid;
  before_count bigint;before_revision bigint;rejected boolean;after_boundary boolean;
  signature text:='payroll_kiosk.payroll_kiosk_punch_checked(text,uuid,text,uuid,bigint,boolean)';
begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'app_metadata',jsonb_build_object('role','admin'))::text,true);
  execute 'set local role authenticated';
  insert into public.payroll_employees(id,device_user_id,name) values
    (emp_oldin,'FACE-ROLLOVER-'||emp_oldin,'Synthetic older unclosed in'),
    (emp_sameday,'FACE-ROLLOVER-'||emp_sameday,'Synthetic same-date arrival'),
    (emp_oldout,'FACE-ROLLOVER-'||emp_oldout,'Synthetic previous departure'),
    (emp_future,'FACE-ROLLOVER-'||emp_future,'Synthetic future event'),
    (emp_night,'FACE-ROLLOVER-'||emp_night,'Synthetic overnight departure');
  perform public.payroll_kiosk_register(dev,'Synthetic face rollover tablet',token);
  perform public.payroll_kiosk_enroll(dev,emp_oldin,'local-face-consent-v1');
  perform public.payroll_kiosk_enroll(dev,emp_sameday,'local-face-consent-v1');
  perform public.payroll_kiosk_enroll(dev,emp_oldout,'local-face-consent-v1');
  perform public.payroll_kiosk_enroll(dev,emp_future,'local-face-consent-v1');
  perform public.payroll_kiosk_enroll(dev,emp_night,'local-face-consent-v1');
  perform set_config('request.jwt.claims','{}',true);
  -- Session and device clock settings must not define the business day.
  perform set_config('TimeZone','Pacific/Honolulu',true);
  execute 'set local role anon';
  local_now:=clock_timestamp() at time zone 'Asia/Ho_Chi_Minh';
  old_time:=date_trunc('day',local_now)-interval '14 hours';
  after_boundary:=local_now::time>=time '03:00';

  old_event:=public.payroll_kiosk_punch(token,emp_oldin,'in',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,old_time);
  select count(*) into before_count from public.payroll_attendance_raw where employee_id=emp_oldin;
  select version into before_revision from public.payroll_revision where id=1;
  execute 'set local role anon';
  request:=gen_random_uuid();
  if after_boundary then
    event:=public.payroll_kiosk_punch(token,emp_oldin,'in',request);
    perform pg_temp.face_rollover_assert(event->>'punch_type'='in' and not (event->>'replayed')::boolean
      and (event->>'occurred_at')::timestamp::date=local_now::date,
      'from 03:00 an older unclosed IN allows a fresh IN at server time');
    replay:=public.payroll_kiosk_punch(token,emp_oldin,'in',request);
    perform pg_temp.face_rollover_assert(replay-'replayed'=event-'replayed' and (replay->>'replayed')::boolean
      and public.payroll_kiosk_receipt(token,request)=replay,
      'a retry and its receipt return the same new-day arrival');
    rejected:=false;
    begin perform public.payroll_kiosk_punch(token,emp_oldin,'in',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_SAME_DIRECTION';end;
    perform pg_temp.face_rollover_assert(rejected,'a second arrival on the current Vietnam day remains rejected');
    rejected:=false;
    begin perform public.payroll_kiosk_punch(token,emp_oldin,'out',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_COOLDOWN';end;
    perform pg_temp.face_rollover_assert(rejected,'new-day recovery preserves the thirty-second cooldown');
    execute 'set local role postgres';
    perform pg_temp.face_rollover_assert((select count(*)=before_count+1 from public.payroll_attendance_raw where employee_id=emp_oldin)
      and (select version=before_revision+1 from public.payroll_revision where id=1)
      and (select occurred_at=old_time and punch_type='in' from public.payroll_attendance_raw where id=(old_event->>'event_id')::uuid),
      'only one new IN is inserted; old orphan remains untouched and no OUT is invented');
    perform pg_temp.face_rollover_set_time((event->>'event_id')::uuid,(clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')-interval '60 seconds');
    execute 'set local role anon';
    event:=public.payroll_kiosk_punch(token,emp_oldin,'out',gen_random_uuid());
    perform pg_temp.face_rollover_assert(event->>'punch_type'='out','today can finish its own new arrival normally');
  else
    rejected:=false;
    begin perform public.payroll_kiosk_punch(token,emp_oldin,'in',request);exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_SAME_DIRECTION';end;
    perform pg_temp.face_rollover_assert(rejected,'before 03:00 an older unclosed IN may be an open overnight shift and still rejects a second IN');
    event:=public.payroll_kiosk_punch(token,emp_oldin,'out',gen_random_uuid());
    perform pg_temp.face_rollover_assert(event->>'punch_type'='out','before 03:00 the overnight departure is accepted instead');
  end if;

  old_event:=public.payroll_kiosk_punch(token,emp_sameday,'in',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,date_trunc('day',local_now));
  execute 'set local role anon';
  rejected:=false;
  begin perform public.payroll_kiosk_punch(token,emp_sameday,'in',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_SAME_DIRECTION';end;
  perform pg_temp.face_rollover_assert(rejected,'an arrival earlier on the same Vietnam calendar date is never treated as an older day');

  old_event:=public.payroll_kiosk_punch(token,emp_oldout,'in',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,old_time-interval '1 day');
  execute 'set local role anon';
  old_event:=public.payroll_kiosk_punch(token,emp_oldout,'out',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,old_time);
  execute 'set local role anon';
  rejected:=false;
  begin perform public.payroll_kiosk_punch(token,emp_oldout,'out',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_SAME_DIRECTION';end;
  perform pg_temp.face_rollover_assert(rejected,'an older OUT never permits another unmatched OUT');
  event:=public.payroll_kiosk_punch(token,emp_oldout,'in',gen_random_uuid());
  perform pg_temp.face_rollover_assert(event->>'punch_type'='in','previous-day OUT still permits the usual new arrival at any hour');

  old_event:=public.payroll_kiosk_punch(token,emp_future,'in',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,local_now+interval '1 day');
  execute 'set local role anon';
  rejected:=false;
  begin perform public.payroll_kiosk_punch(token,emp_future,'in',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_SAME_DIRECTION';end;
  perform pg_temp.face_rollover_assert(rejected,'a future-day IN must not be mistaken for an older arrival');
  rejected:=false;
  begin perform public.payroll_kiosk_punch(token,emp_future,'out',gen_random_uuid());exception when others then rejected:=sqlerrm='PAYROLL_KIOSK_COOLDOWN';end;
  perform pg_temp.face_rollover_assert(rejected,'future records cannot bypass the existing time-order guard');

  old_event:=public.payroll_kiosk_punch(token,emp_night,'in',gen_random_uuid());
  execute 'set local role postgres';
  perform pg_temp.face_rollover_set_time((old_event->>'event_id')::uuid,date_trunc('day',local_now)-interval '1 hour');
  execute 'set local role anon';
  event:=public.payroll_kiosk_punch(token,emp_night,'out',gen_random_uuid());
  perform pg_temp.face_rollover_assert(event->>'punch_type'='out','an actual overnight departure remains possible');

  execute 'set local role postgres';
  perform pg_temp.face_rollover_assert((select not prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid=signature::regprocedure)
    and not has_function_privilege('anon',signature,'EXECUTE') and not has_function_privilege('authenticated',signature,'EXECUTE')
    and has_function_privilege('payroll_kiosk_writer',signature,'EXECUTE'),
    'function replacement keeps the internal helper private, invoker-rights and on an empty search path');
end;$$;
rollback;
