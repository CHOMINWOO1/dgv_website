-- Synthetic payroll transactions. Run in an empty staging session with postgres.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
-- Storage normally permits deletion only through its API.
set local storage.allow_delete_query = 'true';

create function pg_temp.settlement_id()
returns uuid language sql volatile as $$
  select overlay(gen_random_uuid()::text placing '8' from 15 for 1)::uuid;
$$;

create function pg_temp.settle(
  employee uuid, expected_revision bigint, amount numeric, request uuid,
  payment uuid, storage_path text default null, existing_run uuid default null,
  base_amount numeric default 100000
) returns jsonb language sql as $$
  select public.payroll_settle_signed(
    employee, date '2026-11-01', case when existing_run is null then base_amount end,
    case when existing_run is null then 0 end, case when existing_run is null then 0 end,
    case when existing_run is null then '{"unresolved":0,"synthetic":true}'::jsonb end,
    expected_revision, case when amount > 0 then date '2026-12-02' end, amount,
    case when amount > 0 then 'cash' end, null, null, request, payment, storage_path,
    case when storage_path is not null then 'Synthetic signer' end,
    case when storage_path is not null then 128 end,
    case when storage_path is not null then '2026-11-25 01:00:00+00'::timestamptz end,
    case when existing_run is null then 'Fixture review' end, existing_run
  );
$$;

do $test$
declare
  admin_id uuid := gen_random_uuid();
  employee_due uuid := gen_random_uuid();
  employee_prepaid uuid := gen_random_uuid();
  employee_zero uuid := gen_random_uuid();
  employee_legacy uuid := gen_random_uuid();
  employee_legacy_due uuid := gen_random_uuid();
  november date := '2026-11-01';
  december date := '2026-12-01';
  request_due uuid := pg_temp.settlement_id();
  request_prepaid uuid := pg_temp.settlement_id();
  request_zero uuid := pg_temp.settlement_id();
  request_legacy uuid := pg_temp.settlement_id();
  request_legacy_due uuid := pg_temp.settlement_id();
  orphan_request uuid := pg_temp.settlement_id();
  legacy_run uuid;
  legacy_due_run uuid;
  legacy_payment uuid;
  prepaid_payment uuid;
  reversed_payment uuid;
  stage_path text;
  finalized jsonb;
  saved_revision bigint;
  error_detail text;
  ordinary_path text;
begin
  if has_function_privilege('anon',
    'public.payroll_settle_signed(uuid,date,numeric,numeric,numeric,jsonb,bigint,date,numeric,text,text,text,uuid,uuid,text,text,integer,timestamptz,text,uuid)', 'EXECUTE') then
    raise exception 'Anonymous role can execute final settlement';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id,
    'app_metadata', jsonb_build_object('role', 'admin'))::text, true);
  -- Two legacy records predate the deferred final receipt check.
  alter table public.payroll_runs disable trigger payroll_require_signed_finalization;
  execute 'set local role authenticated';
  insert into public.payroll_employees(id, device_user_id, name, employment_type, payee_type)
    select employee, 'TEST-' || employee, 'Synthetic settlement employee', 'full_time', 'employee'
      from unnest(array[employee_due,employee_prepaid,employee_zero,employee_legacy,employee_legacy_due]) fixture(employee);
  insert into public.payroll_terms(employee_id, effective_from, pay_type, rate, monthly_settlement)
    select employee, november, 'monthly', 100000, 'statutory'
      from unnest(array[employee_due,employee_prepaid,employee_zero,employee_legacy,employee_legacy_due]) fixture(employee);
  perform public.payroll_pay_advance(employee_due, november, 20000, december, 'cash', '', '', gen_random_uuid());
  reversed_payment := public.payroll_pay_advance(employee_due, november, 10000, december, 'cash', '', '', gen_random_uuid());
  perform public.payroll_reverse_payment(reversed_payment, 'Synthetic reversal', gen_random_uuid());
  prepaid_payment := public.payroll_pay_advance(employee_prepaid, november, 120000, december, 'cash', '', '', gen_random_uuid());
  perform public.payroll_pay_advance(employee_legacy, november, 20000, december, 'cash', '', '', gen_random_uuid());
  saved_revision := (select version from public.payroll_revision where id=1);
  legacy_run := public.payroll_finalize(employee_legacy, november, 100000, 0, 0, '{"unresolved":0}', saved_revision);
  legacy_payment := public.payroll_pay(legacy_run, 80000, november + 20, 'cash', '', '', gen_random_uuid());
  saved_revision := (select version from public.payroll_revision where id=1);
  legacy_due_run := public.payroll_finalize(employee_legacy_due, november, 100000, 0, 0, '{"unresolved":0}', saved_revision);
  execute 'reset role';
  alter table public.payroll_runs enable trigger payroll_require_signed_finalization;
  execute 'set local role authenticated';

  saved_revision := (select version from public.payroll_revision where id=1);
  stage_path := request_due::text || '/' || request_due::text || '.png';
  begin
    perform pg_temp.settle(employee_due, saved_revision, 80000, request_due, request_due, stage_path);
    raise exception 'Missing Storage object must fail';
  exception when others then
    if sqlerrm <> 'PAYROLL_EVIDENCE_OBJECT_MISMATCH' then raise; end if;
  end;
  if exists(select 1 from public.payroll_runs where employee_id=employee_due)
    or exists(select 1 from public.payroll_reviews where employee_id=employee_due)
    or (select version from public.payroll_revision where id=1) <> saved_revision then
    raise exception 'Failed attempt changed the draft or revision';
  end if;

  begin
    perform public.payroll_finalize(employee_due, november, 100000, 0, 0, '{"unresolved":0}', saved_revision);
    set constraints public.payroll_require_signed_finalization immediate;
    raise exception 'Standalone finalize must fail for a positive balance';
  exception when others then
    if sqlerrm <> 'PAYROLL_SETTLEMENT_BALANCE_CHANGED' then raise; end if;
  end;
  begin
    perform public.payroll_finalize(employee_prepaid, november, 100000, 0, 0, '{"unresolved":0}', saved_revision);
    set constraints public.payroll_require_signed_finalization immediate;
    raise exception 'Standalone finalize must fail for unsigned advance coverage';
  exception when others then
    if sqlerrm <> 'PAYROLL_SETTLEMENT_SIGNATURE_REQUIRED' then raise; end if;
  end;

  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence', stage_path, admin_id::text, '{"size":128,"mimetype":"image/png"}');
  begin
    perform pg_temp.settle(employee_due, saved_revision - 1, 80000, request_due, request_due, stage_path);
    raise exception 'Stale review must fail';
  exception when others then
    if sqlerrm <> 'PAYROLL_STALE_RELOAD_REQUIRED' then raise; end if;
  end;
  begin
    perform pg_temp.settle(employee_due, saved_revision, 79000, request_due, request_due, stage_path);
    raise exception 'Partial payout must fail';
  exception when others then
    if sqlerrm <> 'PAYROLL_SETTLEMENT_BALANCE_CHANGED' then raise; end if;
  end;
  finalized := pg_temp.settle(employee_due, saved_revision, 80000, request_due, request_due, stage_path);
  set constraints public.payroll_require_signed_finalization immediate;
  set constraints public.payroll_require_signed_finalization deferred;
  if finalized->>'payment_id' is distinct from request_due::text or finalized->>'attachment_id' is null
    or (select balance from public.payroll_run_balances where employee_id=employee_due and month=november) <> 0
    or (select count(*) from public.payroll_reviews where employee_id=employee_due) <> 1 then
    raise exception 'Positive settlement did not write one review, payment, and signature together';
  end if;
  if pg_temp.settle(employee_due, saved_revision, 80000, request_due, request_due, stage_path) is distinct from finalized then
    raise exception 'Exact retry after commit must return original identifiers';
  end if;
  begin
    perform pg_temp.settle(employee_due, saved_revision, 80001, request_due, request_due, stage_path);
    raise exception 'Changed request must fail';
  exception when others then
    if sqlerrm <> 'PAYROLL_PAYMENT_REQUEST_CONFLICT' then raise; end if;
  end;
  delete from storage.objects where bucket_id='payroll-evidence' and name=stage_path;
  if found then raise exception 'A committed signature can be deleted'; end if;

  stage_path := orphan_request::text || '/' || orphan_request::text || '.png';
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence', stage_path, admin_id::text, '{"size":128,"mimetype":"image/png"}');
  delete from storage.objects where bucket_id='payroll-evidence' and name=stage_path;
  if not found then raise exception 'Owner could not discard an unattached staged object'; end if;

  ordinary_path := prepaid_payment::text || '/' || gen_random_uuid()::text || '.png';
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence', ordinary_path, admin_id::text, '{"size":128,"mimetype":"image/png"}');
  delete from storage.objects where bucket_id='payroll-evidence' and name=ordinary_path;
  if found then raise exception 'Normal evidence was affected by the new cleanup policy'; end if;
  insert into public.payroll_attachments(payment_id,storage_path,filename,mime_type,byte_size,evidence_type,signed_name,acknowledged_at)
    values(prepaid_payment,ordinary_path,'signature.png','image/png',128,'signature','Synthetic signer',now());
  saved_revision := (select version from public.payroll_revision where id=1);
  finalized := pg_temp.settle(employee_prepaid, saved_revision, 0, request_prepaid, prepaid_payment);
  set constraints public.payroll_require_signed_finalization immediate;
  set constraints public.payroll_require_signed_finalization deferred;
  if finalized->>'payment_id' is distinct from prepaid_payment::text
    or (select count(*) from public.payroll_payments where employee_id=employee_prepaid) <> 1
    or pg_temp.settle(employee_prepaid, saved_revision, 0, request_prepaid, prepaid_payment) is distinct from finalized then
    raise exception 'Prepaid finalization duplicated payment or lost its retry';
  end if;

  saved_revision := (select version from public.payroll_revision where id=1);
  finalized := pg_temp.settle(employee_zero, saved_revision, 0, request_zero, null, null, null, 0);
  set constraints public.payroll_require_signed_finalization immediate;
  set constraints public.payroll_require_signed_finalization deferred;
  if finalized->>'run_id' is null or finalized->>'payment_id' is not null or finalized->>'attachment_id' is not null
    or pg_temp.settle(employee_zero, saved_revision, 0, request_zero, null, null, null, 0) is distinct from finalized then
    raise exception 'True zero created a payout or lacked replay';
  end if;

  begin
    perform public.payroll_pay_advance(employee_legacy, december, 10000, december, 'cash', '', '', gen_random_uuid());
    raise exception 'Missing closing receipt should block the new advance';
  exception when others then
    get stacked diagnostics error_detail = pg_exception_detail;
    if sqlerrm <> 'PAYROLL_PREVIOUS_MONTH_UNSETTLED' or error_detail <> '2026-11:signature_required' then raise; end if;
  end;
  stage_path := legacy_payment::text || '/' || request_legacy::text || '.png';
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence', stage_path, admin_id::text, '{"size":128,"mimetype":"image/png"}');
  saved_revision := (select version from public.payroll_revision where id=1);
  finalized := pg_temp.settle(employee_legacy, saved_revision, 0, request_legacy, legacy_payment, stage_path, legacy_run);
  if finalized->>'run_id' is distinct from legacy_run::text
    or pg_temp.settle(employee_legacy, saved_revision, 0, request_legacy, legacy_payment, stage_path, legacy_run) is distinct from finalized
    or (select count(*) from public.payroll_payments where employee_id=employee_legacy) <> 2 then
    raise exception 'Legacy receipt should prefer the run-linked payment and preserve its exact retry';
  end if;
  perform public.payroll_pay_advance(employee_legacy, december, 10000, december, 'cash', '', '', gen_random_uuid());

  stage_path := request_legacy_due::text || '/' || request_legacy_due::text || '.png';
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence', stage_path, admin_id::text, '{"size":128,"mimetype":"image/png"}');
  saved_revision := (select version from public.payroll_revision where id=1);
  finalized := pg_temp.settle(employee_legacy_due, saved_revision, 100000, request_legacy_due, request_legacy_due, stage_path, legacy_due_run);
  if finalized->>'run_id' is distinct from legacy_due_run::text
    or (select count(*) from public.payroll_reviews where employee_id=employee_legacy_due) <> 0
    or (select balance from public.payroll_run_balances where run_id=legacy_due_run) <> 0 then
    raise exception 'Legacy settlement should keep the existing approval and pay its balance';
  end if;
end;
$test$;
rollback;
