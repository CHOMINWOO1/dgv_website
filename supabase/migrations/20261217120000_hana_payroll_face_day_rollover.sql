-- Face attendance: from 03:00 Vietnam time, a check-in after an unclosed
-- check-in of an earlier Vietnam calendar date is a new arrival. The missed
-- check-out is entered by an administrator in payroll. No raw attendance is
-- edited or synthesized.
--
-- Before 03:00 the earlier check-in may still be an open overnight shift, so a
-- second check-in stays rejected and the usual overnight check-out is expected.
-- The earlier calendar date is also required because payroll pairs a later
-- check-in as a new session only when its raw date is later; two check-ins on
-- one date would make that day ambiguous in payroll.
--
-- A same-day duplicate, a first OUT, an overnight OUT, per-request idempotency,
-- face-revision checks and the cooldown are unchanged. Touch attendance keeps
-- its own midnight rule (20261031031307) and is not modified here. The body is
-- otherwise identical to 20261030020322; only the direction check differs.
-- CREATE OR REPLACE preserves the existing owner and EXECUTE ACLs.
begin;

create or replace function payroll_kiosk.payroll_kiosk_punch_checked(p_token text,p_employee_id uuid,p_kind text,p_request_id uuid,
  p_face_revision bigint,p_central boolean) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare d payroll_kiosk.payroll_kiosk_devices%rowtype;r public.payroll_attendance_raw%rowtype;prior public.payroll_attendance_raw%rowtype;
  v_now timestamptz;v_local timestamp;v_face_revision bigint;v_deleted_at timestamptz;
begin
  d:=payroll_kiosk.payroll_kiosk_require(p_token);
  if p_request_id is null or p_employee_id is null or p_kind is null or p_kind not in ('in','out') then raise exception 'PAYROLL_KIOSK_INVALID_PUNCH';end if;
  perform version from public.payroll_revision where id=1 for update;
  d:=payroll_kiosk.payroll_kiosk_require(p_token);
  select * into r from public.payroll_attendance_raw where kiosk_request_id=p_request_id;
  if found then
    if r.kiosk_device_id<>d.id or r.employee_id<>p_employee_id or r.punch_type<>p_kind then raise exception 'PAYROLL_KIOSK_REQUEST_CONFLICT';end if;
    return payroll_kiosk.payroll_kiosk_event_json(r,true);
  end if;
  if not payroll_kiosk.payroll_kiosk_employee_eligible(p_employee_id) then raise exception 'PAYROLL_KIOSK_EMPLOYEE_NOT_ACTIVE';end if;
  select revision,deleted_at into v_face_revision,v_deleted_at from payroll_kiosk.payroll_kiosk_faces where employee_id=p_employee_id;
  if p_central then
    if v_face_revision is null or v_deleted_at is not null then raise exception 'PAYROLL_KIOSK_FACE_NOT_REGISTERED';end if;
    if p_face_revision is null or p_face_revision<>v_face_revision then raise exception 'PAYROLL_KIOSK_FACE_REVISION_CHANGED';end if;
  else
    if v_face_revision is not null then raise exception 'PAYROLL_KIOSK_FACE_REFRESH_REQUIRED';end if;
    if not exists(select 1 from payroll_kiosk.payroll_kiosk_enrollments where device_id=d.id and employee_id=p_employee_id and revoked_at is null) then raise exception 'PAYROLL_KIOSK_EMPLOYEE_NOT_ENROLLED';end if;
  end if;
  v_now:=clock_timestamp();v_local:=v_now at time zone 'Asia/Ho_Chi_Minh';
  select * into prior from public.payroll_attendance_raw where employee_id=p_employee_id and punch_type is not null order by occurred_at desc,id desc limit 1;
  if not found then
    if p_kind='out' then raise exception 'PAYROLL_KIOSK_CHECK_IN_REQUIRED';end if;
  else
    -- From 03:00 Vietnam time, a missed earlier-date checkout no longer blocks
    -- a deliberate new arrival. The cooldown below still applies.
    if prior.punch_type=p_kind and not (p_kind='in' and prior.occurred_at::date<v_local::date and v_local::time>=time '03:00')
      then raise exception 'PAYROLL_KIOSK_SAME_DIRECTION';end if;
    if prior.occurred_at>v_local-interval '30 seconds' then raise exception 'PAYROLL_KIOSK_COOLDOWN';end if;
  end if;
  insert into public.payroll_attendance_raw(employee_id,occurred_at,device_id,import_id,source,punch_type,kiosk_device_id,kiosk_request_id,created_by,created_at)
    values(p_employee_id,v_local,'kiosk:'||d.id::text,null,'kiosk',p_kind,d.id,p_request_id,d.created_by,v_now) returning * into r;
  return payroll_kiosk.payroll_kiosk_event_json(r,false);
end;$$;

notify pgrst,'reload schema';
commit;
